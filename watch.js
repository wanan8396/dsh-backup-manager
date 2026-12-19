/**
 * watch.js — @local/backup-manager 文件变更自动备份的监视层。
 *
 * 纯 Node 实现，不依赖 Cordis。通过 watchFactory / 时钟注入可在测试中
 * 完全用假时钟与假 fs.watch 驱动，不触碰真实网络与真实大目录。
 *
 * 语义：
 * - 每个 job 一个 Watcher，监听 job.enabled && watch.enabled 的 sources；
 * - sources 路径按 excludes 过滤（复用 archive.compileExcludes 的语义），
 *   并额外忽略 .git 临时更新、常见临时/交换文件，以及由调用方注入的
 *   绝对路径排除项（如插件 dataDir 与设置文件，防止自反馈备份）；
 * - 变更 → 标记 dirty，静默 debounceSeconds 后触发一次 onBackup；
 * - 已有任务在跑（busy）时排队，运行期间的新变更会补一次；
 * - 备份失败保留 dirty，且距上次失败至少 60 秒才重试（限制重试频率）；
 * - 无变更不上传；首次建立监听不因初始扫描盲目备份。
 */

import fs from 'node:fs'
import path from 'node:path'
import { compileExcludes } from './archive.js'

/** 失败后重试的最小间隔（毫秒）。 */
export const RETRY_MIN_MS = 60 * 1000

/**
 * 默认排除：这些路径的变更不应触发备份。
 * - .git 内部更新（index.lock、objects 等临时写入）
 * - 常见临时/交换文件
 */
const IGNORE_PATTERNS = [
  '.git',
  '.git/**',
  '*.swp',
  '*.swo',
  '*.tmp',
  '*.temp',
  '*.part',
  '*.crdownload',
  '~*',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini'
]

/** 把一条 fs.watch 事件（filename 可能缺失）归一化为相对 source root 的 posix 路径。 */
function normalizeEventPath(root, filename) {
  if (typeof filename !== 'string' || filename === '') return ''
  const name = filename.replace(/\\/g, '/')
  let rel = name
  // fs.watch 的 filename 有时是绝对路径（Windows 递归事件），有时相对 root。
  if (path.isAbsolute(name)) {
    const rootPosix = path.resolve(root).replace(/\\/g, '/')
    const abs = path.resolve(name).replace(/\\/g, '/')
    if (abs === rootPosix) return ''
    if (abs.startsWith(rootPosix + '/')) rel = abs.slice(rootPosix.length + 1)
    else return '' // 绝对路径不在 root 内：忽略
  }
  return rel.replace(/^\.\//, '').replace(/\/+$/, '')
}

function isoTimestamp(ms) {
  if (ms === null || ms === undefined) return null
  return new Date(ms).toISOString()
}

/**
 * 单个 job 的监视器。
 *
 * 状态字段（state() 返回）：
 *   jobId, enabled, watching, pending,
 *   lastChangeAt(ISO|null), lastBackupAt(ISO|null), error(string|null)
 *
 * 事件回调 onBackup(jobId) 由调用方实现（通常是 startBackup({jobId})），
 * 返回 Promise，成功 resolve，失败 reject。
 */
export class JobWatcher {
  constructor({ jobId, sources, excludes, excludePaths, debounceSeconds, onBackup, onChange, now, setTimeout: setTimer, clearTimeout: clearTimer, watchFactory }) {
    this.jobId = jobId
    this.sources = Array.isArray(sources) ? sources.slice() : []
    this.excludes = Array.isArray(excludes) ? excludes.slice() : []
    this.excludePaths = (Array.isArray(excludePaths) ? excludePaths : []).map((p) => path.resolve(p))
    this.debounceMs = Math.max(1, Number(debounceSeconds) || 60) * 1000
    this.onBackup = typeof onBackup === 'function' ? onBackup : async () => {}
    this.onChange = typeof onChange === 'function' ? onChange : () => {}
    this.now = typeof now === 'function' ? now : Date.now
    this.setTimer = typeof setTimer === 'function' ? setTimer : (fn, ms) => setTimeout(fn, ms)
    this.clearTimer = typeof clearTimer === 'function' ? clearTimer : (t) => clearTimeout(t)
    this.watchFactory = typeof watchFactory === 'function' ? watchFactory : defaultWatchFactory

    this.enabled = true // 由管理器根据 job.enabled && watch.enabled 设置
    this.watching = false
    this.dirty = false
    this.lastChangeAt = null
    this.lastBackupAt = null
    this.watchError = null
    this.backupError = null
    this.lastFailureAt = null
    this.busy = false
    this.running = false
    // 单调递增的变更版本号：用于精确判断“运行期间出现新变更”，
    // 不依赖时钟（同毫秒内事件、假时钟不前进都能正确识别）。
    this.changeRevision = 0
    this.runStartRevision = 0
    this.debounceTimer = null
    this.retryTimer = null
    this.closers = []
    this.matcher = compileExcludes([...(excludes || []), ...IGNORE_PATTERNS])
  }

  /** state 快照（可补充字段，客户端按此接口读取）。 */
  state() {
    return {
      jobId: this.jobId,
      enabled: this.enabled,
      watching: this.watching,
      pending: this.dirty || this.busy || this.debounceTimer !== null || this.retryTimer !== null,
      lastChangeAt: isoTimestamp(this.lastChangeAt),
      lastBackupAt: isoTimestamp(this.lastBackupAt),
      error: this.watchError || this.backupError
    }
  }

  /** 开始监听（幂等）。 */
  start() {
    if (this.running || !this.enabled) return
    this.running = true
    if (this.sources.length === 0) {
      this.watchError = '没有可监视的目录'
      this.onChange(this.state())
      return
    }
    let opened = 0
    for (const source of this.sources) {
      let abs
      try {
        abs = path.resolve(source)
      } catch {
        this.watchError = `无效的监视目录：${String(source)}`
        continue
      }
      try {
        const watcher = this.watchFactory(abs, { recursive: true }, (eventType, filename) => {
          this.handleEvent(abs, eventType, filename)
        })
        if (!watcher || typeof watcher.close !== 'function') {
          throw new Error('watchFactory 必须返回带 close() 的对象')
        }
        const onError = (err) => {
          this.watchError = `监视目录出错：${err && err.message ? err.message : String(err)}`
          this.watching = false
          this.onChange(this.state())
        }
        if (typeof watcher.on === 'function') watcher.on('error', onError)
        this.closers.push(() => {
          try {
            watcher.close()
          } catch {
            // 关闭失败忽略
          }
        })
        opened++
      } catch (err) {
        this.watchError = `无法监视目录 ${source}：${err && err.message ? err.message : String(err)}`
      }
    }
    this.watching = opened > 0
    this.onChange(this.state())
  }

  /** 判断绝对事件路径是否落在排除目录内（精确，用于插件自身 dataDir 自反馈）。 */
  isExcludedAbsolute(root, rel) {
    if (this.excludePaths.length === 0) return false
    const abs = path.resolve(root, rel)
    return this.excludePaths.some((excluded) => abs === excluded || abs.startsWith(excluded + path.sep))
  }

  /** 处理一条 fs.watch 事件。 */
  handleEvent(root, eventType, filename) {
    if (!this.running || !this.enabled) return
    const rel = normalizeEventPath(root, filename)
    // filename 缺失（目录被删除/重命名等）无法用规则过滤，按“有变更”保守处理，
    // 这样目录删除等事件也能触发备份。
    if (rel !== '') {
      if (this.matcher(rel) || this.isExcludedAbsolute(root, rel)) {
        this.onChange(this.state())
        return
      }
    }
    // 事件发生在备份运行期间：标记 dirty，待当前任务结束后补一次。
    this.markDirty()
  }

  markDirty() {
    const now = this.now()
    if (this.lastChangeAt === null || now > this.lastChangeAt) this.lastChangeAt = now
    this.dirty = true
    this.changeRevision++
    this.onChange(this.state())
    this.armDebounce()
  }

  /** 安排 debounce 定时器；已有定时器则重新计时（静默期）。 */
  armDebounce() {
    if (!this.running || !this.dirty) return
    if (this.debounceTimer !== null) {
      this.clearTimer(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.busy) return // 忙时不单独计时，等任务结束由 drain 处理
    this.debounceTimer = this.setTimer(() => {
      this.debounceTimer = null
      this.fire()
    }, this.debounceMs)
    if (this.debounceTimer && typeof this.debounceTimer.unref === 'function') {
      this.debounceTimer.unref()
    }
    this.onChange(this.state())
  }

  /** 触发备份：受 busy 与失败重试间隔约束。 */
  fire() {
    if (!this.running || !this.dirty) return
    if (this.busy) return // 排队：等 drain
    const now = this.now()
    if (this.lastFailureAt !== null && now - this.lastFailureAt < RETRY_MIN_MS) {
      // 失败后太近：安排一次延迟重试，不立即备份。
      const wait = RETRY_MIN_MS - (now - this.lastFailureAt)
      if (this.retryTimer !== null) {
        this.clearTimer(this.retryTimer)
        this.retryTimer = null
      }
      this.retryTimer = this.setTimer(() => {
        this.retryTimer = null
        this.fire()
      }, wait)
      if (this.retryTimer && typeof this.retryTimer.unref === 'function') this.retryTimer.unref()
      this.onChange(this.state())
      return
    }
    if (this.retryTimer !== null) {
      this.clearTimer(this.retryTimer)
      this.retryTimer = null
    }
    this.runBackup()
  }

  async runBackup() {
    this.busy = true
    this.runStartRevision = this.changeRevision
    this.onChange(this.state())
    let ok = true
    let err = null
    try {
      await this.onBackup(this.jobId)
    } catch (e) {
      ok = false
      err = e
    }
    if (!this.running) return
    this.busy = false
    if (ok) {
      // 仅当运行期间没有新变更才清除 dirty。
      // handleEvent 在运行期间调用 markDirty 会递增 changeRevision；
      // 用单调版本号比较来识别“运行期间发生的新变更”，确保补一次备份。
      const changedDuringRun = this.changeRevision > this.runStartRevision
      this.dirty = changedDuringRun
      this.lastBackupAt = this.now()
      this.backupError = null // 备份成功不清掉 watchError（监视断开错误必须可见）
      this.lastFailureAt = null
      if (this.dirty) {
        this.armDebounce()
      }
    } else {
      this.dirty = true
      this.backupError = err && err.message ? err.message : String(err)
      this.lastFailureAt = this.now()
      // 失败后保留 dirty，限制重试：至少 60 秒后再试。
      if (this.retryTimer !== null) {
        this.clearTimer(this.retryTimer)
        this.retryTimer = null
      }
      this.retryTimer = this.setTimer(() => {
        this.retryTimer = null
        this.fire()
      }, RETRY_MIN_MS)
      if (this.retryTimer && typeof this.retryTimer.unref === 'function') this.retryTimer.unref()
    }
    this.onChange(this.state())
  }

  /** 停止监听并清理所有定时器（幂等）。 */
  stop() {
    this.running = false
    this.watching = false
    this.dirty = false
    this.busy = false
    if (this.debounceTimer !== null) {
      this.clearTimer(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.retryTimer !== null) {
      this.clearTimer(this.retryTimer)
      this.retryTimer = null
    }
    for (const close of this.closers.splice(0)) close()
    this.watchError = null
    this.backupError = null
    this.onChange(this.state())
  }
}

/** 默认 watchFactory：使用 Node fs.watch（Windows 支持 recursive）。 */
function defaultWatchFactory(target, options, listener) {
  return fs.watch(target, options, listener)
}

/**
 * 管理器：按 jobs 配置创建/重建/销毁 JobWatcher。
 *
 * @param {object} opts
 * @param {(jobId:string)=>Promise<any>} opts.onBackup 备份回调
 * @param {() => void} [opts.onChange] 状态变化回调
 * @param {Function} [opts.watchFactory] 测试注入的 fs.watch 替身
 * @param {Function} [opts.now] 测试注入的时钟
 * @param {Function} [opts.setTimeout] 测试注入的定时器
 * @param {Function} [opts.clearTimeout] 测试注入的定时器清理
 */
export class WatchManager {
  constructor(opts = {}) {
    this.opts = opts
    this.watchers = new Map()
    this.disposed = false
  }

  /**
   * 根据最新 jobs 配置重建 watcher。只保留仍启用且配置未变的 job 实例，
   * 其余停止；新配置创建实例。启动不触发初始扫描备份。
   */
  reconcile(jobs) {
    if (this.disposed) return
    const list = Array.isArray(jobs) ? jobs : []
    const wanted = new Map()
    for (const job of list) {
      if (!job || typeof job !== 'object') continue
      const enabled = job.enabled === true && job.watch && job.watch.enabled === true
      if (!enabled) continue
      const sources = Array.isArray(job.sources) ? job.sources.slice() : []
      const excludes = Array.isArray(job.excludes) ? job.excludes.slice() : []
      const debounceSeconds = job.watch && Number.isInteger(job.watch.debounceSeconds)
        ? job.watch.debounceSeconds
        : 60
      wanted.set(job.id, { job, sources, excludes, debounceSeconds })
    }

    // 停掉不再需要或配置变化的；配置变化时保留未完成的 dirty，避免丢失待备份变更。
    const carried = new Map()
    for (const [id, watcher] of this.watchers) {
      const spec = wanted.get(id)
      if (!spec || this.changed(watcher, spec)) {
        if (spec && watcher.dirty) {
          carried.set(id, {
            dirty: true,
            lastChangeAt: watcher.lastChangeAt,
            lastBackupAt: watcher.lastBackupAt,
            backupError: watcher.backupError,
            lastFailureAt: watcher.lastFailureAt
          })
        }
        watcher.stop()
        this.watchers.delete(id)
      }
    }
    // 创建新的
    for (const [id, spec] of wanted) {
      if (this.watchers.has(id)) continue
      const watcher = new JobWatcher({
        jobId: id,
        sources: spec.sources,
        excludes: spec.excludes,
        excludePaths: this.opts.excludePaths,
        debounceSeconds: spec.debounceSeconds,
        onBackup: this.opts.onBackup,
        onChange: this.opts.onChange,
        now: this.opts.now,
        setTimeout: this.opts.setTimeout,
        clearTimeout: this.opts.clearTimeout,
        watchFactory: this.opts.watchFactory
      })
      const saved = carried.get(id)
      if (saved) {
        watcher.dirty = saved.dirty
        watcher.lastChangeAt = saved.lastChangeAt
        watcher.lastBackupAt = saved.lastBackupAt
        watcher.backupError = saved.backupError
        watcher.lastFailureAt = saved.lastFailureAt
      }
      this.watchers.set(id, watcher)
      watcher.start()
      // 重建后若仍有未备份变更，重新进入 debounce 流程（不因初始扫描盲目备份）。
      if (watcher.dirty) watcher.armDebounce()
    }
  }

  changed(watcher, spec) {
    const a = watcher.sources
    const b = spec.sources
    if (a.length !== b.length || a.some((x, i) => x !== b[i])) return true
    const ea = watcher.excludes
    const eb = spec.excludes
    if (ea.length !== eb.length || ea.some((x, i) => x !== eb[i])) return true
    return watcher.debounceMs !== Math.max(1, spec.debounceSeconds) * 1000
  }

  /** state()：按 jobs 顺序返回 watchers 数组，含未启用的 job（enabled:false）。 */
  state(jobs) {
    const list = Array.isArray(jobs) ? jobs : []
    const out = []
    for (const job of list) {
      if (!job || typeof job !== 'object') continue
      const watcher = this.watchers.get(job.id)
      if (watcher) {
        out.push(watcher.state())
      } else {
        out.push({
          jobId: job.id,
          enabled: false,
          watching: false,
          pending: false,
          lastChangeAt: null,
          lastBackupAt: null,
          error: null
        })
      }
    }
    return out
  }

  /** 停止全部（dispose）。 */
  dispose() {
    this.disposed = true
    for (const watcher of this.watchers.values()) watcher.stop()
    this.watchers.clear()
  }
}
