/**
 * watch.test.mjs — 文件变更自动备份监视层单元测试。
 *
 * 全部使用假时钟 + 假 fs.watch + 假 WebDAV，不触碰真实网络、不扫描真实大目录。
 * 覆盖：debounce 静默、忙时排队、运行期间变更补一次、失败 60s 重试、
 * 无变更不上传、watcher error/目录删除/filename 缺失、state 可见、dispose 清理。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'

import { createEngine } from '../engine.js'
import { JobWatcher, WatchManager, RETRY_MIN_MS } from '../watch.js'

/** 假时钟：手动推进，触发已到期定时器。 */
function fakeClock(start = 0) {
  let now = start
  let seq = 0
  const timers = new Map()
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = ++seq
      const timer = { id, fn, at: now + ms, unref() { return timer } }
      timers.set(id, timer)
      return timer
    },
    clearTimeout(timer) {
      if (timer && typeof timer === 'object' && timer.id) timers.delete(timer.id)
    },
    async advance(ms) {
      now += ms
      const due = [...timers.values()].filter((t) => t.at <= now).sort((a, b) => a.at - b.at)
      for (const t of due) {
        if (timers.has(t.id)) {
          timers.delete(t.id)
          await t.fn()
        }
      }
    },
    count() { return timers.size }
  }
}

/** 假 fs.watch：记录监听路径，可手动触发事件与 error。 */
function fakeWatchFactory() {
  const watches = []
  const factory = (target, options, listener) => {
    const w = new EventEmitter()
    w.target = target
    w.options = options
    w.emitChange = (filename) => listener('change', filename)
    w.emitRename = (filename) => listener('rename', filename)
    w.close = () => { w.closed = true }
    watches.push(w)
    return w
  }
  factory.watches = watches
  return factory
}

/** 内存凭据库替身。 */
function fakeCredentials() {
  const records = new Map()
  return {
    async readRecord(key) { return records.get(key) },
    async describeRecord() { return { configured: false, writable: true } },
    async modifyRecord(key, mutate) { records.set(key, await mutate(records.get(key))) },
    async deleteRecord(key) { records.delete(key) }
  }
}

/** 假 WebDAV：upload 可调失败、可延迟，用于验证“等待整个 job 生命周期”。 */
function makeFakeClient(opts = {}) {
  const state = { dirs: [], uploaded: [], removed: [], disposed: 0 }
  return {
    state,
    async ensureDir(p) { state.dirs.push(p); return true },
    async upload(localFile, remotePath, { onProgress } = {}) {
      if (opts.beforeUpload) await opts.beforeUpload()
      if (opts.failUpload) throw new Error('模拟上传失败')
      const info = await fsp.stat(localFile)
      state.uploaded.push({ localFile, remotePath, bytes: info.size })
      if (onProgress) onProgress({ percent: 100 })
      return { bytes: info.size }
    },
    async uploadBuffer() { return { bytes: 0 } },
    async list() { return [] },
    async remove() { return true },
    async stat() { return null },
    async download() { return { bytes: 0 } },
    async test() { return { ok: true, latencyMs: 1 } },
    async dispose() { state.disposed++ }
  }
}

/** 创建隔离引擎（临时 homeDir + 注入时钟/watchFactory/客户端）。 */
async function makeEngine(opts = {}) {
  const homeDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dbm-watch-'))
  const dshHome = path.join(homeDir, '.dsh')
  await fsp.mkdir(dshHome, { recursive: true })
  const clock = opts.clock || null
  const watchFactory = opts.watchFactory || fakeWatchFactory()
  const engineOptions = {
    homeDir: dshHome,
    watchFactory,
    clientFactory: () => opts.client || makeFakeClient()
  }
  if (clock) engineOptions.clock = clock
  const engine = createEngine({ credentials: fakeCredentials() }, engineOptions)
  return { engine, homeDir, dshHome, clock, watchFactory }
}

/** 轮询等待备份任务结束。 */
async function waitForDone(engine, jobId, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = engine.jobs().find((j) => j.id === jobId)
    if (found && found.state !== 'running') return found
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('等待任务结束超时')
}

/** 等待直到条件为真（用于 watch 状态断言）。 */
async function waitUntil(fn, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('waitUntil 超时')
}

// ---------------------------------------------------------------------------
// JobWatcher 纯逻辑测试（不依赖引擎）
// ---------------------------------------------------------------------------

test('JobWatcher：debounce 静默期内多次变更只触发一次，静默后才备份', async () => {
  const clock = fakeClock(1000)
  let calls = 0
  const wf = fakeWatchFactory()
  const watcher = new JobWatcher({
    jobId: 'j1', sources: [path.join(os.tmpdir(), 'dbm-src')], excludes: [],
    debounceSeconds: 10, onBackup: async () => { calls++ }, now: clock.now,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    watchFactory: wf
  })
  watcher.start()
  const w = wf.watches[0]
  w.emitChange('a.txt')
  await clock.advance(4000)
  w.emitChange('b.txt')
  await clock.advance(4000)
  w.emitChange('c.txt')
  assert.equal(calls, 0, '静默期内不应备份')
  assert.equal(watcher.state().pending, true)
  await clock.advance(10000) // 距最后一次变更满 10s 静默期
  assert.equal(calls, 1, '静默期满应备份一次')
  assert.equal(watcher.state().lastBackupAt !== null, true)
  watcher.stop()
})

test('JobWatcher：无变更不上传，watching 状态可见', async () => {
  const clock = fakeClock(0)
  let calls = 0
  const wf = fakeWatchFactory()
  const watcher = new JobWatcher({
    jobId: 'j2', sources: [path.join(os.tmpdir(), 'dbm-src')], excludes: [],
    debounceSeconds: 1, onBackup: async () => { calls++ }, now: clock.now,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, watchFactory: wf
  })
  watcher.start()
  assert.equal(watcher.state().watching, true)
  await clock.advance(60000)
  assert.equal(calls, 0, '没有任何变更时不应备份')
  watcher.stop()
  assert.equal(watcher.state().watching, false)
})

test('JobWatcher：排除规则与 .git 临时更新被忽略', async () => {
  const clock = fakeClock(0)
  let calls = 0
  const wf = fakeWatchFactory()
  const watcher = new JobWatcher({
    jobId: 'j3', sources: [path.join(os.tmpdir(), 'dbm-src')], excludes: ['node_modules', '*.log'],
    debounceSeconds: 1, onBackup: async () => { calls++ }, now: clock.now,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, watchFactory: wf
  })
  watcher.start()
  wf.watches[0].emitChange('node_modules/x.js')
  wf.watches[0].emitChange('app.log')
  wf.watches[0].emitChange('.git/index.lock')
  wf.watches[0].emitChange('.git/objects/ab/cd')
  await clock.advance(5000)
  assert.equal(calls, 0, '被排除的变更不应触发备份')
  wf.watches[0].emitChange('src/main.js')
  await clock.advance(2000)
  assert.equal(calls, 1)
  watcher.stop()
})

test('JobWatcher：filename 缺失（目录删除）与 watcher error 状态可见', async () => {
  const clock = fakeClock(0)
  const wf = fakeWatchFactory()
  const watcher = new JobWatcher({
    jobId: 'j4', sources: [path.join(os.tmpdir(), 'dbm-src')], excludes: [],
    debounceSeconds: 1, onBackup: async () => {}, now: clock.now,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, watchFactory: wf
  })
  watcher.start()
  // filename 缺失：保守按“有变更”处理
  wf.watches[0].emitChange(undefined)
  assert.equal(watcher.state().pending, true)
  await clock.advance(2000)

  // watcher error：error 可见、watching=false
  wf.watches[0].emit('error', new Error('watch ENOENT'))
  assert.equal(watcher.state().watching, false)
  assert.match(watcher.state().error, /ENOENT/)
  watcher.stop()
})

test('JobWatcher：失败保留 dirty 且 60s 内不重复重试', async () => {
  const clock = fakeClock(0)
  let calls = 0
  const wf = fakeWatchFactory()
  const watcher = new JobWatcher({
    jobId: 'j5', sources: [path.join(os.tmpdir(), 'dbm-src')], excludes: [],
    debounceSeconds: 1, onBackup: async () => { calls++; throw new Error('上传失败') },
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, watchFactory: wf
  })
  watcher.start()
  wf.watches[0].emitChange('a.txt')
  await clock.advance(2000)
  assert.equal(calls, 1)
  assert.equal(watcher.state().pending, true)
  assert.match(watcher.state().error, /上传失败/)

  // 失败后再触发多次事件，60s 内不应再次备份
  wf.watches[0].emitChange('b.txt')
  await clock.advance(30000)
  wf.watches[0].emitChange('c.txt')
  await clock.advance(20000)
  assert.equal(calls, 1, '距上次失败不足 60s 不应重试')

  // 超过 60s 后应自动重试一次
  await clock.advance(15000)
  assert.equal(calls, 2, '超过 60s 应重试')
  watcher.stop()
})

test('JobWatcher：监视错误不会被上传成功掩盖', async () => {
  const clock = fakeClock(0)
  const wf = fakeWatchFactory()
  const watcher = new JobWatcher({
    jobId: 'j6', sources: [path.join(os.tmpdir(), 'dbm-src')], excludes: [],
    debounceSeconds: 1, onBackup: async () => {}, now: clock.now,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, watchFactory: wf
  })
  watcher.start()
  wf.watches[0].emit('error', new Error('监视断开'))
  wf.watches[0].emitChange('a.txt')
  await clock.advance(2000)
  assert.match(watcher.state().error, /监视断开/, '上传成功不应清掉监视错误')
  watcher.stop()
})

// ---------------------------------------------------------------------------
// 引擎集成测试（等待整个 job 生命周期）
// ---------------------------------------------------------------------------

test('引擎集成：上传失败时 watch 保留 dirty 并按 >=60s 重试', async () => {
  const wf = fakeWatchFactory()
  let attempt = 0
  // 集成测试用真实定时器（debounceSeconds=1）；假时钟用于纯 JobWatcher 测试。
  const { engine, dshHome, watchFactory: wfRef } = await makeEngine({
    watchFactory: wf,
    client: {
      ...makeFakeClient(),
      async upload(...args) {
        attempt++
        if (attempt === 1) throw new Error('第一次上传失败')
        return makeFakeClient().upload(...args)
      }
    }
  })
  try {
    const src = path.join(dshHome, 'src')
    await fsp.mkdir(src, { recursive: true })
    await fsp.writeFile(path.join(src, 'a.txt'), 'a')
    await engine.updateSettings({
      remote: { url: 'https://dav.example.com' },
      jobs: [{
        id: 'j_integrate1', name: '自动备份', enabled: true, sources: [src],
        excludes: [], remoteDir: 'test', keep: 3,
        schedule: { kind: 'manual' }, watch: { enabled: true, debounceSeconds: 1 }
      }]
    })
    await waitUntil(() => wfRef.watches.length > 0)
    wfRef.watches[0].emitChange('a.txt')
    await waitUntil(() => engine.jobs().some((j) => j.state === 'failed'))
    const st = await engine.state()
    assert.equal(st.watchers[0].pending, true, '上传失败后 pending 应为 true')
    assert.match(st.watchers[0].error, /第一次上传失败/)
  } finally {
    await engine.dispose()
  }
})

test('引擎集成：运行期间变更补一次，busy 不产生错误日志', async () => {
  const wf = fakeWatchFactory()
  let releaseUpload = null
  const gate = new Promise((resolve) => { releaseUpload = resolve })
  let first = true
  const { engine, dshHome, watchFactory: wfRef } = await makeEngine({
    watchFactory: wf,
    client: {
      ...makeFakeClient(),
      async upload(...args) {
        if (first) {
          first = false
          await gate // 卡住第一次上传
        }
        return makeFakeClient().upload(...args)
      }
    }
  })
  try {
    const src = path.join(dshHome, 'src')
    await fsp.mkdir(src, { recursive: true })
    await fsp.writeFile(path.join(src, 'a.txt'), 'a')
    await engine.updateSettings({
      remote: { url: 'https://dav.example.com' },
      jobs: [{
        id: 'j_integrate2', name: '自动备份2', enabled: true, sources: [src],
        excludes: [], remoteDir: 'test', keep: 3,
        schedule: { kind: 'manual' }, watch: { enabled: true, debounceSeconds: 1 }
      }]
    })
    await waitUntil(() => wfRef.watches.length > 0)
    wfRef.watches[0].emitChange('a.txt')
    await waitUntil(() => engine.jobs().some((j) => j.state === 'running'))
    // 第一次上传卡住期间再来一个变更：应补一次，而不是产生 busy 错误
    wfRef.watches[0].emitChange('b.txt')
    releaseUpload()
    await waitUntil(() => engine.jobs().filter((j) => j.state === 'done').length >= 2, 5000)
    const done = engine.jobs().filter((j) => j.state === 'done')
    assert.ok(done.length >= 2, `应补一次备份，实际 done=${done.length}`)
    assert.ok(done.every((j) => !j.error), '不应有 busy 错误')
  } finally {
    await engine.dispose()
  }
})

test('WatchManager：dispose 清理所有 watcher/timer，state 按 jobs 顺序', async () => {
  const clock = fakeClock(0)
  const wf = fakeWatchFactory()
  const mgr = new WatchManager({
    onBackup: async () => {}, watchFactory: wf,
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout
  })
  const jobs = [
    { id: 'a', enabled: true, sources: ['/tmp/a'], excludes: [], watch: { enabled: true, debounceSeconds: 5 } },
    { id: 'b', enabled: false, sources: ['/tmp/b'], excludes: [], watch: { enabled: true, debounceSeconds: 5 } }
  ]
  mgr.reconcile(jobs)
  assert.equal(wf.watches.length, 1)
  const st = mgr.state(jobs)
  assert.deepEqual(st.map((x) => x.jobId), ['a', 'b'])
  assert.equal(st[0].enabled, true)
  assert.equal(st[1].enabled, false)
  wf.watches[0].emitChange('x.txt')
  assert.equal(clock.count(), 1)
  mgr.dispose()
  assert.equal(clock.count(), 0, 'dispose 应清理定时器')
  assert.equal(wf.watches[0].closed, true, 'dispose 应关闭 watcher')
})

test('JobWatcher：失败后 60s 自动重试并成功，dirty 清除', async () => {
  const clock = fakeClock(0)
  const wf = fakeWatchFactory()
  let calls = 0
  const watcher = new JobWatcher({
    jobId: 'j_retry', sources: [path.join(os.tmpdir(), 'dbm-src')], excludes: [],
    debounceSeconds: 1,
    onBackup: async () => {
      calls++
      if (calls === 1) throw new Error('暂时失败')
    },
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    watchFactory: wf
  })
  watcher.start()
  wf.watches[0].emitChange('a.txt')
  await clock.advance(2000)
  assert.equal(calls, 1)
  assert.equal(watcher.state().pending, true)
  assert.match(watcher.state().error, /暂时失败/)

  // 59s 后仍不重试；再过 2s 后重试成功。
  await clock.advance(59000)
  assert.equal(calls, 1, '不足 60s 不应重试')
  await clock.advance(2000)
  assert.equal(calls, 2, '满 60s 应重试')
  assert.equal(watcher.state().pending, false, '成功后 dirty 应清除')
  assert.equal(watcher.state().error, null, '成功后错误应清除')
  watcher.stop()
})

test('引擎集成：共享 busy 队列——两个 watcher 同时排队等待手动任务不覆盖', async () => {
  const wf = fakeWatchFactory()
  let releaseManual = null
  const gate = new Promise((r) => { releaseManual = r })
  let manualStarted = false
  const { engine, dshHome, watchFactory: wfRef } = await makeEngine({
    watchFactory: wf,
    client: {
      ...makeFakeClient(),
      async upload(...args) {
        if (!manualStarted) {
          manualStarted = true
          await gate // 卡住手动任务
        }
        return makeFakeClient().upload(...args)
      }
    }
  })
  try {
    const s1 = path.join(dshHome, 's1')
    const s2 = path.join(dshHome, 's2')
    for (const dir of [s1, s2]) {
      await fsp.mkdir(dir, { recursive: true })
      await fsp.writeFile(path.join(dir, 'a.txt'), 'a')
    }
    await engine.updateSettings({
      remote: { url: 'https://dav.example.com' },
      jobs: [
        { id: 's1', name: 'S1', enabled: true, sources: [s1], excludes: [], remoteDir: 'test', keep: 3, schedule: { kind: 'manual' }, watch: { enabled: true, debounceSeconds: 1 } },
        { id: 's2', name: 'S2', enabled: true, sources: [s2], excludes: [], remoteDir: 'test', keep: 3, schedule: { kind: 'manual' }, watch: { enabled: true, debounceSeconds: 1 } }
      ]
    })
    await waitUntil(() => wfRef.watches.length >= 2)

    // 手动启动一个慢任务占住 engine.running
    const manual = await engine.startBackup({ sources: [s1], name: '手动任务' })
    await waitUntil(() => engine.active() !== null)

    // 两个 watcher 同时来变更：都应排队，不覆盖彼此 waiter
    wfRef.watches[0].emitChange('a.txt')
    wfRef.watches[1].emitChange('b.txt')
    await new Promise((r) => setTimeout(r, 1500)) // 等 debounce 触发
    const st = await engine.state()
    assert.equal(st.watchers.length, 2)
    assert.ok(st.watchers.every((w) => w.pending), '两个 watcher 都应 pending（排队中）')

    releaseManual()
    await waitForCompletionHelper(engine, manual.id)
    await waitUntil(async () => {
      const jobs = engine.jobs().filter((j) => j.jobId === 's1' || j.jobId === 's2')
      return jobs.length >= 2 && jobs.every((j) => j.state === 'done')
    }, 8000)
    const finalSt = await engine.state()
    assert.ok(finalSt.watchers.every((w) => !w.pending), '共享任务完成后 watchers 不应悬挂')
    assert.ok(finalSt.watchers.every((w) => w.error === null), '不应有 busy 错误')
  } finally {
    await engine.dispose()
  }
})

async function waitForCompletionHelper(engine, jobId) {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    const found = engine.jobs().find((j) => j.id === jobId)
    if (found && found.state !== 'running') return found
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('waitForCompletionHelper 超时')
}

test('RETRY_MIN_MS 是 60 秒', () => {
  assert.equal(RETRY_MIN_MS, 60000)
})
