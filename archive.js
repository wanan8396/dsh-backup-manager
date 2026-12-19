import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import { pipeline, finished } from 'node:stream/promises'

const BLOCK = 512
const RECORD = 10240
const MAX_DEPTH = 64
const MAX_META = 16 * 1024 * 1024
const PAX_SIZE_THRESHOLD = 0xffffffff
const MAX_SAFE = Number.MAX_SAFE_INTEGER - 1
const PROGRESS_FILES = 200
const PROGRESS_BYTES = 8 * 1024 * 1024

/** 构造 AbortError */
function abortError() {
  const err = new Error('操作已中止')
  err.name = 'AbortError'
  return err
}

/** 检查中止信号 */
function checkAbort(signal) {
  if (signal?.aborted) throw abortError()
}

/** 正则元字符转义 */
function escapeRegExp(ch) {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? '\\' + ch : ch
}

/** glob 主体转正则源码（不含首尾锚点） */
function globSource(glob) {
  let out = ''
  let i = 0
  while (i < glob.length) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i += 2
        if (glob[i] === '/') {
          out += '(?:[^/]+/)*'
          i += 1
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
        i += 1
      }
    } else if (c === '?') {
      out += '[^/]'
      i += 1
    } else {
      out += escapeRegExp(c)
      i += 1
    }
  }
  return out
}

/**
 * 把字符串规则编译成排除匹配器（大小写不敏感，posix 相对路径）。
 * 返回的匹配器签名为 (relPath, isDir?) => boolean，true 表示应排除。
 * @param {string[]} patterns
 * @returns {(relPath: string, isDir?: boolean) => boolean}
 */
export function compileExcludes(patterns) {
  const rules = []
  if (!Array.isArray(patterns)) patterns = []
  for (const raw of patterns) {
    if (typeof raw !== 'string') continue
    let p = raw.trim()
    if (!p || p.startsWith('#')) continue
    p = p.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
    let source
    if (!p.includes('/')) {
      // 无斜杠：匹配任意层级的同名段（含后缀通配），并覆盖其整棵子树以便剪枝
      source = '(?:[^/]+/)*' + globSource(p) + '(?:/.*)?'
    } else if (p.endsWith('/**')) {
      // 以 /** 结尾：段本身及其全部后代都命中，便于整棵剪枝
      source = globSource(p.slice(0, -3).replace(/\/+$/, '')) + '(?:/.*)?'
    } else {
      source = globSource(p)
    }
    rules.push(new RegExp('^' + source + '$', 'i'))
  }
  return (relPath, isDir = false) => {
    const p = String(relPath).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
    return rules.some((re) => re.test(p))
  }
}

/** 生成节流后的进度回调 */
function makeProgress(onProgress, stats, bytesKey, phase) {
  let lastFiles = -1
  let lastBytes = -1
  return (current, force = false) => {
    if (typeof onProgress !== 'function') return
    const files = stats.files
    const bytes = stats[bytesKey]
    if (!force && lastFiles >= 0 && files - lastFiles < PROGRESS_FILES && bytes - lastBytes < PROGRESS_BYTES) return
    lastFiles = files
    lastBytes = bytes
    try {
      onProgress({ phase, files, bytes, current })
    } catch {
      // onProgress 抛错不影响归档
    }
  }
}

/** 写入固定长度八进制字段（末位 NUL） */
function octalField(value, length) {
  const s = Math.floor(value).toString(8)
  if (s.length > length - 1) throw new Error(`数值 ${value} 超出 tar 字段容量`)
  return s.padStart(length - 1, '0') + '\0'
}

/** 生成 512 字节 ustar 头 */
function makeHeader({ name, mode, size, mtime, type }) {
  const header = Buffer.alloc(BLOCK)
  const nb = Buffer.from(name, 'utf8').subarray(0, 100)
  nb.copy(header, 0)
  header.write(octalField(mode, 8), 100, 8, 'ascii')
  header.write(octalField(0, 8), 108, 8, 'ascii')
  header.write(octalField(0, 8), 116, 8, 'ascii')
  header.write(octalField(size, 12), 124, 12, 'ascii')
  header.write(octalField(mtime, 12), 136, 12, 'ascii')
  header.fill(0x20, 148, 156)
  header.write(type, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  header.write(octalField(0, 8), 329, 8, 'ascii')
  header.write(octalField(0, 8), 337, 8, 'ascii')
  let sum = 0
  for (let i = 0; i < BLOCK; i++) sum += header[i]
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return header
}

/** 生成一条 PAX 记录（长度按 UTF-8 字节计） */
function paxRecordBuffer(key, value) {
  const body = Buffer.from(`${key}=${value}\n`, 'utf8')
  let len = body.length + 2
  for (;;) {
    const next = body.length + String(len).length + 1
    if (next === len) break
    len = next
  }
  return Buffer.concat([Buffer.from(`${len} `, 'ascii'), body])
}

/** 名称是否需要 PAX 扩展头 */
function needsPax(name) {
  const buf = Buffer.from(name, 'utf8')
  if (buf.length > 100) return true
  for (let i = 0; i < buf.length; i++) if (buf[i] >= 128) return true
  return false
}

/** PAX 条目的 ustar name 回退值（ASCII 安全） */
function fallbackName(name) {
  const buf = Buffer.from(name, 'utf8')
  for (let i = 0; i < buf.length; i++) if (buf[i] >= 128) buf[i] = 0x5f
  const s = buf.toString('ascii')
  return (s || 'entry').slice(0, 100)
}

/** 数据区对齐填充 */
function padBuffer(size) {
  const n = (BLOCK - (size % BLOCK)) % BLOCK
  return n ? Buffer.alloc(n) : Buffer.alloc(0)
}

/** 递归扫描目录，收集归档条目（只收集元数据，不读文件内容） */
async function walk(dirAbs, relBase, prefix, ancestors, depth, entries, matcher, stats, followSymlinks, signal, report) {
  checkAbort(signal)
  if (depth > MAX_DEPTH) {
    stats.warnings.push(`超过最大深度 ${MAX_DEPTH}，跳过 ${relBase || dirAbs}`)
    stats.skipped++
    return
  }
  let real
  try {
    real = await fsp.realpath(dirAbs)
  } catch (err) {
    stats.warnings.push(`无法解析目录 ${relBase || dirAbs}：${err.message}`)
    stats.skipped++
    return
  }
  if (ancestors.has(real)) {
    stats.warnings.push(`检测到符号链接环，跳过 ${relBase}`)
    stats.skipped++
    return
  }
  ancestors.add(real)
  try {
    const dirents = await fsp.readdir(dirAbs, { withFileTypes: true })
    for (const ent of dirents) {
      checkAbort(signal)
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name
      const full = path.join(dirAbs, ent.name)
      let isDir = ent.isDirectory()
      if (ent.isSymbolicLink()) {
        if (!followSymlinks) {
          stats.skipped++
          continue
        }
        try {
          isDir = (await fsp.stat(full)).isDirectory()
        } catch {
          stats.warnings.push(`无法解析符号链接 ${rel}`)
          stats.skipped++
          continue
        }
      }
      if (matcher(rel, isDir)) {
        stats.skipped++
        continue
      }
      const arc = prefix ? `${prefix}/${rel}` : rel
      if (isDir) {
        entries.push({ abs: full, arc: arc + '/', isDir: true, mtime: null })
        await walk(full, rel, prefix, ancestors, depth + 1, entries, matcher, stats, followSymlinks, signal, report)
        report(rel)
      } else {
        let st
        try {
          st = await fsp.stat(full)
        } catch (err) {
          stats.warnings.push(`无法读取 ${rel}：${err.message}`)
          stats.skipped++
          continue
        }
        if (!st.isFile()) {
          stats.skipped++
          continue
        }
        if (st.size > MAX_SAFE) {
          stats.warnings.push(`文件过大，跳过 ${rel}`)
          stats.skipped++
          continue
        }
        entries.push({ abs: full, arc, isDir: false, size: st.size, mtime: st.mtimeMs })
        stats.bytesIn += st.size
        stats.files++
        report(rel)
      }
    }
  } finally {
    ancestors.delete(real)
  }
}

/**
 * 创建 tar.gz 归档（流式写出，不把整个归档读入内存）。
 * @param {{sources:{root:string,prefix?:string}[],excludes?:string[],destination:string,
 *   followSymlinks?:boolean,signal?:AbortSignal,onProgress?:Function}} opts
 * @returns {Promise<{files:number,bytesIn:number,bytesOut:number,skipped:number,warnings:string[]}>}
 */
export async function createArchive(opts) {
  const { sources, excludes, destination, followSymlinks = true, signal, onProgress } = opts || {}
  if (!Array.isArray(sources) || sources.length === 0) throw new Error('sources 不能为空，且必须是数组')
  if (typeof destination !== 'string' || !destination) throw new Error('destination 必须是绝对路径字符串')
  checkAbort(signal)

  const matcher = compileExcludes(excludes || [])
  const stats = { files: 0, bytesIn: 0, bytesOut: 0, skipped: 0, warnings: [] }
  const reportScan = makeProgress(onProgress, stats, 'bytesIn', 'scan')
  const reportWrite = makeProgress(onProgress, stats, 'bytesIn', 'write')
  reportScan('', true)

  // 1) 扫描阶段：收集元数据
  const entries = []
  for (const src of sources) {
    checkAbort(signal)
    if (!src || typeof src.root !== 'string' || !src.root) {
      stats.warnings.push('无效的 source（缺少 root）')
      stats.skipped++
      continue
    }
    const root = path.resolve(src.root)
    let prefix = src.prefix == null ? path.basename(root) : String(src.prefix)
    prefix = prefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/^\.\//, '')
    let st
    try {
      st = await fsp.stat(root)
    } catch {
      stats.warnings.push(`源目录不存在：${root}`)
      stats.skipped++
      continue
    }
    if (!st.isDirectory()) {
      stats.warnings.push(`源路径不是目录：${root}`)
      stats.skipped++
      continue
    }
    await walk(root, '', prefix, new Set(), 0, entries, matcher, stats, followSymlinks, signal, reportScan)
  }
  checkAbort(signal)
  reportScan('', true)

  // 2) 写出阶段：生成器逐块吐出 tar 字节，经 gzip 流向文件
  let tarBytes = 0
  async function* tarStream() {
    checkAbort(signal)
    for (const entry of entries) {
      checkAbort(signal)
      const records = []
      let headerSize = entry.isDir ? 0 : entry.size
      const withPax = needsPax(entry.arc) || (!entry.isDir && entry.size > PAX_SIZE_THRESHOLD)
      if (withPax) {
        records.push(paxRecordBuffer('path', entry.arc))
        if (!entry.isDir && entry.size > PAX_SIZE_THRESHOLD) {
          // 超过 4 GiB：用 PAX size= 承载，ustar size 置 0
          records.push(paxRecordBuffer('size', String(entry.size)))
          headerSize = 0
        }
        const content = Buffer.concat(records)
        const paxHeader = makeHeader({
          name: 'PaxHeader',
          mode: 0o644,
          size: content.length,
          mtime: Math.floor(Date.now() / 1000),
          type: 'x'
        })
        tarBytes += paxHeader.length
        yield paxHeader
        tarBytes += content.length
        yield content
        const pp = padBuffer(content.length)
        if (pp.length) {
          tarBytes += pp.length
          yield pp
        }
      }
      const header = makeHeader({
        name: withPax ? fallbackName(entry.arc) : entry.arc,
        mode: entry.isDir ? 0o755 : 0o644,
        size: headerSize,
        mtime: entry.mtime == null ? Math.floor(Date.now() / 1000) : Math.floor(entry.mtime / 1000),
        type: entry.isDir ? '5' : '0'
      })
      tarBytes += header.length
      yield header
      if (!entry.isDir) {
        let written = 0
        for await (const chunk of fs.createReadStream(entry.abs, { highWaterMark: 64 * 1024 })) {
          checkAbort(signal)
          tarBytes += chunk.length
          written += chunk.length
          yield chunk
          reportWrite(entry.arc)
        }
        if (written !== entry.size) stats.warnings.push(`文件大小在归档期间变化：${entry.arc}`)
        const fp = padBuffer(entry.size)
        if (fp.length) {
          tarBytes += fp.length
          yield fp
        }
      }
    }
    checkAbort(signal)
    const end = Buffer.alloc(BLOCK * 2)
    tarBytes += end.length
    yield end
    const tail = (RECORD - (tarBytes % RECORD)) % RECORD
    if (tail) yield Buffer.alloc(tail)
    reportWrite('', true)
  }

  try {
    await fsp.mkdir(path.dirname(destination), { recursive: true })
    await pipeline(tarStream(), zlib.createGzip({ level: 6 }), fs.createWriteStream(destination))
  } catch (err) {
    // 中止或失败：删掉未完成的 destination
    await fsp.rm(destination, { force: true }).catch(() => {})
    throw err
  }
  try {
    stats.bytesOut = (await fsp.stat(destination)).size
  } catch {
    // 忽略 stat 失败
  }
  return stats
}

/** 流式字节读取器：按需从异步流拉取字节 */
class ByteReader {
  constructor(stream) {
    this.iterator = stream[Symbol.asyncIterator]()
    this.buf = Buffer.alloc(0)
    this.ended = false
  }

  /** 读满 n 字节，流提前结束时返回已读到的部分（或 null） */
  async exactly(n) {
    while (this.buf.length < n && !this.ended) {
      const { value, done } = await this.iterator.next()
      if (done) {
        this.ended = true
        break
      }
      this.buf = this.buf.length ? Buffer.concat([this.buf, value]) : value
    }
    if (this.buf.length < n) {
      const rest = this.buf
      this.buf = Buffer.alloc(0)
      return rest.length ? rest : null
    }
    const out = this.buf.subarray(0, n)
    this.buf = this.buf.subarray(n)
    return out
  }

  /** 读取至多 max 字节（优先消费缓冲） */
  async some(max) {
    if (this.buf.length) {
      const out = this.buf.subarray(0, max)
      this.buf = this.buf.subarray(max)
      return out
    }
    if (this.ended) return null
    const { value, done } = await this.iterator.next()
    if (done) {
      this.ended = true
      return null
    }
    if (value.length > max) {
      this.buf = value.subarray(max)
      return value.subarray(0, max)
    }
    return value
  }
}

/** 解析八进制数字段 */
function parseOctal(buf, off, len) {
  let s = buf.toString('latin1', off, off + len)
  const nul = s.indexOf('\0')
  if (nul >= 0) s = s.slice(0, nul)
  s = s.trim()
  if (!s) return 0
  const n = parseInt(s, 8)
  return Number.isFinite(n) ? n : 0
}

/** 解析字符串字段（仅剥掉尾部 NUL） */
function parseStr(buf, off, len) {
  let end = len
  while (end > 0 && buf[off + end - 1] === 0) end--
  return buf.toString('utf8', off, off + end)
}

/** 校验 tar 头 checksum（兼容无符号与有符号两种实现） */
function verifyChecksum(header) {
  const stored = parseOctal(header, 148, 8)
  let unsigned = 0
  let signed = 0
  for (let i = 0; i < BLOCK; i++) {
    const b = i >= 148 && i < 156 ? 0x20 : header[i]
    unsigned += b
    signed += b > 127 ? b - 256 : b
  }
  if (stored !== unsigned && stored !== signed) throw new Error('tar 头校验和错误，归档可能已损坏')
}

/** 判断是否为全零块 */
function isZeroBlock(header) {
  for (let i = 0; i < BLOCK; i++) if (header[i] !== 0) return false
  return true
}

/** 解析 PAX 内容（长度按字节计算） */
function parsePax(buf) {
  const attrs = {}
  let off = 0
  while (off < buf.length) {
    const space = buf.indexOf(0x20, off)
    if (space < 0) break
    const len = parseInt(buf.toString('ascii', off, space), 10)
    if (!Number.isFinite(len) || len <= space - off || off + len > buf.length) break
    const rec = buf.subarray(space + 1, off + len)
    off += len
    const eq = rec.indexOf(0x3d)
    if (eq < 0) continue
    let value = rec.toString('utf8', eq + 1)
    if (value.endsWith('\n')) value = value.slice(0, -1)
    attrs[rec.toString('utf8', 0, eq)] = value
  }
  return attrs
}

/**
 * 解析一个条目头（含 PAX/GNU 扩展）；元数据条目返回 null。
 * @returns {null|{type:string,size:number,name:string,isDir:boolean}}
 */
async function readEntry(reader, header, ctx) {
  verifyChecksum(header)
  const type = String.fromCharCode(header[156])
  let size = parseOctal(header, 124, 12)
  const rawName = parseStr(header, 0, 100)
  const prefix = parseStr(header, 345, 155)
  let name = prefix ? `${prefix}/${rawName}` : rawName

  const readContent = async () => {
    if (size > MAX_META) throw new Error('tar 扩展头过大，已拒绝')
    const buf = await reader.exactly(size)
    if (!buf || buf.length < size) throw new Error('tar 扩展头数据意外结束')
    const pad = padBuffer(size)
    if (pad.length) {
      const got = await reader.exactly(pad.length)
      if (!got || got.length < pad.length) throw new Error('tar 对齐数据意外结束')
    }
    return buf
  }

  if (type === 'L') {
    const buf = await readContent()
    const nul = buf.indexOf(0)
    ctx.longName = buf.toString('utf8', 0, nul < 0 ? buf.length : nul)
    return null
  }
  if (type === 'K') {
    await readContent()
    return null
  }
  if (type === 'x' || type === 'g') {
    const attrs = parsePax(await readContent())
    if (type === 'g') ctx.paxGlobal = { ...ctx.paxGlobal, ...attrs }
    else ctx.paxNext = attrs
    return null
  }

  const pax = { ...ctx.paxGlobal, ...(ctx.paxNext || {}) }
  ctx.paxNext = null
  if (pax.path) name = pax.path
  else if (ctx.longName) name = ctx.longName
  ctx.longName = null
  if (pax.size != null) {
    const n = Number(pax.size)
    if (Number.isFinite(n) && n >= 0) size = n
  }
  const isDir = type === '5' || name.endsWith('/')
  name = name.replace(/^\.\//, '').replace(/\/+$/, '')
  return { type, size, name, isDir }
}

/** 丢弃当前条目的数据区（含对齐） */
async function skipData(reader, size) {
  let remaining = size
  while (remaining > 0) {
    const chunk = await reader.some(Math.min(64 * 1024, remaining))
    if (!chunk) throw new Error('tar 数据意外结束')
    remaining -= chunk.length
  }
  const pad = padBuffer(size)
  if (pad.length) {
    const got = await reader.exactly(pad.length)
    if (!got || got.length < pad.length) throw new Error('tar 对齐数据意外结束')
  }
}

/** 把条目数据区流式写入文件，每块回调已写字节数 */
async function writeData(reader, size, out, signal, onBytes) {
  let remaining = size
  while (remaining > 0) {
    checkAbort(signal)
    const chunk = await reader.some(Math.min(64 * 1024, remaining))
    if (!chunk) throw new Error('tar 数据意外结束')
    if (!out.write(chunk)) {
      await new Promise((resolve, reject) => {
        const onDrain = () => { cleanup(); resolve() }
        const onError = (err) => { cleanup(); reject(err) }
        const cleanup = () => {
          out.off('drain', onDrain)
          out.off('error', onError)
        }
        out.once('drain', onDrain)
        out.once('error', onError)
      })
    }
    onBytes(chunk.length)
    remaining -= chunk.length
  }
  const pad = padBuffer(size)
  if (pad.length) {
    const got = await reader.exactly(pad.length)
    if (!got || got.length < pad.length) throw new Error('tar 对齐数据意外结束')
  }
}

/** 归档内路径安全映射到目标目录，越界返回 null */
function safeTarget(destination, arcName) {
  const p = String(arcName).replace(/\\/g, '/').replace(/^\/+/, '')
  const parts = []
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length) parts.pop()
      continue
    }
    parts.push(seg)
  }
  if (!parts.length) return null
  const root = path.resolve(destination)
  const target = path.resolve(root, ...parts)
  if (target !== root && !target.startsWith(root + path.sep)) return null
  return target
}

/** 把 zlib/gzip 的错误翻译成可读信息 */
function translateGzipError(err) {
  if (err?.code === 'Z_DATA_ERROR' || /incorrect header check|unknown compression method/i.test(err?.message || '')) {
    return new Error('不是有效的 gzip 归档文件')
  }
  return err
}

/**
 * 解压 tar.gz（流式）。overwrite=false 时已存在文件跳过并计入 skipped。
 * @param {{archive:string,destination:string,signal?:AbortSignal,onProgress?:Function,overwrite?:boolean}} opts
 * @returns {Promise<{files:number,bytesOut:number,skipped:number,warnings:string[]}>}
 */
export async function extractArchive({ archive, destination, signal, onProgress, overwrite = false } = {}) {
  if (typeof archive !== 'string' || !archive) throw new Error('archive 必须是路径字符串')
  if (typeof destination !== 'string' || !destination) throw new Error('destination 必须是路径字符串')
  checkAbort(signal)

  const stats = { files: 0, bytesOut: 0, skipped: 0, warnings: [] }
  const report = makeProgress(onProgress, stats, 'bytesOut', 'write')
  report('', true)
  await fsp.mkdir(destination, { recursive: true })

  const source = fs.createReadStream(archive)
  const gunzip = zlib.createGunzip()
  let currentTarget = null
  try {
    source.pipe(gunzip)
    const reader = new ByteReader(gunzip)
    const ctx = { paxGlobal: {}, paxNext: null, longName: null }
    for (;;) {
      checkAbort(signal)
      const header = await reader.exactly(BLOCK)
      if (!header || header.length < BLOCK) throw new Error('tar 归档意外结束')
      if (isZeroBlock(header)) break
      const entry = await readEntry(reader, header, ctx)
      if (!entry) continue
      const { type, size, name, isDir } = entry

      if (isDir) {
        const target = safeTarget(destination, name)
        if (!target) {
          stats.warnings.push(`跳过不安全路径：${name}`)
          stats.skipped++
          await skipData(reader, size)
          continue
        }
        await fsp.mkdir(target, { recursive: true })
        await skipData(reader, size)
        report(name)
        continue
      }
      if (type !== '0' && type !== '\0' && type !== '7') {
        // 设备、管道、链接等：忽略
        await skipData(reader, size)
        continue
      }

      const target = safeTarget(destination, name)
      if (!target) {
        stats.warnings.push(`跳过不安全路径：${name}`)
        stats.skipped++
        await skipData(reader, size)
        continue
      }
      await fsp.mkdir(path.dirname(target), { recursive: true })
      const exists = await fsp.stat(target).then(() => true, () => false)
      if (exists && !overwrite) {
        stats.skipped++
        await skipData(reader, size)
        report(name)
        continue
      }

      currentTarget = target
      const out = fs.createWriteStream(target)
      try {
        await writeData(reader, size, out, signal, (n) => {
          stats.bytesOut += n
          report(name)
        })
        out.end()
        await finished(out)
        currentTarget = null
      } catch (err) {
        out.destroy()
        await fsp.rm(target, { force: true }).catch(() => {})
        currentTarget = null
        throw err
      }
      stats.files++
      report(name)
    }
    checkAbort(signal)
  } catch (err) {
    gunzip.destroy()
    source.destroy()
    if (currentTarget) await fsp.rm(currentTarget, { force: true }).catch(() => {})
    throw translateGzipError(err)
  } finally {
    gunzip.destroy()
    source.destroy()
  }
  report('', true)
  return stats
}

/**
 * 列出 tar.gz 中的条目（流式，不落盘）。
 * @param {{archive:string,signal?:AbortSignal}} opts
 * @returns {Promise<{path:string,size:number,isDir:boolean}[]>}
 */
export async function listArchive({ archive, signal } = {}) {
  if (typeof archive !== 'string' || !archive) throw new Error('archive 必须是路径字符串')
  checkAbort(signal)
  const entries = []
  const source = fs.createReadStream(archive)
  const gunzip = zlib.createGunzip()
  try {
    source.pipe(gunzip)
    const reader = new ByteReader(gunzip)
    const ctx = { paxGlobal: {}, paxNext: null, longName: null }
    for (;;) {
      checkAbort(signal)
      const header = await reader.exactly(BLOCK)
      if (!header || header.length < BLOCK) throw new Error('tar 归档意外结束')
      if (isZeroBlock(header)) break
      const entry = await readEntry(reader, header, ctx)
      if (!entry) continue
      const { type, size, name, isDir } = entry
      if (name && (isDir || type === '0' || type === '\0' || type === '7')) {
        entries.push({ path: name, size: isDir ? 0 : size, isDir })
      }
      await skipData(reader, size)
    }
    checkAbort(signal)
  } catch (err) {
    gunzip.destroy()
    source.destroy()
    throw translateGzipError(err)
  } finally {
    gunzip.destroy()
    source.destroy()
  }
  return entries
}
