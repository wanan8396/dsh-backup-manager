import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const DEFAULT_TIMEOUT_MS = 60000
const DEFAULT_USER_AGENT = 'backup-manager/1.0'

/** WebDAV 错误：status 为 HTTP 状态码（网络层为 0），code 为机器可读代号。 */
export class WebDavError extends Error {
  constructor(message, status = 0, code = '') {
    super(message)
    this.name = 'WebDavError'
    this.status = status
    this.code = code
  }
}

/** 把 HTTP 状态码映射为中文错误文案。 */
export function statusMessage(status) {
  switch (status) {
    case 401:
    case 403:
      return '认证失败或没有权限'
    case 404:
      return '资源不存在'
    case 405:
      return '方法不允许'
    case 409:
      return '目标父目录不存在'
    case 412:
      return '前置条件不满足'
    case 423:
      return '资源被锁定'
    case 507:
      return '远端空间不足'
    default:
      if (status >= 500) return `远端服务器错误（HTTP ${status}）`
      if (status > 0) return `WebDAV 请求失败（HTTP ${status}）`
      return 'WebDAV 请求失败'
  }
}

function timeoutError() {
  return new WebDavError('连接超时', 0, 'ETIMEDOUT')
}

function decodeXml(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** 把逻辑路径规范化为以 '/' 开头、无尾斜杠（根路径除外）的形式。 */
function normalizeRemotePath(p) {
  let s = String(p ?? '/')
  if (!s.startsWith('/')) s = '/' + s
  s = s.replace(/\/{2,}/g, '/')
  if (s.length > 1) s = s.replace(/\/+$/, '')
  return s || '/'
}

/**
 * 路径编码：每段单独 encodeURIComponent，中文与空格正确编码。
 * 保留首尾斜杠，折叠中间多余斜杠。
 */
export function encodePath(p) {
  const s = String(p ?? '')
  const leading = s.startsWith('/')
  const trailing = s.length > 1 && s.endsWith('/')
  const segs = s.split('/').filter((x) => x !== '')
  let out = segs.map((seg) => encodeURIComponent(seg)).join('/')
  if (leading) out = '/' + out
  if (trailing) out += '/'
  return out
}

/** 拼接若干路径片段为一个规范化的逻辑路径（未编码，保留首段的前导 '/'）。 */
export function joinPath(...parts) {
  const segs = []
  let leading = false
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part == null) continue
    const s = String(part)
    if (i === 0 && s.startsWith('/')) leading = true
    for (const piece of s.split('/')) {
      if (piece !== '') segs.push(piece)
    }
  }
  const out = segs.join('/')
  return leading ? '/' + out : out
}

/**
 * 把服务端返回的（percent-encoded 且带 baseUrl pathname 前缀的）href
 * 解析为相对 baseUrl 的逻辑路径（'/' 开头、已解码、无尾斜杠）。
 */
export function resolveHref(href, basePathname = '') {
  let raw = String(href ?? '')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      raw = new URL(raw).pathname
    } catch {
      // 保留原值继续处理
    }
  }
  let decoded
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    decoded = raw
  }
  const cut = decoded.search(/[?#]/)
  if (cut !== -1) decoded = decoded.slice(0, cut)
  let base = String(basePathname ?? '')
  if (base && !base.startsWith('/')) base = '/' + base
  if (base.length > 1) base = base.replace(/\/+$/, '')
  if (base === '/') base = ''
  let rel = decoded
  if (base && (rel === base || rel.startsWith(base + '/'))) {
    rel = rel.slice(base.length)
  }
  if (!rel.startsWith('/')) rel = '/' + rel
  if (rel.length > 1) rel = rel.replace(/\/+$/, '')
  return rel || '/'
}

const RESPONSE_RE = /<(?:[\w.-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?response\s*>/gi

function innerText(block, localName) {
  const re = new RegExp(
    '<(?:[\\w.-]+:)?' + localName + '\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?' + localName + '\\s*>',
    'i'
  )
  const m = block.match(re)
  return m ? m[1].trim() : null
}

/** 正则解析 multistatus XML，逐 <response> 提取条目，兼容 D:/d:/无前缀命名空间。 */
export function parseMultistatus(xml, basePathname = '') {
  const text = String(xml ?? '')
  const out = []
  RESPONSE_RE.lastIndex = 0
  let m
  while ((m = RESPONSE_RE.exec(text)) !== null) {
    const block = m[1]
    const href = innerText(block, 'href')
    if (!href) continue
    const p = resolveHref(decodeXml(href), basePathname)
    const isDir = /<(?:[\w.-]+:)?collection\b[^>]*\/?\s*>/i.test(block)
    const len = innerText(block, 'getcontentlength')
    const size = len != null && len !== '' && Number.isFinite(Number(len)) ? Number(len) : 0
    const modified = innerText(block, 'getlastmodified')
    const etag = innerText(block, 'getetag')
    const parts = p.split('/').filter(Boolean)
    const name = parts.length ? parts[parts.length - 1] : '/'
    out.push({
      name,
      path: p,
      isDir,
      size,
      modified: modified || null,
      etag: etag || null
    })
  }
  return out
}

/** stat 的纯逻辑：404 → null，其余状态码交给中文错误映射。 */
export function statFromMultistatus(status, xml, basePathname, remotePath) {
  if (status === 404) return null
  if (status !== 200 && status !== 207) {
    throw new WebDavError(statusMessage(status), status, 'HTTP')
  }
  const entries = parseMultistatus(xml, basePathname)
  if (!entries.length) return null
  const rel = normalizeRemotePath(remotePath)
  return entries.find((entry) => entry.path === rel) || entries[0]
}

async function drain(res) {
  if (!res) return
  try {
    for await (const chunk of res) {
      void chunk
    }
  } catch {
    // 忽略响应体读取错误
  }
}

async function readText(res) {
  const chunks = []
  for await (const chunk of res) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

export class WebDavClient {
  /**
   * @param {{baseUrl:string, username?:string, password?:string, trustAllCerts?:boolean,
   *          userAgent?:string, timeoutMs?:number}} opts
   */
  constructor(opts = {}) {
    const baseUrl = String(opts.baseUrl ?? '').trim()
    if (!baseUrl) throw new WebDavError('baseUrl 不能为空', 0, 'EINVAL')
    let parsed
    try {
      parsed = new URL(baseUrl)
    } catch {
      throw new WebDavError(`baseUrl 无效: ${baseUrl}`, 0, 'EINVAL')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new WebDavError('baseUrl 必须使用 http 或 https 协议', 0, 'EINVAL')
    }
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.origin = parsed.origin
    let basePathname = parsed.pathname
    if (basePathname.length > 1) basePathname = basePathname.replace(/\/+$/, '')
    this.basePathname = basePathname === '/' ? '' : basePathname
    this.username = opts.username || ''
    this.password = opts.password || ''
    this.trustAllCerts = Boolean(opts.trustAllCerts)
    this.userAgent = opts.userAgent || DEFAULT_USER_AGENT
    this.timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? Number(opts.timeoutMs)
      : DEFAULT_TIMEOUT_MS
    const AgentCtor = parsed.protocol === 'https:' ? https.Agent : http.Agent
    this.agent = new AgentCtor({ keepAlive: true, maxSockets: 4 })
    this._disposed = false
    this._headers = {}
    if (this.username) {
      const token = Buffer.from(`${this.username}:${this.password}`, 'utf8').toString('base64')
      this._headers.Authorization = `Basic ${token}`
    }
  }

  /** 由逻辑相对路径构造绝对 URL，baseUrl 与相对路径之间恰好一个 '/'。 */
  _url(relativePath, { trailingSlash = false } = {}) {
    let rel = normalizeRemotePath(relativePath)
    if (trailingSlash && rel !== '/') rel += '/'
    const encoded = encodePath(rel)
    let p = this.basePathname + encoded
    if (!p.startsWith('/')) p = '/' + p
    return this.origin + p
  }

  _request(method, url, { headers = {}, body = null, signal, onProgress, total = 0, phase = '' } = {}) {
    return new Promise((resolve, reject) => {
      let parsed
      try {
        parsed = new URL(url)
      } catch (err) {
        reject(new WebDavError(`请求 URL 无效: ${err.message}`, 0, 'EINVAL'))
        return
      }
      const mod = parsed.protocol === 'https:' ? https : http
      const reqOpts = {
        method,
        headers: { ...this._headers, 'User-Agent': this.userAgent, ...headers },
        agent: this.agent,
        timeout: this.timeoutMs
      }
      if (this.trustAllCerts) reqOpts.rejectUnauthorized = false

      const cleanup = () => {
        if (signal) signal.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        req.destroy(new WebDavError('操作已取消', 0, 'ABORT_ERR'))
      }

      const req = mod.request(parsed, reqOpts, (res) => {
        cleanup()
        resolve({ status: res.statusCode || 0, headers: res.headers, res })
      })

      if (signal) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort)
      }
      req.on('timeout', () => {
        req.destroy(timeoutError())
      })
      req.on('error', (err) => {
        cleanup()
        if (err instanceof WebDavError) {
          reject(err)
        } else if (err.code === 'ETIMEDOUT' || err.code === 'ESOCKETTIMEDOUT') {
          reject(timeoutError())
        } else {
          reject(new WebDavError(`网络请求失败: ${err.message}`, 0, err.code || 'ENETWORK'))
        }
      })

      if (body && typeof body.pipe === 'function') {
        let sent = 0
        const report = () => {
          if (!onProgress) return
          try {
            const percent = total > 0 ? Math.min(100, Math.round((sent / total) * 100)) : 0
            onProgress({ phase, bytes: sent, total, loaded: sent, percent })
          } catch {
            // onProgress 抛错不影响上传
          }
        }
        body.on('data', (chunk) => {
          sent += chunk.length
          report()
        })
        body.on('error', (err) => {
          req.destroy(new WebDavError(`读取本地文件失败: ${err.message}`, 0, 'EREAD'))
        })
        body.pipe(req)
      } else if (body != null) {
        req.end(body)
      } else {
        req.end()
      }
    })
  }

  /** @returns {Promise<{name:string, path:string, isDir:boolean, size:number, modified:string|null, etag:string|null}[]>} */
  async list(p = '/') {
    const rel = normalizeRemotePath(p)
    const url = this._url(rel, { trailingSlash: true })
    const { status, res } = await this._request('PROPFIND', url, { headers: { Depth: '1' } })
    const xml = await readText(res)
    if (status === 404) return []
    if (status !== 200 && status !== 207) {
      throw new WebDavError(statusMessage(status), status, 'HTTP')
    }
    return parseMultistatus(xml, this.basePathname).filter((entry) => entry.path !== rel)
  }

  /** 不存在返回 null。 */
  async stat(p) {
    const rel = normalizeRemotePath(p)
    const url = this._url(rel)
    const { status, res } = await this._request('PROPFIND', url, { headers: { Depth: '0' } })
    const xml = await readText(res)
    return statFromMultistatus(status, xml, this.basePathname, rel)
  }

  /** 逐段 MKCOL；已存在（405）视为成功。 */
  async ensureDir(p) {
    const rel = normalizeRemotePath(p)
    const segs = rel.split('/').filter(Boolean)
    let cur = ''
    for (const seg of segs) {
      cur += '/' + seg
      const { status, res } = await this._request('MKCOL', this._url(cur))
      await drain(res)
      if (status === 200 || status === 201 || status === 405) continue
      throw new WebDavError(statusMessage(status), status, 'HTTP')
    }
    return true
  }

  /** 流式上传本地文件，带 content-length，返回 {bytes, etag?}。 */
  async upload(localFile, remotePath, { onProgress, signal } = {}) {
    const st = await fsp.stat(localFile)
    if (!st.isFile()) throw new WebDavError(`不是文件: ${localFile}`, 0, 'EINVAL')
    const bytes = st.size
    const stream = fs.createReadStream(localFile)
    const { status, res } = await this._request('PUT', this._url(remotePath), {
      headers: {
        'Content-Length': String(bytes),
        'Content-Type': 'application/octet-stream'
      },
      body: stream,
      signal,
      onProgress,
      total: bytes,
      phase: 'upload'
    })
    await drain(res)
    if (status === 200 || status === 201 || status === 204) {
      return { bytes, etag: res.headers.etag || undefined }
    }
    throw new WebDavError(statusMessage(status), status, 'HTTP')
  }

  /** 上传内存 Buffer（小文件），返回 {bytes}。 */
  async uploadBuffer(buffer, remotePath, { signal } = {}) {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
    const { status, res } = await this._request('PUT', this._url(remotePath), {
      headers: {
        'Content-Length': String(buf.length),
        'Content-Type': 'application/octet-stream'
      },
      body: buf,
      signal
    })
    await drain(res)
    if (status === 200 || status === 201 || status === 204) {
      return { bytes: buf.length, etag: res.headers.etag || undefined }
    }
    throw new WebDavError(statusMessage(status), status, 'HTTP')
  }

  /** 流式下载到本地文件（先写 .part 再 rename），返回 {bytes}。 */
  async download(remotePath, localFile, { onProgress, signal } = {}) {
    const tmp = localFile + '.part'
    await fsp.mkdir(path.dirname(localFile), { recursive: true })
    const { status, res } = await this._request('GET', this._url(remotePath), { signal })
    if (status !== 200 && status !== 201 && status !== 206) {
      await drain(res)
      throw new WebDavError(statusMessage(status), status, 'HTTP')
    }
    const total = Number(res.headers['content-length']) || 0
    let bytes = 0
    const counter = new Transform({
      transform(chunk, encoding, cb) {
        bytes += chunk.length
        if (onProgress) {
          try {
            const percent = total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : 0
            onProgress({ phase: 'download', bytes, total, loaded: bytes, percent })
          } catch {
            // onProgress 抛错不影响下载
          }
        }
        cb(null, chunk)
      }
    })
    const ws = fs.createWriteStream(tmp)
    try {
      await pipeline(res, counter, ws)
      await fsp.rename(tmp, localFile)
    } catch (err) {
      ws.destroy()
      try {
        await fsp.unlink(tmp)
      } catch {
        // 清理失败忽略
      }
      if (err instanceof WebDavError) throw err
      throw new WebDavError(`下载失败: ${err.message}`, 0, err.code || 'EDOWNLOAD')
    }
    return { bytes }
  }

  /** DELETE，404 视为成功。 */
  async remove(p) {
    const { status, res } = await this._request('DELETE', this._url(p))
    await drain(res)
    if (status === 404 || (status >= 200 && status < 300)) return true
    throw new WebDavError(statusMessage(status), status, 'HTTP')
  }

  /** MOVE + Overwrite: T。 */
  async move(from, to) {
    const { status, res } = await this._request('MOVE', this._url(from), {
      headers: { Destination: this._url(to), Overwrite: 'T' }
    })
    await drain(res)
    if (status === 200 || status === 201 || status === 204) return true
    throw new WebDavError(statusMessage(status), status, 'HTTP')
  }

  /** PROPFIND Depth:0，返回 {ok:true, latencyMs, status}。 */
  async test() {
    const start = Date.now()
    const { status, res } = await this._request('PROPFIND', this._url('/'), { headers: { Depth: '0' } })
    await drain(res)
    if (status >= 200 && status < 300) {
      return { ok: true, latencyMs: Date.now() - start, status }
    }
    throw new WebDavError(statusMessage(status), status, 'HTTP')
  }

  /** 关闭 keep-alive agent。 */
  async dispose() {
    if (this._disposed) return
    this._disposed = true
    this.agent.destroy()
  }
}
