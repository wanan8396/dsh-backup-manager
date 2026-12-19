/**
 * engine.js — @local/backup-manager 的唯一业务逻辑层。
 *
 * 只依赖 Node 内置模块、./archive.js 与 ./webdav.js，不依赖 Cordis。
 * 所有用户可见错误均为中文、可读、不含堆栈；设置与历史写入采用
 * 「临时文件 + rename」原子替换；密码只走 DSH 凭据库，绝不落盘到设置文件。
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomBytes } from 'node:crypto'

import { createArchive, extractArchive, listArchive } from './archive.js'
import { WebDavClient } from './webdav.js'
import { WatchManager } from './watch.js'

const CREDENTIAL_KEY = 'backup-manager/webdav'
const HISTORY_LIMIT = 50
const DEFAULT_EXCLUDES = [
  'node_modules', 'build', 'dist', 'target', '.cache',
  '*.log', '*.tmp', '.plugin-update-work'
]

/** 引擎数据目录。<dshHome>/backup-manager/ */
function defaultDataDir() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  const home = configured !== '' ? configured : path.join(os.homedir(), '.dsh')
  return path.join(home, 'backup-manager')
}

/** 默认设置对象（完整形状）。 */
function defaultSettings() {
  return {
    version: 1,
    remote: { url: '', username: '', basePath: 'dsh-backups', trustAllCerts: true, userAgent: '' },
    jobs: [],
    defaults: { keep: 5, remoteDir: '', excludes: [...DEFAULT_EXCLUDES] }
  }
}

/** 浅层美化错误：把 Error 转成可读中文 message，绝不泄漏堆栈。 */
function readableError(error) {
  if (error instanceof Error) return error.message || '操作失败'
  return String(error || '操作失败')
}

/** 生成 `j_` + 8 位十六进制 id。 */
function newJobId() {
  return 'j_' + randomBytes(4).toString('hex')
}

/** 生成时间戳后缀 `yyyymmdd-HHmmss`（本地时间）。 */
function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return (
    String(date.getFullYear()) +
    p(date.getMonth() + 1) + p(date.getDate()) + '-' +
    p(date.getHours()) + p(date.getMinutes()) + p(date.getSeconds())
  )
}

/**
 * 密码脱敏：只要配置了密码就固定返回 8 个星号，
 * 不泄露真实长度、首尾字符或任何明文片段。
 */
export function maskPassword(value) {
  const text = typeof value === 'string' ? value : ''
  return text.length === 0 ? '' : '********'
}

/**
 * 从远端归档文件名数组中挑出应删除的旧归档（纯函数，便于单测）。
 *
 * 文件名形如 `<slug>-yyyymmdd-HHmmss.tar.gz`；按文件名中的时间戳倒序，
 * 保留最近 `keep` 份，其余返回待删除。无法解析时间戳的文件名排在最旧，
 * 优先删除；同时间戳按文件名字符串降序稳定排序。
 *
 * @param {string[]} names 远端文件名列表（可含非归档名，非归档名忽略）
 * @param {number} keep 保留份数（1–365）
 * @returns {string[]} 需要删除的旧归档文件名
 */
export function pickExpired(names, keep) {
  const count = Number.isInteger(keep) && keep >= 1 ? keep : 1
  const stamped = []
  for (const name of Array.isArray(names) ? names : []) {
    if (typeof name !== 'string' || !name.toLowerCase().endsWith('.tar.gz')) continue
    const m = name.match(/(\d{8})-(\d{6})\.tar\.gz$/i)
    if (m) {
      stamped.push({ name, key: m[1] + m[2] })
    } else {
      stamped.push({ name, key: '' })
    }
  }
  stamped.sort((a, b) => {
    if (a.key !== b.key) return a.key > b.key ? -1 : 1
    if (a.name !== b.name) return a.name > b.name ? -1 : 1
    return 0
  })
  return stamped.slice(count).map((item) => item.name)
}

/** 校验并规范化一个非空的 http/https URL，且不得携带账号密码。 */
function validateUrl(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return ''
  let url
  try {
    url = new URL(text)
  } catch {
    throw new Error('WebDAV 地址不是合法的 URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('WebDAV 地址必须使用 http 或 https 协议')
  }
  if (url.username || url.password) {
    throw new Error('WebDAV 地址不能包含账号或密码，请填写到用户名/密码字段')
  }
  return text
}

/** 校验 keep：1–365 的整数。 */
function validateKeep(value, field = 'keep') {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > 365) {
    throw new Error(`${field} 必须是 1 到 365 之间的整数`)
  }
  return n
}

/** 校验字符串数组字段。 */
function validateStringArray(value, field) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${field} 必须是字符串数组`)
  }
  return value.map((item) => item.trim()).filter((item) => item !== '')
}

/** 校验 schedule 对象。 */
function validateSchedule(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('schedule 必须是对象')
  }
  const kind = value.kind
  if (kind === 'manual') return { kind: 'manual' }
  if (kind === 'daily') {
    const at = String(value.at ?? '')
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) {
      throw new Error('每日备份的 at 必须为 HH:MM 格式（24 小时制）')
    }
    return { kind: 'daily', at }
  }
  if (kind === 'interval') {
    const minutes = Number(value.minutes)
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 525600) {
      throw new Error('interval 的 minutes 必须是 1 到 525600 之间的整数')
    }
    return { kind: 'interval', minutes }
  }
  throw new Error('schedule.kind 只能是 manual、daily 或 interval')
}

/** 校验 watch 配置：缺省 {enabled:false,debounceSeconds:60}，debounce 1..3600 秒。 */
export function validateWatch(value) {
  if (value === undefined || value === null) return { enabled: false, debounceSeconds: 60 }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('watch 必须是对象')
  }
  const enabled = value.enabled === undefined ? false : Boolean(value.enabled)
  const rawSeconds = value.debounceSeconds === undefined ? 60 : value.debounceSeconds
  const seconds = Number(rawSeconds)
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) {
    throw new Error('watch.debounceSeconds 必须是 1 到 3600 之间的整数')
  }
  return { enabled, debounceSeconds: seconds }
}

/** 校验单个 job 配置（白名单字段）。 */
function validateJob(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('任务配置必须是对象')
  }
  const out = {
    id: typeof value.id === 'string' && value.id !== '' ? value.id : newJobId(),
    name: String(value.name ?? '未命名备份').trim() || '未命名备份',
    enabled: value.enabled === undefined ? true : Boolean(value.enabled),
    sources: validateStringArray(value.sources ?? [], 'sources'),
    excludes: validateStringArray(value.excludes ?? [], 'excludes'),
    remoteDir: String(value.remoteDir ?? '').trim(),
    keep: validateKeep(value.keep ?? 5, 'keep'),
    schedule: validateSchedule(value.schedule ?? { kind: 'manual' }),
    watch: validateWatch(value.watch)
  }
  return out
}

/** 把读到的原始设置补全成完整形状（宽容处理缺失字段，忽略未知字段）。 */
function normalizeSettings(raw) {
  const base = defaultSettings()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  const remoteRaw = raw.remote && typeof raw.remote === 'object' ? raw.remote : {}
  const defaultsRaw = raw.defaults && typeof raw.defaults === 'object' ? raw.defaults : {}
  base.remote = {
    url: typeof remoteRaw.url === 'string' ? remoteRaw.url : '',
    username: typeof remoteRaw.username === 'string' ? remoteRaw.username : '',
    basePath: typeof remoteRaw.basePath === 'string' && remoteRaw.basePath !== ''
      ? remoteRaw.basePath : 'dsh-backups',
    trustAllCerts: typeof remoteRaw.trustAllCerts === 'boolean' ? remoteRaw.trustAllCerts : true,
    userAgent: typeof remoteRaw.userAgent === 'string' ? remoteRaw.userAgent : ''
  }
  base.defaults = {
    keep: Number.isInteger(defaultsRaw.keep) && defaultsRaw.keep >= 1 && defaultsRaw.keep <= 365
      ? defaultsRaw.keep : 5,
    remoteDir: typeof defaultsRaw.remoteDir === 'string' ? defaultsRaw.remoteDir : '',
    excludes: Array.isArray(defaultsRaw.excludes)
      ? defaultsRaw.excludes.filter((x) => typeof x === 'string')
      : [...DEFAULT_EXCLUDES]
  }
  if (Array.isArray(raw.jobs)) {
    base.jobs = raw.jobs.map((job) => {
      try {
        return validateJob(job)
      } catch {
        return null
      }
    }).filter(Boolean)
  }
  return base
}

/** 合并远端配置补丁（仅白名单字段），并校验。 */
function mergeRemote(current, patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('remote 必须是对象')
  }
  const out = { ...current }
  for (const field of ['url', 'username', 'basePath', 'userAgent']) {
    if (patch[field] !== undefined) {
      if (typeof patch[field] !== 'string') throw new Error(`remote.${field} 必须是字符串`)
      if (field === 'url') out[field] = validateUrl(patch[field])
      else out[field] = patch[field]
    }
  }
  if (patch.trustAllCerts !== undefined) {
    if (typeof patch.trustAllCerts !== 'boolean') {
      throw new Error('remote.trustAllCerts 必须是布尔值')
    }
    out.trustAllCerts = patch.trustAllCerts
  }
  return out
}

/** 合并 defaults 补丁（仅白名单字段），并校验。 */
function mergeDefaults(current, patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('defaults 必须是对象')
  }
  const out = { ...current }
  if (patch.keep !== undefined) out.keep = validateKeep(patch.keep, 'defaults.keep')
  if (patch.remoteDir !== undefined) {
    if (typeof patch.remoteDir !== 'string') throw new Error('defaults.remoteDir 必须是字符串')
    out.remoteDir = patch.remoteDir
  }
  if (patch.excludes !== undefined) {
    out.excludes = validateStringArray(patch.excludes, 'defaults.excludes')
  }
  return out
}

/**
 * 创建引擎实例。
 *
 * @param {{credentials:any, homeDir?:string}} ctx credentials 需实现 readRecord/modifyRecord/deleteRecord
 * @param {{clientFactory?: (settings:any, password:string)=>any, fetchImpl?: any}} [options]
 */
export function createEngine(ctx, options = {}) {
  // 注意：Cordis 的 ctx 是 Proxy，读取未声明的属性（如 ctx.homeDir）会直接抛错，
  // 因此这里只用 try/catch 读取 credentials，homeDir 只从普通对象 options 取。
  let credentials
  try {
    credentials = ctx && typeof ctx === 'object' ? ctx.credentials : undefined
  } catch {
    credentials = undefined
  }
  const configuredHome = options && typeof options.homeDir === 'string' && options.homeDir.trim() !== ''
    ? options.homeDir
    : (typeof ctx === 'object' && ctx !== null && Object.prototype.hasOwnProperty.call(ctx, 'homeDir') && typeof ctx.homeDir === 'string'
        ? ctx.homeDir
        : undefined)
  const homeDir = path.resolve(
    typeof configuredHome === 'string' && configuredHome.trim() !== ''
      ? configuredHome
      : (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== ''
          ? process.env.DSH_HOME.trim()
          : path.join(os.homedir(), '.dsh'))
  )
  const dataDir = path.join(homeDir, 'backup-manager')
  const settingsFile = path.join(homeDir, 'backup-manager.json')
  const tmpDir = path.join(dataDir, 'tmp')
  const downloadsDir = path.join(dataDir, 'downloads')

  let settings = defaultSettings()
  let history = []
  let disposed = false
  let running = null
  const timers = new Set()
  const controllers = new Map()
  // 任务完成等待者：供自动备份 await 整个 job 生命周期（done resolve / failed reject）。
  const waiters = new Map()

  // 文件变更自动备份：watchManager 在 settings 更新与 dispose 时重建/销毁。
  // 测试可通过 options.watchFactory / options.clock 注入替身。
  const clock = options.clock && typeof options.clock === 'object' ? options.clock : {}
  const watchManager = new WatchManager({
    onBackup: async (jobId) => {
      if (disposed) return
      await runBackupAndWait(jobId)
    },
    onChange: () => {
      // 状态变化目前由调用方轮询 state() 获取，无需主动推送。
    },
    watchFactory: options.watchFactory,
    excludePaths: [dataDir, settingsFile],
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  })

  /** 原子写 JSON：写同目录临时文件后 rename，避免半截文件。 */
  async function atomicWrite(file, value) {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await fsp.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
      await fsp.rename(tmp, file)
    } catch (err) {
      try {
        await fsp.unlink(tmp)
      } catch {
        // 清理失败忽略
      }
      throw new Error(`写入文件失败：${readableError(err)}`)
    }
  }

  /** 读取设置文件；文件不存在则用默认值，损坏则忽略并回退默认值。 */
  function loadSettings() {
    try {
      const text = fs.readFileSync(settingsFile, 'utf8')
      settings = normalizeSettings(JSON.parse(text))
    } catch {
      settings = defaultSettings()
    }
    return settings
  }

  /** 读取历史文件；不存在或损坏则从空数组开始。 */
  function loadHistory() {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, 'history.json'), 'utf8'))
      history = Array.isArray(parsed) ? parsed.slice(0, HISTORY_LIMIT) : []
    } catch {
      history = []
    }
  }

  /** 保存历史（失败不影响内存结果）。 */
  async function persistHistory() {
    try {
      await atomicWrite(path.join(dataDir, 'history.json'), history.slice(0, HISTORY_LIMIT))
    } catch {
      // 写失败不影响内存结果
    }
  }

  /** 读取凭据库中保存的明文密码（只在此处、内存中使用）。 */
  async function readPassword() {
    if (!credentials || typeof credentials.readRecord !== 'function') return ''
    try {
      const record = await credentials.readRecord(CREDENTIAL_KEY)
      if (!record || record.kind !== 'api-key') return ''
      return typeof record.key === 'string' ? record.key : ''
    } catch {
      return ''
    }
  }

  /** 凭据库是否配置了密码。 */
  async function hasPassword() {
    return (await readPassword()) !== ''
  }

  /** 创建 WebDavClient（或测试注入的替身）。 */
  async function createClient() {
    const password = await readPassword()
    if (typeof options.clientFactory === 'function') {
      return options.clientFactory(settings, password)
    }
    return new WebDavClient({
      baseUrl: settings.remote.url,
      username: settings.remote.username,
      password,
      trustAllCerts: settings.remote.trustAllCerts,
      userAgent: settings.remote.userAgent || undefined
    })
  }

  /** 安全设置：设置 + 密码状态（永不返回明文）。 */
  async function safeSettings() {
    const configured = await hasPassword()
    const password = configured ? await readPassword() : ''
    return {
      ...settings,
      password: { configured, masked: configured ? maskPassword(password) : '' }
    }
  }

  /** 创建一条 job 记录并加入历史（内存）。 */
  function makeJob(spec) {
    const job = {
      id: newJobId(),
      kind: spec.kind,
      jobId: spec.jobId ?? null,
      name: spec.name ?? '',
      state: 'running',
      phase: spec.kind === 'backup' ? 'scan' : (spec.kind === 'restore' ? 'download' : 'done'),
      percent: 0,
      files: 0,
      bytesIn: 0,
      bytesOut: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      remotePath: spec.remotePath ?? null,
      localArchive: spec.localArchive ?? null,
      error: null,
      warnings: [],
      log: []
    }
    history.unshift(job)
    if (history.length > HISTORY_LIMIT) history.length = HISTORY_LIMIT
    return job
  }

  function logJob(job, message) {
    try {
      job.log.push(`[${new Date().toISOString()}] ${message}`)
    } catch {
      // 日志写入失败忽略
    }
  }

  async function finishJob(job, state, error = null) {
    job.state = state
    job.percent = 100
    job.phase = 'done'
    job.error = error ? readableError(error) : null
    job.finishedAt = new Date().toISOString()
    logJob(job, state === 'done' ? '任务完成' : `任务结束：${job.error}`)
    if (running === job) running = null
    controllers.delete(job.id)
    await persistHistory()
    const list = waiters.get(job.id)
    if (list) {
      waiters.delete(job.id)
      for (const waiter of list) {
        if (state === 'done') waiter.resolve(job)
        else waiter.reject(new Error(job.error || '备份任务未成功完成'))
      }
    }
  }

  /** 计算下一次定时触发的毫秒数；无有效排程返回 null。 */
  function nextDelay(schedule) {
    if (!schedule || schedule.kind === 'manual') return null
    if (schedule.kind === 'interval') {
      const minutes = Number(schedule.minutes)
      return Number.isFinite(minutes) && minutes > 0 ? minutes * 60 * 1000 : null
    }
    if (schedule.kind === 'daily') {
      const [hh, mm] = String(schedule.at || '').split(':').map(Number)
      if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null
      const now = new Date()
      const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0)
      if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1)
      return target.getTime() - now.getTime()
    }
    return null
  }

  /** 依据当前 settings 重建所有自动备份定时器。 */
  function scheduleTimers() {
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    if (disposed) return
    for (const jobCfg of settings.jobs) {
      if (!jobCfg.enabled || !jobCfg.schedule || jobCfg.schedule.kind === 'manual') continue
      const delay = nextDelay(jobCfg.schedule)
      if (delay === null) continue
      const timer = setTimeout(() => {
        timers.delete(timer)
        if (disposed) return
        startBackup({ jobId: jobCfg.id }).catch(() => {
          // 自动备份失败只记录，不抛出到定时器回调外
        })
        scheduleTimers()
      }, delay)
      timer.unref?.()
      timers.add(timer)
    }
  }

  /** 依据当前 settings 重建文件变更监视器（幂等；配置未变则复用实例）。 */
  function reconcileWatchers() {
    if (disposed) return
    watchManager.reconcile(settings.jobs)
  }

  /**
   * 自动备份的自反馈排除：插件自身的数据目录（tmp 归档、history、downloads）
   * 与设置文件绝不应被打包进归档，否则会产生“备份触发备份”的反馈循环。
   *
   * 只对确实包含插件数据的 source 生成相对排除路径。多 source 共用一组
   * excludes，因此其它 source 中同一相对路径也会被保守跳过；不包含插件
   * 数据的普通项目不会仅因出现 backup-manager 同名目录而被排除。
   * 监视层（watch.js）另用绝对路径做精确过滤，双保险。
   */
  function selfExcludes(sources) {
    const out = new Set()
    const targets = [dataDir, settingsFile]
    for (const root of sources) {
      for (const target of targets) {
        const rel = path.relative(root, target)
        // path.relative 在 Windows 上大小写不敏感地判断前缀（同盘符）；
        // 用 split(path.sep)[0] !== '..' 判断 target 是否位于 root 内。
        if (rel === '' || rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) continue
        const posix = rel.split(path.sep).join('/')
        out.add(posix)
        out.add(posix + '/**')
      }
    }
    return [...out]
  }

  /** 解析备份 spec 的 sources；相对路径按 cwd 解析并校验存在目录。 */
  function resolveSources(spec, jobCfg) {
    let raw = spec.sources
    if (!Array.isArray(raw) || raw.length === 0) raw = jobCfg ? jobCfg.sources : []
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new Error('没有要备份的目录')
    }
    const roots = []
    const invalid = []
    for (const source of raw) {
      if (typeof source !== 'string' || source.trim() === '') {
        invalid.push(String(source))
        continue
      }
      const abs = path.resolve(source)
      try {
        const st = fs.statSync(abs)
        if (!st.isDirectory()) invalid.push(source)
        else roots.push(abs)
      } catch {
        invalid.push(source)
      }
    }
    if (roots.length === 0) {
      throw new Error(invalid.length > 0
        ? `没有要备份的目录，以下路径无效：${invalid.join('、')}`
        : '没有要备份的目录')
    }
    if (invalid.length > 0) {
      throw new Error(`以下备份目录不存在或不可访问：${invalid.join('、')}`)
    }
    return roots
  }

  /** 远端备份目录 = basePath + remoteDir。 */
  function remoteBackupDir(remoteDir) {
    const parts = [settings.remote.basePath, remoteDir].filter(
      (x) => typeof x === 'string' && x.trim() !== ''
    )
    return '/' + parts.join('/')
  }

  /**
   * 立即启动备份任务，返回 running 状态 job（后台执行）。
   * 同一时刻仅允许一个 running job。
   */
  async function startBackup(spec = {}) {
    if (running) throw new Error('已有备份任务在运行，请稍后再试')
    const jobCfg = spec.jobId
      ? settings.jobs.find((j) => j.id === spec.jobId) || null
      : null
    const sources = resolveSources(spec, jobCfg)
    // 拒绝把插件自身的数据目录（或其子目录）当作备份源：自嵌套无意义且会无限反馈。
    // 用大小写不敏感的路径包含判断（Windows 语义）。
    const selfRoots = [dataDir, tmpDir, downloadsDir]
    for (const root of sources) {
      const lowerRoot = path.resolve(root).toLowerCase()
      for (const self of selfRoots) {
        const lowerSelf = path.resolve(self).toLowerCase()
        if (lowerRoot === lowerSelf || lowerRoot.startsWith(lowerSelf + path.sep.toLowerCase())) {
          throw new Error('不能把备份管理器自身的数据目录作为备份源')
        }
      }
    }
    const name = String(spec.name ?? (jobCfg ? jobCfg.name : '备份')).trim() || '备份'
    const rawExcludes = Array.isArray(spec.excludes)
      ? spec.excludes
      : (jobCfg ? jobCfg.excludes : settings.defaults.excludes)
    if (!Array.isArray(rawExcludes) || rawExcludes.some((x) => typeof x !== 'string')) {
      throw new Error('excludes 必须是字符串数组')
    }
    // 仅当 dataDir/设置文件确实位于某个 source 内时，才追加对应的相对排除项。
    const excludes = [...rawExcludes, ...selfExcludes(sources)]
    const remoteDir = spec.remoteDir !== undefined
      ? String(spec.remoteDir)
      : (jobCfg ? jobCfg.remoteDir : settings.defaults.remoteDir)
    const keep = spec.keep !== undefined
      ? validateKeep(spec.keep, 'keep')
      : (jobCfg ? jobCfg.keep : settings.defaults.keep)

    const job = makeJob({
      kind: 'backup',
      jobId: spec.jobId ?? null,
      name: `${name} ${stamp()}`
    })
    running = job
    const controller = new AbortController()
    controllers.set(job.id, controller)

    void (async () => {
      let localArchive = null
      try {
        await fsp.mkdir(tmpDir, { recursive: true })
        const slug = name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 40) || 'backup'
        localArchive = path.join(tmpDir, `${slug}-${stamp()}.tar.gz`)
        job.localArchive = localArchive
        logJob(job, `开始归档 ${sources.length} 个目录`)

        const archiveResult = await createArchive({
          sources: sources.map((root) => ({ root })),
          excludes,
          destination: localArchive,
          signal: controller.signal,
          onProgress: ({ files, bytes }) => {
            job.phase = 'archive'
            job.files = files
            job.bytesIn = bytes
            job.percent = Math.min(70, Math.round((files > 0 ? files / 1000 : 0) * 70))
          }
        })
        job.files = archiveResult.files
        job.bytesIn = archiveResult.bytesIn
        job.bytesOut = archiveResult.bytesOut
        job.warnings = Array.isArray(archiveResult.warnings) ? archiveResult.warnings : []

        const client = await createClient()
        const remoteFolder = remoteBackupDir(remoteDir)
        await client.ensureDir(remoteFolder)
        const remoteName = path.basename(localArchive)
        const remotePath = `${remoteFolder}/${remoteName}`.replace(/\/+/g, '/')
        job.remotePath = remotePath
        job.phase = 'upload'
        logJob(job, `开始上传到 ${remotePath}`)

        const uploadResult = await client.upload(localArchive, remotePath, {
          signal: controller.signal,
          onProgress: ({ percent }) => {
            job.percent = 70 + Math.min(27, Math.round((percent || 0) * 0.27))
          }
        })
        job.bytesOut = uploadResult && uploadResult.bytes
          ? uploadResult.bytes
          : archiveResult.bytesOut
        job.percent = 97

        try {
          const entries = await client.list(remoteFolder)
          const names = entries.filter((e) => !e.isDir).map((e) => e.name)
          const expired = pickExpired(names, keep)
          for (const old of expired) {
            if (old === remoteName) continue
            try {
              await client.remove(`${remoteFolder}/${old}`)
              logJob(job, `已删除旧归档 ${old}`)
            } catch (err) {
              job.warnings.push(`删除旧归档 ${old} 失败：${readableError(err)}`)
            }
          }
        } catch (err) {
          job.warnings.push(`清理旧归档失败：${readableError(err)}`)
        }
        job.percent = 100
        if (client && typeof client.dispose === 'function') {
          try {
            await client.dispose()
          } catch {
            // 关闭客户端失败忽略
          }
        }
        try {
          await fsp.unlink(localArchive)
        } catch {
          // 临时文件清理失败忽略
        }
        await finishJob(job, 'done')
      } catch (err) {
        if (controller.signal.aborted) {
          await finishJob(job, 'canceled', '任务已取消')
        } else {
          await finishJob(job, 'failed', err)
        }
      }
    })()

    return job
  }

  /**
   * 自动备份专用：启动一个备份并等待其整个生命周期结束。
   * done → resolve(job)；failed/canceled → reject(Error)。
   * 若已有其它任务在跑，则先排队等待其结束，再启动（忙时不视为失败，不触发 60s 重试）。
   */
  /** 注册一个任务完成等待者；任务可能已极快完成，先查历史再注册，避免漏通知。 */
  function waitForCompletion(job, { ignoreFailure = false } = {}) {
    const settled = history.find((h) => h.id === job.id)
    if (settled && settled.state !== 'running') {
      return settled.state === 'done'
        ? Promise.resolve(settled)
        : (ignoreFailure ? Promise.resolve(settled) : Promise.reject(new Error(settled.error || '备份任务未成功完成')))
    }
    return new Promise((resolve, reject) => {
      let list = waiters.get(job.id)
      if (!list) { list = new Set(); waiters.set(job.id, list) }
      list.add({
        resolve,
        reject: ignoreFailure ? () => resolve(job) : reject
      })
    })
  }

  async function runBackupAndWait(jobId) {
    if (disposed) return
    // 若有正在运行的任务（含手动触发的备份/恢复），先等它结束再启动，避免 "busy" 被当成失败。
    while (running && !disposed) {
      await waitForCompletion(running, { ignoreFailure: true })
    }
    if (disposed) return
    // 排队等待期间设置可能变化（job 被删除/禁用/watch 关闭）：重新检查后再启动。
    const cfg = settings.jobs.find((j) => j.id === jobId)
    if (!cfg || !cfg.enabled || !cfg.watch || !cfg.watch.enabled) return
    const job = await startBackup({ jobId })
    // 先注册等待者再返回，避免极快完成时漏通知。
    return await waitForCompletion(job)
  }

  /**
   * 立即启动恢复任务，返回 running 状态 job。
   */
  async function startRestore(spec = {}) {
    if (running) throw new Error('已有备份任务在运行，请稍后再试')
    const remotePath = String(spec.remotePath ?? '').trim()
    if (!remotePath) throw new Error('缺少远端备份路径')
    const targetDir = String(spec.targetDir ?? '').trim()
    if (!targetDir) throw new Error('缺少恢复目标目录')
    const overwrite = spec.overwrite === true

    const job = makeJob({
      kind: 'restore',
      jobId: spec.jobId ?? null,
      name: `恢复 ${path.basename(remotePath)}`,
      remotePath
    })
    running = job
    const controller = new AbortController()
    controllers.set(job.id, controller)

    void (async () => {
      let localArchive = null
      try {
        await fsp.mkdir(tmpDir, { recursive: true })
        localArchive = path.join(tmpDir, `restore-${stamp()}-${randomBytes(2).toString('hex')}.tar.gz`)
        job.localArchive = localArchive
        job.phase = 'download'
        logJob(job, `开始下载 ${remotePath}`)

        const client = await createClient()
        const downloaded = await client.download(remotePath, localArchive, {
          signal: controller.signal,
          onProgress: ({ percent }) => {
            job.percent = Math.min(40, Math.round((percent || 0) * 0.4))
          }
        })
        job.bytesIn = downloaded && downloaded.bytes ? downloaded.bytes : 0

        try {
          await listArchive({ archive: localArchive, signal: controller.signal })
        } catch (err) {
          throw new Error(`远端文件不是有效的 tar.gz 备份：${readableError(err)}`)
        }

        await fsp.mkdir(targetDir, { recursive: true })
        const existing = await fsp.readdir(targetDir)
        if (existing.length > 0 && !overwrite) {
          throw new Error('目标目录非空，为避免覆盖请先清空目录，或改用 overwrite:true 重试')
        }

        job.phase = 'extract'
        const extracted = await extractArchive({
          archive: localArchive,
          destination: targetDir,
          signal: controller.signal,
          overwrite,
          onProgress: ({ files, bytes }) => {
            job.files = files
            job.bytesOut = bytes
            job.percent = 40 + Math.min(55, Math.round((files > 0 ? files / 1000 : 0) * 55))
          }
        })
        job.files = extracted.files
        job.bytesOut = extracted.bytesOut
        job.warnings = Array.isArray(extracted.warnings) ? extracted.warnings : []
        logJob(job, `已恢复到 ${targetDir}，共 ${job.files} 个文件`)

        if (client && typeof client.dispose === 'function') {
          try {
            await client.dispose()
          } catch {
            // 关闭客户端失败忽略
          }
        }
        try {
          await fsp.unlink(localArchive)
        } catch {
          // 临时文件清理失败忽略
        }
        await finishJob(job, 'done')
      } catch (err) {
        if (controller.signal.aborted) {
          await finishJob(job, 'canceled', '任务已取消')
        } else {
          await finishJob(job, 'failed', err)
        }
      }
    })()

    return job
  }

  /** 列出远端目录。 */
  async function listRemote(p = '/') {
    const client = await createClient()
    try {
      const rel = String(p ?? '/')
      const entries = await client.list(rel)
      return { path: rel, entries }
    } finally {
      if (client && typeof client.dispose === 'function') {
        try {
          await client.dispose()
        } catch {
          // 关闭客户端失败忽略
        }
      }
    }
  }

  /** 上传 base64 编码的小文件到远端。 */
  async function uploadFile({ name, dataBase64, path: dir } = {}) {
    const fileName = String(name ?? '').trim()
    if (!fileName) throw new Error('缺少文件名')
    if (fileName.includes('/') || fileName.includes('\\') || fileName === '.' || fileName === '..') {
      throw new Error('文件名不能包含路径分隔符')
    }
    const data = typeof dataBase64 === 'string' ? dataBase64 : ''
    let buffer
    try {
      buffer = Buffer.from(data, 'base64')
    } catch {
      throw new Error('文件内容不是合法的 base64')
    }
    if (buffer.length === 0) throw new Error('文件内容为空')
    const remoteDir = String(dir ?? '/')
    const remotePath = `${remoteDir.replace(/\/+$/, '')}/${fileName}`.replace(/\/+/g, '/')
    const client = await createClient()
    try {
      await client.ensureDir(remoteDir)
      await client.uploadBuffer(buffer, remotePath)
      const info = await client.stat(remotePath)
      return info || {
        name: fileName,
        path: remotePath,
        isDir: false,
        size: buffer.length,
        modified: null,
        etag: null
      }
    } finally {
      if (client && typeof client.dispose === 'function') {
        try {
          await client.dispose()
        } catch {
          // 关闭客户端失败忽略
        }
      }
    }
  }

  /** 下载远端文件到本地 downloads 目录。 */
  async function downloadRemote({ remotePath } = {}) {
    const rp = String(remotePath ?? '').trim()
    if (!rp) throw new Error('缺少远端文件路径')
    await fsp.mkdir(downloadsDir, { recursive: true })
    const name = path.basename(rp) || 'download'
    const localFile = path.join(downloadsDir, `${stamp()}-${name}`)
    const client = await createClient()
    try {
      const result = await client.download(rp, localFile)
      return { file: localFile, bytes: result && result.bytes ? result.bytes : 0, name }
    } finally {
      if (client && typeof client.dispose === 'function') {
        try {
          await client.dispose()
        } catch {
          // 关闭客户端失败忽略
        }
      }
    }
  }

  /** 删除远端文件或目录。 */
  async function deleteRemote({ path: p, recursive } = {}) {
    const rp = String(p ?? '').trim()
    if (!rp) throw new Error('缺少要删除的远端路径')
    const client = await createClient()
    try {
      let removed = 0
      if (recursive === true) {
        const walk = async (dir) => {
          const entries = await client.list(dir)
          for (const entry of entries) {
            const child = `${dir.replace(/\/+$/, '')}/${entry.name}`
            if (entry.isDir) await walk(child)
            else {
              await client.remove(child)
              removed++
            }
          }
          await client.remove(dir)
        }
        await walk(rp)
      } else {
        await client.remove(rp)
        removed = 1
      }
      return { ok: true, removed }
    } finally {
      if (client && typeof client.dispose === 'function') {
        try {
          await client.dispose()
        } catch {
          // 关闭客户端失败忽略
        }
      }
    }
  }

  /** 创建远端目录。 */
  async function mkdir(p) {
    const rp = String(p ?? '').trim()
    if (!rp) throw new Error('缺少要创建的远端目录')
    const client = await createClient()
    try {
      await client.ensureDir(rp)
      return { ok: true, path: rp }
    } finally {
      if (client && typeof client.dispose === 'function') {
        try {
          await client.dispose()
        } catch {
          // 关闭客户端失败忽略
        }
      }
    }
  }

  /** 测试连接。 */
  async function test() {
    try {
      const client = await createClient()
      try {
        const result = await client.test()
        return {
          ok: true,
          latencyMs: result && result.latencyMs !== undefined ? result.latencyMs : undefined,
          basePath: settings.remote.basePath
        }
      } finally {
        if (client && typeof client.dispose === 'function') {
          try {
            await client.dispose()
          } catch {
            // 关闭客户端失败忽略
          }
        }
      }
    } catch (err) {
      return { ok: false, error: readableError(err), basePath: settings.remote.basePath }
    }
  }

  /** 取消正在运行的任务（尽力而为）。 */
  function cancel(jobId) {
    const id = String(jobId ?? '')
    if (!running || (running.id !== id && running.jobId !== id)) return false
    const controller = controllers.get(running.id)
    if (controller) controller.abort()
    return true
  }

  /** 最近 50 条历史，倒序。 */
  function jobs() {
    return history.slice(0, HISTORY_LIMIT)
  }

  /** 当前活动任务摘要。 */
  function active() {
    if (!running) return null
    return {
      jobId: running.jobId || running.id,
      kind: running.kind,
      phase: running.phase,
      percent: running.percent,
      files: running.files,
      bytes: running.bytesOut,
      current: running.remotePath || running.localArchive || '',
      startedAt: running.startedAt
    }
  }

  /** 完整状态（含文件变更监视器状态）。 */
  async function state() {
    return {
      settings: await safeSettings(),
      jobs: jobs(),
      active: active(),
      watchers: watchManager.state(settings.jobs),
      remote: {}
    }
  }

  /** 释放资源：清空所有定时器、监视器，并中止进行中的任务。 */
  async function dispose() {
    if (disposed) return
    disposed = true
    watchManager.dispose()
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    for (const controller of controllers.values()) controller.abort()
    controllers.clear()
    // 释放所有仍在等待的 watcher，避免 dispose 后悬挂 Promise。
    for (const list of waiters.values()) {
      for (const waiter of list) waiter.resolve(null)
    }
    waiters.clear()
    running = null
  }

  // ---- 初始化：从磁盘加载状态 ----
  loadSettings()
  loadHistory()
  scheduleTimers()
  reconcileWatchers()

  return {
    settings: async () => ({ ...settings, jobs: settings.jobs.map((j) => ({ ...j })) }),
    safeSettings,
    updateSettings: async (patch = {}) => {
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new Error('设置必须是对象')
      }
      const next = { ...settings }
      if (patch.remote !== undefined) next.remote = mergeRemote(settings.remote, patch.remote)
      if (patch.defaults !== undefined) next.defaults = mergeDefaults(settings.defaults, patch.defaults)
      if (patch.jobs !== undefined) {
        if (!Array.isArray(patch.jobs)) throw new Error('jobs 必须是数组')
        next.jobs = patch.jobs.map(validateJob)
      }
      // 未知字段一律忽略。
      // 先原子写盘成功，再换入内存 settings：避免写失败导致“半应用”。
      await atomicWrite(settingsFile, next)
      settings = next
      scheduleTimers()
      reconcileWatchers()
      return safeSettings()
    },
    savePassword: async (value) => {
      const text = typeof value === 'string' ? value.trim() : ''
      if (!credentials || typeof credentials.modifyRecord !== 'function') {
        throw new Error('当前环境不支持保存密码')
      }
      if (text === '') {
        if (typeof credentials.deleteRecord === 'function') {
          try {
            await credentials.deleteRecord(CREDENTIAL_KEY)
          } catch {
            // 删除失败按已清除处理
          }
        }
        return { configured: false, masked: '' }
      }
      await credentials.modifyRecord(CREDENTIAL_KEY, async () => ({
        kind: 'api-key',
        key: text
      }))
      return { configured: true, masked: maskPassword(text) }
    },
    client: createClient,
    test,
    startBackup,
    startRestore,
    listRemote,
    uploadFile,
    downloadRemote,
    deleteRemote,
    mkdir,
    cancel,
    jobs,
    active,
    state,
    dispose
  }
}
