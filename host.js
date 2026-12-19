/**
 * Host half of @local/backup-manager.
 *
 * Owns one JSON API on the DSH web server under /plugins/backup-manager/*
 * and the backup_manager agent tool shared by the sidebar UI and the model.
 * All application logic lives in engine.js; this file only routes requests,
 * validates transport-level limits, and maps errors to readable Chinese text.
 */

import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createEngine } from './engine.js'

export const name = '@local/backup-manager'
export const inject = ['webServer', 'credentials', 'tools']

const BASE = '/plugins/backup-manager'
const MAX_BODY_BYTES = 80 * 1024 * 1024
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024

class HttpError extends Error {
  constructor(status, message, code = 'E_REQUEST') {
    super(message)
    this.status = status
    this.code = code
  }
}

function report(message) {
  try {
    process.stderr.write(`${name}: ${message}\n`)
  } catch {
    // Registration still works when stderr is unavailable.
  }
}

function dshHome() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return configured === '' ? path.join(os.homedir(), '.dsh') : configured
}

function dataDir() {
  return path.join(dshHome(), 'backup-manager')
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new HttpError(413, '请求体超过 80 MB，请分批处理', 'E_TOO_LARGE')
    chunks.push(chunk)
  }
  let value
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '') || '{}')
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON', 'E_JSON')
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, '请求体应为 JSON 对象', 'E_JSON')
  }
  return value
}

function sameOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  if (req.headers.origin) {
    try {
      return new URL(req.headers.origin).host === req.headers.host
    } catch {
      return false
    }
  }
  return true
}

function methodNotAllowed(res, method, allowed) {
  res.setHeader('allow', allowed)
  sendJson(res, 405, { ok: false, error: `不支持 ${method}，允许：${allowed}`, code: 'E_METHOD' })
}

function readableError(error) {
  if (error instanceof Error) return error.message || '操作失败'
  return String(error || '操作失败')
}

/**
 * Serve a local download only from the plugin's own downloads/tmp folders.
 * The path comes from the URL, never from settings; traversal and symlinks
 * are rejected before any bytes are read.
 */
async function sendFile(res, rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    throw new HttpError(400, '缺少要下载的文件路径', 'E_INPUT')
  }
  const root = path.resolve(dataDir())
  const allowed = [path.join(root, 'downloads'), path.join(root, 'tmp')]
  const resolved = path.resolve(rawPath)
  const inside = allowed.some((dir) => resolved.startsWith(`${dir}${path.sep}`))
  if (!inside) {
    throw new HttpError(403, '只能下载本插件下载目录中的文件', 'E_SCOPE')
  }
  let info
  try {
    info = await stat(resolved)
  } catch {
    throw new HttpError(404, '文件不存在或已被清理', 'E_MISSING')
  }
  if (!info.isFile()) throw new HttpError(400, '该路径不是文件', 'E_INPUT')
  res.writeHead(200, {
    'content-type': 'application/octet-stream',
    'content-length': info.size,
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(resolved))}`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  await new Promise((resolve, reject) => {
    const stream = createReadStream(resolved)
    stream.on('error', reject)
    stream.on('end', resolve)
    stream.pipe(res)
  })
}

const GET_ROUTES = new Set(['/state', '/remote', '/file', '/jobs'])
const POST_ROUTES = new Set([
  '/settings', '/password', '/test', '/backup', '/restore',
  '/upload', '/download', '/delete', '/mkdir', '/cancel',
])

async function dispatch(engine, req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const route = url.pathname.slice(BASE.length).replace(/\/+$/, '') || '/'
  const method = (req.method || 'GET').toUpperCase()

  if (route === '/file') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, method, 'GET, HEAD')
    if (!sameOrigin(req)) throw new HttpError(403, '请求来源与当前页面不一致', 'E_ORIGIN')
    await sendFile(res, url.searchParams.get('path'))
    return
  }

  if (GET_ROUTES.has(route)) {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, method, 'GET, HEAD')
    if (!sameOrigin(req)) throw new HttpError(403, '请求来源与当前页面不一致', 'E_ORIGIN')
    if (route === '/state') sendJson(res, 200, { ok: true, ...await engine.state() })
    else if (route === '/remote') sendJson(res, 200, { ok: true, ...await engine.listRemote(url.searchParams.get('path') ?? '/') })
    else sendJson(res, 200, { ok: true, jobs: await engine.jobs() })
    return
  }

  if (!POST_ROUTES.has(route)) {
    throw new HttpError(404, '接口不存在', 'E_NOT_FOUND')
  }
  if (method !== 'POST') return methodNotAllowed(res, method, 'POST')
  if (!sameOrigin(req)) throw new HttpError(403, '请求来源与当前页面不一致', 'E_ORIGIN')

  const input = await readJson(req)
  let result
  if (route === '/settings') {
    const patch = {}
    for (const key of ['remote', 'jobs', 'defaults']) {
      if (input[key] !== undefined) patch[key] = input[key]
    }
    if (Object.keys(patch).length > 0) await engine.updateSettings(patch)
    // Flat job fields let the sidebar page use one endpoint for both connection
    // settings and saved-job edits; the tool calls saveSettings with the same args.
    result = hasAny(input, JOB_KEYS)
      ? await saveSettings(engine, input)
      : { ok: true, settings: withoutMask(await engine.safeSettings()) }
  } else if (route === '/password') {
    result = { ok: true, password: await engine.savePassword(typeof input.password === 'string' ? input.password : '') }
  } else if (route === '/test') {
    result = { ok: true, ...await engine.test() }
  } else if (route === '/backup') {
    const spec = {}
    for (const key of ['jobId', 'name', 'sources', 'excludes', 'remoteDir', 'keep']) {
      if (input[key] !== undefined) spec[key] = input[key]
    }
    result = { ok: true, job: await engine.startBackup(spec) }
  } else if (route === '/restore') {
    result = {
      ok: true,
      job: await engine.startRestore({
        remotePath: input.remotePath,
        targetDir: input.targetDir,
        overwrite: input.overwrite === true,
      }),
    }
  } else if (route === '/upload') {
    const data = typeof input.dataBase64 === 'string' ? input.dataBase64 : ''
    const buffer = Buffer.from(data, 'base64')
    if (buffer.length > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, '文件超过 64 MB，请分片或压缩后再上传', 'E_TOO_LARGE')
    }
    result = {
      ok: true,
      entry: await engine.uploadFile({ path: input.path, name: input.name, dataBase64: data }),
    }
  } else if (route === '/download') {
    result = { ok: true, ...await engine.downloadRemote({ remotePath: input.remotePath }) }
  } else if (route === '/delete') {
    const deleted = await engine.deleteRemote({ path: input.path, recursive: input.recursive === true })
    result = { ok: true, removed: deleted.removed }
  } else if (route === '/mkdir') {
    result = await engine.mkdir(input.path)
  } else if (route === '/cancel') {
    result = { ok: engine.cancel(input.jobId) === true }
  }
  sendJson(res, 200, result)
}

/**
 * Pure HTTP handler factory: no Cordis context is needed, so it is directly
 * unit-testable with node:http and a fake engine.
 */
export function createHost(engine) {
  const routes = [
    ...Array.from(GET_ROUTES, (route) => ({ method: 'GET', path: BASE + route })),
    ...Array.from(POST_ROUTES, (route) => ({ method: 'POST', path: BASE + route })),
  ]
  const handler = (req, res) => {
    dispatch(engine, req, res).catch((error) => {
      const status = error instanceof HttpError ? error.status : 500
      if (!(error instanceof HttpError)) report(`request failed: ${(error && error.stack) || error}`)
      if (res.headersSent || res.destroyed) {
        res.end()
        return
      }
      sendJson(res, status, {
        ok: false,
        error: readableError(error),
        code: error instanceof HttpError ? error.code : 'E_INTERNAL',
      })
    })
  }
  return { handler, routes }
}

const TOOL_ACTIONS = [
  'status', 'backup', 'restore', 'list_remote', 'upload', 'download',
  'delete_remote', 'mkdir', 'settings', 'test', 'cancel',
]

const ACTION_DESCRIPTION = [
  'status：连接状态与任务概览',
  'backup：把本地目录打包上传到 WebDAV',
  'restore：从远端备份恢复到本机目录',
  'list_remote：列出远端目录',
  'upload：上传 base64 文件到远端',
  'download：下载远端文件到本地',
  'delete_remote：删除远端文件或目录',
  'mkdir：创建远端目录',
  'settings：查看或修改 WebDAV 连接设置与密码；出现 jobId/sources/excludes/remoteDir/keep/enabled/watchEnabled/debounceSeconds 时新增或更新一个保存的备份任务（需 sources 或有效 jobId）',
  'test：测试 WebDAV 连接',
  'cancel：取消正在运行的任务',
].join('；')

const TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: { type: 'string', enum: TOOL_ACTIONS, description: ACTION_DESCRIPTION },
    jobId: { type: 'string', description: '任务 ID；backup / cancel 使用，settings 更新保存任务时指定目标' },
    name: { type: 'string', description: '任务或上传文件名称；backup / upload 使用，settings 保存任务时作为显示名称' },
    sources: { type: 'array', items: { type: 'string' }, description: '要备份的本地目录列表；backup 使用，settings 保存任务时作为任务来源' },
    excludes: { type: 'array', items: { type: 'string' }, description: '排除规则列表；backup / settings（保存任务）使用' },
    remoteDir: { type: 'string', description: '远端子目录；backup / settings（保存任务）使用' },
    keep: { type: 'integer', minimum: 1, maximum: 365, description: '保留最近份数，1–365；backup / settings（保存任务）使用' },
    remotePath: { type: 'string', description: '远端文件路径；restore / download / delete_remote 使用' },
    targetDir: { type: 'string', description: '恢复到的本地目录；restore 使用' },
    overwrite: { type: 'boolean', description: '目标目录非空时是否允许覆盖；restore 使用' },
    path: { type: 'string', description: '远端目录或文件路径；list_remote / upload / delete_remote / mkdir 使用' },
    dir: { type: 'boolean', description: 'delete_remote 是否为目录，默认 false' },
    url: { type: 'string', description: 'WebDAV 地址；settings 使用' },
    username: { type: 'string', description: 'WebDAV 用户名；settings 使用' },
    password: { type: 'string', description: 'WebDAV 密码；settings 使用，保存后永不回传明文' },
    basePath: { type: 'string', description: 'WebDAV 初始路径；settings 使用' },
    trustAllCerts: { type: 'boolean', description: '是否信任所有 HTTPS 证书；settings 使用' },
    dataBase64: { type: 'string', description: 'base64 文件内容，解码后不超过 64 MiB；upload 使用' },
    wait: { type: 'boolean', description: 'backup / restore 是否等待任务结束，默认 true' },
    enabled: { type: 'boolean', description: 'settings 保存任务时是否启用，默认 true' },
    watchEnabled: { type: 'boolean', description: 'settings 保存任务时是否按文件变更防抖自动备份，默认 false；仅在 DSH 运行时生效，不是操作系统计划任务' },
    debounceSeconds: { type: 'integer', minimum: 1, maximum: 3600, description: 'settings 保存任务时的文件变更防抖秒数，1–3600，默认 60' },
  },
}

function jobSummary(job) {
  if (job === null || job === undefined) return null
  return {
    id: job.id ?? null,
    jobId: job.jobId || job.id || null,
    name: job.name ?? null,
    state: job.state ?? null,
    phase: job.phase ?? null,
    percent: Number.isFinite(job.percent) ? job.percent : 0,
    files: Number.isFinite(job.files) ? job.files : 0,
    bytesOut: Number.isFinite(job.bytesOut) ? job.bytesOut : 0,
    remotePath: job.remotePath ?? null,
    error: job.error ?? null,
    elapsedMs: job.startedAt
      ? Math.max(0, (job.finishedAt ? new Date(job.finishedAt).getTime() : Date.now()) - new Date(job.startedAt).getTime()) || 0
      : 0,
  }
}

/** Full safe configuration of a saved job (no secrets, no runtime state). */
function configuredJobSummary(job) {
  if (job === null || job === undefined) return null
  const watch = job.watch && typeof job.watch === 'object'
    ? {
        enabled: typeof job.watch.enabled === 'boolean' ? job.watch.enabled : false,
        debounceSeconds: Number.isInteger(job.watch.debounceSeconds) ? job.watch.debounceSeconds : 60
      }
    : null
  const schedule = job.schedule && typeof job.schedule === 'object' ? { ...job.schedule } : null
  return {
    id: job.id ?? null,
    jobId: job.jobId || job.id || null,
    name: job.name ?? null,
    enabled: typeof job.enabled === 'boolean' ? job.enabled : null,
    sources: Array.isArray(job.sources) ? job.sources.slice() : [],
    excludes: Array.isArray(job.excludes) ? job.excludes.slice() : [],
    remoteDir: job.remoteDir ?? null,
    keep: Number.isInteger(job.keep) ? job.keep : null,
    schedule,
    watch
  }
}

async function waitForJob(engine, job, timeoutMs) {
  const id = job && job.id
  const deadline = Date.now() + timeoutMs * 0.9
  while (Date.now() < deadline) {
    const found = engine.jobs().find((item) => item.id === id)
    if (found && found.state !== 'running') return jobSummary(found)
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  return { ...jobSummary(job), state: 'running', timedOut: true }
}

export async function operate(engine, args) {
  const action = args.action
  if (action === 'status') {
    const state = await engine.state()
    return {
      ok: true,
      connection: state.settings && state.settings.password
        ? { configured: state.settings.password.configured === true }
        : null,
      active: state.active || null,
      watchers: Array.isArray(state.watchers) ? state.watchers : [],
      configuredJobs: Array.isArray(state.settings && state.settings.jobs)
        ? state.settings.jobs.map(configuredJobSummary)
        : [],
      recent: Array.isArray(state.jobs) ? state.jobs.slice(0, 10).map(jobSummary) : [],
      jobs: Array.isArray(state.jobs) ? state.jobs.slice(0, 10).map(jobSummary) : [],
    }
  }
  if (action === 'backup') {
    const spec = {}
    for (const key of ['jobId', 'name', 'sources', 'excludes', 'remoteDir', 'keep']) {
      if (args[key] !== undefined) spec[key] = args[key]
    }
    const job = await engine.startBackup(spec)
    if (args.wait === false) return { ok: true, job: jobSummary(job) }
    return { ok: true, job: await waitForJob(engine, job, TOOL_TIMEOUT_MS) }
  }
  if (action === 'restore') {
    const job = await engine.startRestore({ remotePath: args.remotePath, targetDir: args.targetDir, overwrite: args.overwrite === true })
    if (args.wait === false) return { ok: true, job: jobSummary(job) }
    return { ok: true, job: await waitForJob(engine, job, TOOL_TIMEOUT_MS) }
  }
  if (action === 'list_remote') return { ok: true, ...await engine.listRemote(args.path ?? '/') }
  if (action === 'upload') {
    return { ok: true, entry: await engine.uploadFile({ path: args.path, name: args.name, dataBase64: args.dataBase64 || '' }) }
  }
  if (action === 'download') return { ok: true, ...await engine.downloadRemote({ remotePath: args.remotePath }) }
  if (action === 'delete_remote') {
    return { ok: true, ...await engine.deleteRemote({ path: args.path, recursive: args.dir === true }) }
  }
  if (action === 'mkdir') return await engine.mkdir(args.path)
  if (action === 'test') return { ok: true, ...await engine.test() }
  if (action === 'cancel') return { ok: engine.cancel(args.jobId) === true }
  if (action === 'settings') {
    return { ok: true, ...await saveSettings(engine, args) }
  }
  throw new HttpError(400, `未知操作：${action}`, 'E_ACTION')
}

const CONNECTION_KEYS = ['url', 'username', 'basePath', 'trustAllCerts']
const JOB_KEYS = ['jobId', 'name', 'sources', 'excludes', 'remoteDir', 'keep', 'enabled', 'watchEnabled', 'debounceSeconds']

function hasOwn(object, key) {
  return object !== null && typeof object === 'object' && Object.prototype.hasOwnProperty.call(object, key)
}

function hasAny(object, keys) {
  return keys.some((key) => hasOwn(object, key))
}

function normalizeJobPatch(args) {
  if (hasOwn(args, 'sources')) {
    if (!Array.isArray(args.sources)
      || args.sources.length === 0
      || args.sources.some((item) => typeof item !== 'string' || item.trim() === '')) {
      throw new HttpError(400, 'sources 必须是非空字符串数组，每项为要备份的本地目录', 'E_INPUT')
    }
  }
  if (hasOwn(args, 'debounceSeconds')) {
    const seconds = Number(args.debounceSeconds)
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) {
      throw new HttpError(400, 'debounceSeconds 必须是 1 到 3600 之间的整数', 'E_INPUT')
    }
  }
  if (args.watchEnabled !== undefined && typeof args.watchEnabled !== 'boolean') {
    throw new HttpError(400, 'watchEnabled 必须是布尔值', 'E_INPUT')
  }
  if (args.enabled !== undefined && typeof args.enabled !== 'boolean') {
    throw new HttpError(400, 'enabled 必须是布尔值', 'E_INPUT')
  }

  const wanted = {}
  for (const key of ['jobId', 'name', 'sources', 'excludes', 'remoteDir', 'keep', 'enabled']) {
    if (hasOwn(args, key)) wanted[key] = args[key]
  }
  if (hasOwn(args, 'watchEnabled') || hasOwn(args, 'debounceSeconds')) {
    wanted.watch = {}
    if (hasOwn(args, 'watchEnabled')) wanted.watch.enabled = args.watchEnabled
    if (hasOwn(args, 'debounceSeconds')) wanted.watch.debounceSeconds = Number(args.debounceSeconds)
  }
  return wanted
}

/** Host-side save of one configured job; other jobs and connection fields are untouched. */
async function saveConfiguredJob(engine, args) {
  const patch = normalizeJobPatch(args)
  const settings = await engine.settings()
  const allJobs = Array.isArray(settings.jobs) ? settings.jobs : []
  const defaults = settings.defaults && typeof settings.defaults === 'object' ? settings.defaults : {}
  const hasSources = Array.isArray(patch.sources) && patch.sources.length > 0
  const jobId = typeof patch.jobId === 'string' ? patch.jobId : ''

  if (jobId !== '') {
    const index = allJobs.findIndex((job) => job && (job.id === jobId || job.jobId === jobId))
    if (index === -1) {
      throw new HttpError(400, '未找到该 jobId 对应的保存任务，请改用 sources 新建任务', 'E_NOT_FOUND')
    }
    if (hasSources) patch.id = allJobs[index].id || jobId
    const updated = { ...allJobs[index], ...patch }
    if (updated.watch && allJobs[index].watch) {
      updated.watch = { ...allJobs[index].watch, ...updated.watch }
    }
    const jobs = allJobs.slice()
    jobs[index] = updated
    await engine.updateSettings({ jobs })
    return configuredJobSummary(updated)
  }

  if (!hasSources) {
    throw new HttpError(400, '新增保存任务必须提供 sources（或提供已有的 jobId 更新任务）', 'E_INPUT')
  }

  const watch = { enabled: false, debounceSeconds: 60, ...(patch.watch || {}) }
  const created = {
    id: 'j_' + Date.now().toString(16) + Math.random().toString(16).slice(2, 6),
    name: '未命名备份',
    enabled: true,
    sources: [],
    excludes: Array.isArray(defaults.excludes) ? defaults.excludes.slice() : [],
    remoteDir: typeof defaults.remoteDir === 'string' ? defaults.remoteDir : '',
    keep: Number.isInteger(defaults.keep) ? defaults.keep : 5,
    schedule: { kind: 'manual' },
    ...patch,
    watch
  }
  await engine.updateSettings({ jobs: [...allJobs, created] })
  return configuredJobSummary(created)
}

/** Shared settings handler for the agent tool and the HTTP /settings route. */
function withoutMask(settings) {
  if (!settings || typeof settings !== 'object' || !settings.password) return settings
  const password = { configured: settings.password.configured === true }
  const jobs = Array.isArray(settings.jobs) ? settings.jobs.map(configuredJobSummary) : settings.jobs
  return { ...settings, jobs, password }
}

async function saveSettings(engine, args) {
  const remotePatch = {}
  for (const key of CONNECTION_KEYS) {
    if (hasOwn(args, key)) remotePatch[key] = args[key]
  }
  if (Object.keys(remotePatch).length > 0) await engine.updateSettings({ remote: remotePatch })
  if (args.password !== undefined && args.password !== null) {
    await engine.savePassword(String(args.password))
  }
  if (hasAny(args, JOB_KEYS)) {
    const job = await saveConfiguredJob(engine, args)
    return { ok: true, settings: withoutMask(await engine.safeSettings()), job }
  }
  return { settings: withoutMask(await engine.safeSettings()) }
}

const TOOL_TIMEOUT_MS = 900000

/** Register the HTTP API and the agent tool on the Cordis context. */
export function apply(ctx) {
  const engine = createEngine(ctx)
  ctx.effect(() => () => void engine.dispose(), `${name}: engine`)

  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: BASE, handler: createHost(engine).handler }), `${name}: routes`)
  ctx.effect(() => ctx.tools.register({
    name: 'backup_manager',
    description: '把本地目录打包成 tar.gz 上传 WebDAV，浏览/下载/删除远端文件，恢复备份到本机。',
    parameters: TOOL_PARAMETERS,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    timeoutMs: TOOL_TIMEOUT_MS,
    execute: (args) => operate(engine, args || {}),
  }), `${name}: agent tool`)
  report(`routes ready at ${BASE}`)
}
