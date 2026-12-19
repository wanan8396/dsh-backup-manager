/**
 * engine.test.mjs — @local/backup-manager 引擎单元测试。
 *
 * 覆盖：默认设置与校验、密码脱敏、原子写、保留策略、并发保护、
 * 任务生命周期（真实归档 + 假上传）、dispose 清理定时器。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createEngine, pickExpired, maskPassword } from '../engine.js'

/** 内存凭据库替身，记录明文但不写入任何 JSON 文件。 */
function fakeCredentials(initial = null) {
  const records = new Map()
  if (initial !== null) records.set('backup-manager/webdav', { kind: 'api-key', key: initial })
  return {
    records,
    async readRecord(key) {
      return records.get(key)
    },
    async describeRecord(key) {
      const record = records.get(key)
      return record ? { configured: true, kind: record.kind, writable: true } : { configured: false, writable: true }
    },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next === undefined) return
      if (next === null) records.delete(key)
      else records.set(key, next)
    },
    async deleteRecord(key) {
      records.delete(key)
    }
  }
}

/** 创建一个隔离的临时 homeDir 与引擎。 */
async function makeEngine(opts = {}) {
  const homeDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dbm-engine-'))
  // 设置文件在 path.dirname(homeDir)/backup-manager.json，dataDir 在 homeDir/backup-manager；
  // 为了隔离，把 homeDir 指向临时目录下的 .dsh 子目录。
  const dshHome = path.join(homeDir, '.dsh')
  await fsp.mkdir(dshHome, { recursive: true })
  const credentials = opts.credentials || fakeCredentials()
  // homeDir 走 options（真实 Cordis ctx 是 Proxy，读取未声明属性会抛错）。
  const engine = createEngine({ credentials }, { ...(opts.clientFactory ? { clientFactory: opts.clientFactory } : {}), homeDir: dshHome })
  return { engine, homeDir, dshHome, credentials, settingsFile: path.join(dshHome, 'backup-manager.json') }
}

/** 假 WebDAV 客户端：满足 engine 用到的接口，上传只记录调用，不写网络。 */
function makeFakeClient() {
  const state = { dirs: [], uploaded: [], removed: [], disposed: 0, listed: [] }
  return {
    state,
    async ensureDir(p) {
      state.dirs.push(p)
      return true
    },
    async upload(localFile, remotePath, { onProgress } = {}) {
      const info = await fsp.stat(localFile)
      state.uploaded.push({ localFile, remotePath, bytes: info.size })
      if (onProgress) onProgress({ percent: 100 })
      return { bytes: info.size }
    },
    async uploadBuffer(buffer, remotePath) {
      state.uploaded.push({ remotePath, bytes: buffer.length })
      return { bytes: buffer.length }
    },
    async list(p) {
      state.listed.push(p)
      return []
    },
    async remove(p) {
      state.removed.push(p)
      return true
    },
    async stat(p) {
      return { name: path.basename(p), path: p, isDir: false, size: 0, modified: null, etag: null }
    },
    async download() {
      return { bytes: 0 }
    },
    async test() {
      return { ok: true, latencyMs: 1, status: 207 }
    },
    async dispose() {
      state.disposed++
    }
  }
}

test('默认设置完整且合法，未知字段被忽略', async () => {
  const { engine, settingsFile } = await makeEngine()
  try {
    const s = await engine.settings()
    assert.equal(s.version, 1)
    assert.equal(s.remote.basePath, 'dsh-backups')
    assert.equal(s.remote.trustAllCerts, true)
    assert.equal(s.defaults.keep, 5)
    assert.ok(Array.isArray(s.defaults.excludes) && s.defaults.excludes.includes('node_modules'))
    assert.deepEqual(s.jobs, [])
    assert.ok(s.password === undefined, 'settings() 不应包含 password 字段')

    // 写入未知字段：应被忽略且不落盘。
    const safe = await engine.updateSettings({ remote: { username: 'u' }, unknownField: 'x' })
    assert.equal(safe.remote.username, 'u')
    assert.equal(safe.unknownField, undefined)
    const raw = JSON.parse(await fsp.readFile(settingsFile, 'utf8'))
    assert.equal(raw.unknownField, undefined)
  } finally {
    await engine.dispose()
    await fsp.rm(path.dirname(settingsFile), { recursive: true, force: true })
  }
})

test('updateSettings 校验：keep 越界、url 非 http、非法类型抛中文错误', async () => {
  const { engine } = await makeEngine()
  try {
    await assert.rejects(
      () => engine.updateSettings({ defaults: { keep: 0 } }),
      /keep/
    )
    await assert.rejects(
      () => engine.updateSettings({ defaults: { keep: 366 } }),
      /keep/
    )
    await assert.rejects(
      () => engine.updateSettings({ defaults: { keep: 1.5 } }),
      /整数/
    )
    await assert.rejects(
      () => engine.updateSettings({ remote: { url: 'ftp://example.com' } }),
      /http/
    )
    await assert.rejects(
      () => engine.updateSettings({ remote: { url: 'https://user:pass@example.com' } }),
      /账号或密码/
    )
    await assert.rejects(
      () => engine.updateSettings({ remote: { url: 'not a url' } }),
      /URL/
    )
    await assert.rejects(
      () => engine.updateSettings({ remote: { trustAllCerts: 'yes' } }),
      /布尔/
    )
  } finally {
    await engine.dispose()
  }
})

test('maskPassword：有密码固定八星，不泄露长度/首尾，空串返回空', () => {
  assert.equal(maskPassword('1234'), '********')
  assert.equal(maskPassword('12345678'), '********')
  const masked = maskPassword('abcdefghij')
  assert.equal(masked, '********')
  assert.ok(!masked.includes('ab') && !masked.includes('ij'))
  assert.equal(maskPassword(''), '')
})

test('savePassword：脱敏返回、空串清除、明文永不出现于设置文件与返回值', async () => {
  const { engine, credentials, settingsFile } = await makeEngine()
  try {
    const result = await engine.savePassword('secret-password-123')
    assert.equal(result.configured, true)
    assert.equal(result.masked, '********')
    assert.ok(!JSON.stringify(result).includes('secret-password-123'))

    const safe = await engine.safeSettings()
    assert.equal(safe.password.configured, true)
    assert.equal(safe.password.masked, '********')
    assert.ok(!JSON.stringify(safe).includes('secret-password-123'))

    // 密码只在凭据库中，绝不出现在设置文件（文件可能尚未创建）。
    let disk = ''
    try {
      disk = await fsp.readFile(settingsFile, 'utf8')
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
    assert.ok(!disk.includes('secret-password-123'))
    assert.ok(!disk.includes('password'))
    assert.deepEqual(credentials.records.get('backup-manager/webdav'), {
      kind: 'api-key',
      key: 'secret-password-123'
    })

    const cleared = await engine.savePassword('')
    assert.deepEqual(cleared, { configured: false, masked: '' })
    const safe2 = await engine.safeSettings()
    assert.equal(safe2.password.configured, false)
    assert.equal(safe2.password.masked, '')
    assert.equal(credentials.records.has('backup-manager/webdav'), false)
  } finally {
    await engine.dispose()
  }
})

test('原子写：更新设置后 JSON 可解析，且无临时文件残留', async () => {
  const { engine, dshHome, settingsFile } = await makeEngine()
  try {
    await engine.updateSettings({ remote: { url: 'https://dav.example.com' } })
    const parsed = JSON.parse(await fsp.readFile(settingsFile, 'utf8'))
    assert.equal(parsed.remote.url, 'https://dav.example.com')

    const files = await fsp.readdir(dshHome)
    assert.ok(
      files.every((f) => !f.endsWith('.tmp')),
      `发现残留临时文件：${files.filter((f) => f.endsWith('.tmp')).join(', ')}`
    )
  } finally {
    await engine.dispose()
    await fsp.rm(dshHome, { recursive: true, force: true })
  }
})

test('pickExpired：按时间戳倒序保留最近 keep 份，其余待删除', () => {
  const names = [
    'demo-20261218-010000.tar.gz',
    'demo-20261220-010000.tar.gz',
    'demo-20261219-010000.tar.gz',
    'demo-20261217-010000.tar.gz',
    'demo-20261220-020000.tar.gz'
  ]
  assert.deepEqual(pickExpired(names, 2), [
    'demo-20261219-010000.tar.gz',
    'demo-20261218-010000.tar.gz',
    'demo-20261217-010000.tar.gz'
  ])
  assert.deepEqual(pickExpired(names, 5), [])
  // 非归档名忽略；非法 keep 按 1 处理。
  assert.deepEqual(pickExpired(['notes.txt', 'a-20260101-000000.tar.gz'], 1), [])
})

test('并发保护：running 时再次 startBackup 抛中文错误', async () => {
  const client = makeFakeClient()
  const { engine, homeDir } = await makeEngine({ clientFactory: () => client })
  try {
    const sourceDir = path.join(homeDir, 'src')
    await fsp.mkdir(sourceDir, { recursive: true })
    await fsp.writeFile(path.join(sourceDir, 'hello.txt'), 'hello')
    await engine.updateSettings({ remote: { url: 'https://dav.example.com' } })

    const first = await engine.startBackup({ sources: [sourceDir], name: '并发测试' })
    assert.equal(first.state, 'running')
    await assert.rejects(
      () => engine.startBackup({ sources: [sourceDir] }),
      /已有备份任务在运行/
    )
    // 等待首个任务结束，便于清理。
    await waitForDone(engine, first.id)
  } finally {
    await engine.dispose()
    await fsp.rm(homeDir, { recursive: true, force: true })
  }
})

test('job 生命周期：真实归档 + 假上传，state 变 done，files/bytesOut>0', async () => {
  const client = makeFakeClient()
  const { engine, homeDir } = await makeEngine({ clientFactory: () => client })
  try {
    const sourceDir = path.join(homeDir, 'src')
    await fsp.mkdir(path.join(sourceDir, 'nested'), { recursive: true })
    await fsp.writeFile(path.join(sourceDir, 'hello.txt'), 'hello backup manager')
    await fsp.writeFile(path.join(sourceDir, 'nested', 'data.txt'), 'nested data content')
    await engine.updateSettings({ remote: { url: 'https://dav.example.com' } })

    const job = await engine.startBackup({
      sources: [sourceDir],
      name: '端到端',
      remoteDir: 'demo',
      keep: 3
    })
    const finished = await waitForDone(engine, job.id)

    assert.equal(finished.state, 'done', `任务失败：${finished.error}`)
    assert.ok(finished.files > 0, `files=${finished.files}`)
    assert.ok(finished.bytesOut > 0, `bytesOut=${finished.bytesOut}`)
    assert.ok(finished.remotePath, '应记录远端路径')
    assert.ok(finished.finishedAt, '应记录完成时间')
    assert.equal(client.state.uploaded.length, 1)
    assert.ok(client.state.uploaded[0].bytes > 0)
    assert.deepEqual(client.state.dirs, ['/dsh-backups/demo'])

    const history = engine.jobs()
    assert.equal(history[0].id, finished.id)
    assert.equal(engine.active(), null)
  } finally {
    await engine.dispose()
    await fsp.rm(homeDir, { recursive: true, force: true })
  }
})

test('dispose 后定时器被清除', async () => {
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  const cleared = []
  globalThis.setTimeout = (fn, ms, ...args) => {
    return originalSetTimeout(fn, ms, ...args)
  }
  globalThis.clearTimeout = (timer) => {
    cleared.push(timer)
    return originalClearTimeout(timer)
  }
  let engine
  try {
    const created = await makeEngine()
    engine = created.engine
    await engine.updateSettings({
      jobs: [{
        id: 'j_timer001',
        name: '定时备份',
        sources: [],
        enabled: true,
        schedule: { kind: 'interval', minutes: 60 }
      }]
    })
    // 清空 updateSettings 重建定时器时的调用记录，只观察 dispose 本身。
    cleared.length = 0
    await engine.dispose()
    assert.ok(cleared.length > 0, 'dispose() 应调用 clearTimeout 清理定时器')
    await engine.dispose() // 幂等
  } finally {
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
    if (engine) {
      await engine.dispose()
    }
  }
})

test('job.watch 配置校验：缺省值、边界、非法类型抛中文错误', async () => {
  const { engine } = await makeEngine()
  try {
    const safe = await engine.updateSettings({
      jobs: [{
        id: 'j_watch001', name: '监视任务', enabled: true, sources: [],
        schedule: { kind: 'manual' }
      }]
    })
    assert.deepEqual(safe.jobs[0].watch, { enabled: false, debounceSeconds: 60 })

    const safe2 = await engine.updateSettings({
      jobs: [{
        id: 'j_watch002', name: '监视任务2', enabled: true, sources: [],
        watch: { enabled: true, debounceSeconds: 1 }
      }]
    })
    assert.deepEqual(safe2.jobs[0].watch, { enabled: true, debounceSeconds: 1 })

    await assert.rejects(
      () => engine.updateSettings({ jobs: [{ id: 'j_x', watch: { debounceSeconds: 0 } }] }),
      /debounceSeconds/
    )
    await assert.rejects(
      () => engine.updateSettings({ jobs: [{ id: 'j_x', watch: { debounceSeconds: 3601 } }] }),
      /debounceSeconds/
    )
    await assert.rejects(
      () => engine.updateSettings({ jobs: [{ id: 'j_x', watch: { debounceSeconds: 1.5 } }] }),
      /整数/
    )
    await assert.rejects(
      () => engine.updateSettings({ jobs: [{ id: 'j_x', watch: 'yes' }] }),
      /watch/
    )
  } finally {
    await engine.dispose()
  }
})

test('state() 返回 watchers：每个 job 一条，未启用时 enabled:false', async () => {
  const { engine } = await makeEngine()
  try {
    await engine.updateSettings({
      jobs: [
        { id: 'j_w_disabled', name: '关闭', enabled: true, sources: [], watch: { enabled: false, debounceSeconds: 60 } },
        { id: 'j_w_enabled', name: '开启', enabled: true, sources: [], watch: { enabled: true, debounceSeconds: 60 } }
      ]
    })
    const st = await engine.state()
    assert.ok(Array.isArray(st.watchers))
    assert.equal(st.watchers.length, 2)
    assert.equal(st.watchers[0].jobId, 'j_w_disabled')
    assert.equal(st.watchers[0].enabled, false)
    assert.equal(st.watchers[0].watching, false)
    // 第二个 job watch.enabled=true，enabled 应反映配置（与能否建立监听无关）。
    assert.equal(st.watchers[1].jobId, 'j_w_enabled')
    assert.equal(st.watchers[1].enabled, true)
    assert.equal(st.watchers[1].watching, false)
    assert.ok(st.watchers[1].error, '空 sources 应有可见错误')
    for (const w of st.watchers) {
      assert.equal(w.pending, false)
      assert.equal(w.lastChangeAt, null)
      assert.equal(w.lastBackupAt, null)
    }
  } finally {
    await engine.dispose()
  }
})

test('普通同名 backup-manager 目录作为源时不应被误排除', async () => {
  const client = makeFakeClient()
  const { engine, homeDir } = await makeEngine({ clientFactory: () => client })
  try {
    // 源目录位于临时 homeDir 之外，且名字恰好叫 backup-manager（与插件数据目录同名）。
    const srcRoot = path.join(homeDir, 'project')
    await fsp.mkdir(path.join(srcRoot, 'backup-manager'), { recursive: true })
    await fsp.writeFile(path.join(srcRoot, 'backup-manager', 'source.txt'), 'keep me')
    await fsp.writeFile(path.join(srcRoot, 'readme.txt'), 'readme')
    await engine.updateSettings({ remote: { url: 'https://dav.example.com' } })
    const job = await engine.startBackup({ sources: [srcRoot], name: '同名目录测试' })
    const finished = await waitForDone(engine, job.id)
    assert.equal(finished.state, 'done', `任务失败：${finished.error}`)
    // 2 个文件：backup-manager/source.txt 与 readme.txt（同名目录未被误排除）
    assert.equal(finished.files, 2, `files=${finished.files}，同名目录不应被误排除`)
  } finally {
    await engine.dispose()
    await fsp.rm(homeDir, { recursive: true, force: true })
  }
})

test('startBackup 强制排除插件自身 dataDir，且拒绝直接备份 dataDir', async () => {
  const client = makeFakeClient()
  const { engine, dshHome } = await makeEngine({ clientFactory: () => client })
  try {
    const dataDir = path.join(dshHome, 'backup-manager')
    await fsp.mkdir(path.join(dataDir, 'tmp'), { recursive: true })
    await fsp.mkdir(path.join(dataDir, 'downloads'), { recursive: true })
    await fsp.writeFile(path.join(dataDir, 'history.json'), 'history')
    await fsp.writeFile(path.join(dataDir, 'tmp', 'fake.tar.gz'), 'not-a-real-archive')
    await fsp.writeFile(path.join(dshHome, 'backup-manager.json'), '{}')

    await assert.rejects(
      () => engine.startBackup({ sources: [dataDir] }),
      /自身的数据目录/
    )

    // 以 dshHome 为源：dataDir 与设置文件都应被排除，只保留无关文件。
    await fsp.writeFile(path.join(dshHome, 'keep.txt'), 'keep me')
    await engine.updateSettings({ remote: { url: 'https://dav.example.com' } })
    const job = await engine.startBackup({ sources: [dshHome], name: '自反馈测试' })
    const finished = await waitForDone(engine, job.id)
    assert.equal(finished.state, 'done', `任务失败：${finished.error}`)
    assert.ok(finished.files > 0)
    // 归档内不应包含 dataDir 或设置文件（用 listArchive 从上传的临时文件前读取不可行，
    // 这里通过 warnings 为空 + 文件数仅 1 来验证：keep.txt 是唯一被归档文件）。
    assert.equal(finished.files, 1, `files=${finished.files}，应只归档 keep.txt`)
  } finally {
    await engine.dispose()
  }
})

/** 轮询等待任务结束（最多 10 秒）。 */
async function waitForDone(engine, jobId) {
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    const found = engine.jobs().find((j) => j.id === jobId)
    if (found && found.state !== 'running') return found
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('等待任务结束超时')
}
