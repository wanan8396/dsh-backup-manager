/**
 * host.test.mjs — @local/backup-manager Host 层单元测试。
 *
 * 覆盖：settings 保存任务的创建与更新保留、禁用、无来源报错、
 * HTTP /settings 有既有 jobs 与脱敏设置、status 字段（watchers/configuredJobs，
 * 且不回显密码首尾）、operate 可直接导出测试。
 * 全部使用假 engine，不触碰真实凭据、设置文件与 WebDAV 网络。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

import { createHost, operate } from '../host.js'

/** 递归断言 value 是无损 JSON：无 undefined、函数、symbol、NaN/Infinity、循环引用。 */
function assertLosslessJson(value, path = '$', seen = new Set()) {
  if (value === undefined) throw new Error(`${path} 是 undefined（不是无损 JSON）`)
  if (typeof value === 'function' || typeof value === 'symbol') {
    throw new Error(`${path} 是 ${typeof value}（不是无损 JSON）`)
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`${path} 是 ${value}（不是无损 JSON）`)
  }
  if (value === null || typeof value !== 'object') return
  if (seen.has(value)) throw new Error(`${path} 存在循环引用`)
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      value.forEach((item, i) => assertLosslessJson(item, `${path}[${i}]`, seen))
    } else {
      for (const [key, item] of Object.entries(value)) {
        assertLosslessJson(item, `${path}.${key}`, seen)
      }
    }
  } finally {
    seen.delete(value)
  }
  // 与 JSON.stringify/parse 往返结果一致。
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value, `${path} 经 JSON 往返后不一致`)
}

/** 假 engine：内存设置 + 与真实 engine 同形状的 API。 */
function makeFakeEngine(initial = {}) {
  const state = {
    remote: initial.remote || { url: '', username: '', basePath: 'dsh-backups', trustAllCerts: true },
    jobs: initial.jobs ? initial.jobs.map((j) => ({ ...j })) : [],
    defaults: initial.defaults || { keep: 5, remoteDir: '', excludes: [] },
    password: { configured: false, masked: '' },
    active: null,
    history: [],
    watchers: initial.watchers || []
  }
  const calls = { updateSettings: [], savePassword: [] }
  const engine = {
    calls,
    _state: state,
    async state() {
      return {
        settings: await engine.safeSettings(),
        jobs: state.history,
        active: state.active,
        watchers: state.watchers,
        remote: {}
      }
    },
    async settings() {
      return {
        remote: { ...state.remote },
        jobs: state.jobs.map((j) => ({ ...j, watch: j.watch ? { ...j.watch } : undefined })),
        defaults: { ...state.defaults }
      }
    },
    async safeSettings() {
      return {
        remote: { ...state.remote },
        jobs: state.jobs.map((j) => ({ ...j, watch: j.watch ? { ...j.watch } : undefined })),
        defaults: { ...state.defaults },
        password: { ...state.password }
      }
    },
    async updateSettings(patch) {
      calls.updateSettings.push(JSON.parse(JSON.stringify(patch)))
      if (patch.remote) state.remote = { ...state.remote, ...patch.remote }
      if (patch.defaults) state.defaults = { ...state.defaults, ...patch.defaults }
      if (patch.jobs) state.jobs = patch.jobs.map((j) => ({ ...j }))
      return engine.safeSettings()
    },
    async savePassword(value) {
      calls.savePassword.push(value)
      state.password = { configured: value !== '', masked: value === '' ? '' : 'se…23' }
      return state.password
    },
    jobs() {
      return state.history
    },
    async listRemote() {
      return { path: '/', entries: [] }
    }
  }
  return engine
}

/** 用 node:http 实际发一次请求，走 createHost 的路由。 */
async function request(host, method, path, body) {
  const server = http.createServer(host.handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: payload ? { 'content-type': 'application/json' } : {},
      body: payload
    })
    return { status: res.status, json: await res.json() }
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('settings 新建保存任务：默认 enabled/schedule/manual，watch 默认关闭且 60 秒', async () => {
  const engine = makeFakeEngine()
  const result = await operate(engine, {
    action: 'settings',
    name: '源码',
    sources: ['C:\\projects\\demo'],
    remoteDir: 'demo',
    keep: 5
  })
  assert.equal(result.ok, true)
  const jobs = (await engine.settings()).jobs
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].name, '源码')
  assert.deepEqual(jobs[0].sources, ['C:\\projects\\demo'])
  assert.equal(jobs[0].enabled, true)
  assert.deepEqual(jobs[0].schedule, { kind: 'manual' })
  assert.deepEqual(jobs[0].watch, { enabled: false, debounceSeconds: 60 })
  assert.ok(jobs[0].id.startsWith('j_'))
  assert.equal(result.job.jobId, jobs[0].id)
})

test('settings 新建时设置 watchEnabled/debounceSeconds/enabled=false', async () => {
  const engine = makeFakeEngine()
  await operate(engine, {
    action: 'settings',
    name: '数据',
    sources: ['D:\\data'],
    watchEnabled: true,
    debounceSeconds: 120,
    enabled: false
  })
  const job = (await engine.settings()).jobs[0]
  assert.equal(job.enabled, false)
  assert.deepEqual(job.watch, { enabled: true, debounceSeconds: 120 })
})

test('settings 更新任务：未传字段保留，其他 jobs 不变，watch 可部分更新', async () => {
  const engine = makeFakeEngine({
    jobs: [
      {
        id: 'j_aaa11111', name: '源码', enabled: true,
        sources: ['C:\\src'], excludes: ['node_modules'], remoteDir: 'src', keep: 5,
        schedule: { kind: 'manual' }, watch: { enabled: true, debounceSeconds: 30 }
      },
      { id: 'j_bbb22222', name: '数据', enabled: false, sources: ['D:\\data'], watch: { enabled: false, debounceSeconds: 60 } }
    ]
  })
  const result = await operate(engine, {
    action: 'settings',
    jobId: 'j_aaa11111',
    debounceSeconds: 90
  })
  assert.equal(result.ok, true)
  const jobs = (await engine.settings()).jobs
  assert.equal(jobs.length, 2)
  assert.deepEqual(jobs[0].watch, { enabled: true, debounceSeconds: 90 })
  assert.equal(jobs[0].name, '源码')
  assert.equal(jobs[0].remoteDir, 'src')
  assert.deepEqual(jobs[0].excludes, ['node_modules'])
  assert.deepEqual(jobs[0].schedule, { kind: 'manual' })
  assert.deepEqual(jobs[1], {
    id: 'j_bbb22222', name: '数据', enabled: false, sources: ['D:\\data'], watch: { enabled: false, debounceSeconds: 60 }
  })
})

test('settings 更新任务可禁用与改源，其他字段保留', async () => {
  const engine = makeFakeEngine({
    jobs: [{
      id: 'j_ccc33333', name: '源码', enabled: true,
      sources: ['C:\\old'], excludes: ['dist'], remoteDir: 'src', keep: 3,
      schedule: { kind: 'manual' }, watch: { enabled: true, debounceSeconds: 10 }
    }]
  })
  await operate(engine, {
    action: 'settings',
    jobId: 'j_ccc33333',
    enabled: false,
    sources: ['C:\\new']
  })
  const job = (await engine.settings()).jobs[0]
  assert.equal(job.enabled, false)
  assert.deepEqual(job.sources, ['C:\\new'])
  assert.equal(job.remoteDir, 'src')
  assert.equal(job.keep, 3)
  assert.deepEqual(job.watch, { enabled: true, debounceSeconds: 10 })
})

test('settings 仅 watch 类字段无 jobId/sources 报清晰错误，不悄悄忽略', async () => {
  const engine = makeFakeEngine()
  await assert.rejects(
    () => operate(engine, { action: 'settings', watchEnabled: true, debounceSeconds: 60 }),
    /sources|jobId/
  )
  assert.equal(engine.calls.updateSettings.length, 0)
})

test('settings debounceSeconds 越界报清晰错误', async () => {
  const engine = makeFakeEngine()
  await assert.rejects(
    () => operate(engine, { action: 'settings', jobId: 'j_x', debounceSeconds: 0 }),
    /1 到 3600/
  )
  await assert.rejects(
    () => operate(engine, { action: 'settings', jobId: 'j_x', debounceSeconds: 3601 }),
    /1 到 3600/
  )
})

test('settings 无 job 字段时只更新连接与密码，返回脱敏设置', async () => {
  const engine = makeFakeEngine()
  const result = await operate(engine, { action: 'settings', url: 'https://dav.example.com', username: 'u' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.settings.password, { configured: false })
  assert.ok(!('masked' in result.settings.password))
  assert.equal(engine.calls.updateSettings.length, 1)
  assert.deepEqual(engine.calls.updateSettings[0], { remote: { url: 'https://dav.example.com', username: 'u' } })
})

test('status 返回 watchers/configuredJobs，保留 recent/active，且不回显密码首尾', async () => {
  const engine = makeFakeEngine({ watchers: [{ jobId: 'j_1', enabled: true, watching: true, pending: 0 }] })
  engine._state.history = [{
    id: 'j_hist', name: '历史', state: 'done', phase: 'done', percent: 100, files: 3, bytesOut: 42, startedAt: new Date().toISOString()
  }]
  engine._state.active = { jobId: 'j_hist', kind: 'backup', phase: 'done', percent: 100 }
  engine._state.password = { configured: true, masked: 'se…23' }

  const result = await operate(engine, { action: 'status' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.connection, { configured: true })
  assert.ok(!('masked' in result.connection))
  assert.deepEqual(result.watchers, [{ jobId: 'j_1', enabled: true, watching: true, pending: 0 }])
  assert.equal(result.configuredJobs.length, 0)
  assert.equal(result.recent.length, 1)
  assert.equal(result.jobs.length, 1)
  assert.deepEqual(result.active, { jobId: 'j_hist', kind: 'backup', phase: 'done', percent: 100 })
  assert.ok(!JSON.stringify(result).includes('se…23'))
})

test('status configuredJobs 来自 settings.jobs 并带 watch/enabled', async () => {
  const engine = makeFakeEngine({
    jobs: [{
      id: 'j_cfg', name: '配置任务', enabled: true, sources: ['C:\\src'],
      watch: { enabled: true, debounceSeconds: 45 }, state: 'done'
    }]
  })
  const result = await operate(engine, { action: 'status' })
  assert.equal(result.configuredJobs.length, 1)
  assert.deepEqual(result.configuredJobs[0], {
    id: 'j_cfg',
    jobId: 'j_cfg',
    name: '配置任务',
    enabled: true,
    sources: ['C:\\src'],
    excludes: [],
    remoteDir: null,
    keep: null,
    schedule: null,
    watch: { enabled: true, debounceSeconds: 45 }
  })
})

test('settings 新建任务继承 engine defaults（excludes/remoteDir/keep）', async () => {
  const engine = makeFakeEngine({
    defaults: { keep: 7, remoteDir: 'auto', excludes: ['node_modules', 'build', 'index.sqlite3'] }
  })
  const result = await operate(engine, {
    action: 'settings',
    sources: ['C:\\src'],
    name: '默认任务'
  })
  assert.equal(result.ok, true)
  const job = (await engine.settings()).jobs[0]
  assert.deepEqual(job.excludes, ['node_modules', 'build', 'index.sqlite3'])
  assert.equal(job.remoteDir, 'auto')
  assert.equal(job.keep, 7)
})

test('settings sources 必须非空字符串数组', async () => {
  const engine = makeFakeEngine()
  await assert.rejects(
    () => operate(engine, { action: 'settings', sources: [] }),
    /非空字符串数组/
  )
  await assert.rejects(
    () => operate(engine, { action: 'settings', sources: ['  '] }),
    /非空字符串数组/
  )
  await assert.rejects(
    () => operate(engine, { action: 'settings', sources: [123] }),
    /非空字符串数组/
  )
  assert.equal(engine.calls.updateSettings.length, 0)
})

test('HTTP POST /settings 支持已有 jobs 与扁平字段保存任务', async () => {
  const engine = makeFakeEngine({
    jobs: [{ id: 'j_exist', name: '已有', enabled: true, sources: ['C:\\src'], watch: { enabled: false, debounceSeconds: 60 } }]
  })
  const host = createHost(engine)
  const res = await request(host, 'POST', '/plugins/backup-manager/settings', {
    jobId: 'j_exist',
    watchEnabled: true,
    debounceSeconds: 75
  })
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  const job = (await engine.settings()).jobs[0]
  assert.deepEqual(job.watch, { enabled: true, debounceSeconds: 75 })
  assert.equal(job.name, '已有')
})

test('HTTP POST /settings 可处理已有 jobs 且返回脱敏设置', async () => {
  const engine = makeFakeEngine({
    jobs: [{ id: 'j_exist', name: '已有', enabled: true, sources: ['C:\\src'] }]
  })
  engine._state.password = { configured: true, masked: 'se…23' }
  const host = createHost(engine)
  const res = await request(host, 'POST', '/plugins/backup-manager/settings', {
    remote: { username: 'u' }
  })
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.deepEqual(res.json.settings.password, { configured: true })
  assert.ok(!('masked' in res.json.settings.password))
  assert.equal((await engine.settings()).jobs.length, 1)
  // HTTP /settings 不回显任何脱敏串（首尾）。
  assert.ok(!JSON.stringify(res.json).includes('se…23'))
  assert.ok(!JSON.stringify(res.json).includes('secret-password-123'))
})

test('status/settings 输出全部为无损 JSON（稀疏字段无 undefined）', async () => {
  const engine = makeFakeEngine({
    jobs: [
      // 稀疏配置任务：缺 watch/keep/remoteDir/schedule 等字段。
      { id: 'j_sparse', name: '稀疏' },
      // 正常配置任务。
      { id: 'j_full', name: '完整', enabled: true, sources: ['C:\\src'], watch: { enabled: true, debounceSeconds: 30 } }
    ]
  })
  // 稀疏运行历史：缺 enabled/watch/percent 等字段。
  engine._state.history = [{
    id: 'j_run1', state: 'running', phase: 'archive', startedAt: new Date().toISOString()
  }]
  engine._state.active = { jobId: 'j_run1', kind: 'backup' }

  const status = await operate(engine, { action: 'status' })
  assertLosslessJson(status, 'status')

  const created = await operate(engine, {
    action: 'settings', sources: ['C:\\src'], name: '新任务'
  })
  assertLosslessJson(created, 'settings:create')

  const updated = await operate(engine, {
    action: 'settings', jobId: 'j_sparse', watchEnabled: true, debounceSeconds: 45
  })
  assertLosslessJson(updated, 'settings:update')

  const connectionOnly = await operate(engine, { action: 'settings', url: 'https://dav.example.com' })
  assertLosslessJson(connectionOnly, 'settings:connection')
})
