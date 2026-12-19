import test from 'node:test'
import assert from 'node:assert/strict'
import {
  WebDavError,
  statusMessage,
  encodePath,
  joinPath,
  resolveHref,
  parseMultistatus,
  statFromMultistatus
} from '../webdav.js'

test('encodePath：中文与空格按段编码', () => {
  assert.equal(encodePath('/杂项/我的 文件.txt'), '/%E6%9D%82%E9%A1%B9/%E6%88%91%E7%9A%84%20%E6%96%87%E4%BB%B6.txt')
  assert.equal(encodePath('/a b/c/中文/'), '/a%20b/c/%E4%B8%AD%E6%96%87/')
  assert.equal(encodePath('/'), '/')
  assert.equal(encodePath(''), '')
})

test('encodePath：多层路径用恰好一个斜杠连接', () => {
  assert.equal(encodePath('/a//b///c'), '/a/b/c')
})

test('joinPath：拼接中文、空格、多层路径', () => {
  assert.equal(joinPath('/dsh-backups', '中文 目录', 'a', 'b.txt'), '/dsh-backups/中文 目录/a/b.txt')
  assert.equal(joinPath('/', '/x/', '/y'), '/x/y')
  assert.equal(joinPath('a', 'b', 'c'), 'a/b/c')
})

test('resolveHref：percent-encoded 中文路径', () => {
  assert.equal(resolveHref('/dav/%E6%9D%82%E9%A1%B9/', '/dav'), '/杂项')
})

test('resolveHref：带 baseUrl 前缀时剥掉前缀', () => {
  assert.equal(resolveHref('/dav/backup/a.txt', '/dav'), '/backup/a.txt')
  assert.equal(resolveHref('/dav', '/dav'), '/')
})

test('resolveHref：尾斜杠被去掉', () => {
  assert.equal(resolveHref('/dav/backup/a.txt/', '/dav'), '/backup/a.txt')
  assert.equal(resolveHref('/dav/backup/', '/dav'), '/backup')
})

test('resolveHref：匹配完整 URL 形式的 href', () => {
  assert.equal(resolveHref('https://dav.example.com/dav/%E6%88%91%E7%9A%84%20%E6%96%87%E4%BB%B6.txt', '/dav'), '/我的 文件.txt')
})

test('parseMultistatus：解析单个 response（D: 前缀）', () => {
  const xml = `<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>/dav/a.txt</D:href>
    <D:propstat>
      <D:prop>
        <D:resourcetype/>
        <D:getcontentlength>5</D:getcontentlength>
        <D:getlastmodified>Sat, 19 Dec 2026 10:00:00 GMT</D:getlastmodified>
        <D:getetag>"abc123"</D:getetag>
      </D:prop>
    </D:propstat>
  </D:response>
</D:multistatus>`
  const out = parseMultistatus(xml, '/dav')
  assert.equal(out.length, 1)
  assert.deepEqual(out[0], {
    name: 'a.txt',
    path: '/a.txt',
    isDir: false,
    size: 5,
    modified: 'Sat, 19 Dec 2026 10:00:00 GMT',
    etag: '"abc123"'
  })
})

test('parseMultistatus：解析多个 response（小写 d: 前缀）', () => {
  const xml = `<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/dav/backup/</d:href>
    <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><d:getcontentlength>0</d:getcontentlength></d:prop></d:propstat>
  </d:response>
  <d:response>
    <d:href>/dav/backup/%E4%B8%AD%E6%96%87.txt</d:href>
    <d:propstat><d:prop><d:resourcetype/><d:getcontentlength>12</d:getcontentlength></d:prop></d:propstat>
  </d:response>
</d:multistatus>`
  const out = parseMultistatus(xml, '/dav')
  assert.equal(out.length, 2)
  assert.equal(out[0].path, '/backup')
  assert.equal(out[0].isDir, true)
  assert.equal(out[0].name, 'backup')
  assert.equal(out[1].path, '/backup/中文.txt')
  assert.equal(out[1].name, '中文.txt')
  assert.equal(out[1].isDir, false)
  assert.equal(out[1].size, 12)
  assert.equal(out[1].modified, null)
  assert.equal(out[1].etag, null)
})

test('parseMultistatus：解析无前缀命名空间', () => {
  const xml = `<multistatus xmlns="DAV:">
  <response><href>/dav/x/</href><propstat><prop><resourcetype><collection/></resourcetype></prop></propstat></response>
  <response><href>/dav/x/y.log</href><propstat><prop><resourcetype/><getcontentlength>99</getcontentlength></prop></propstat></response>
</multistatus>`
  const out = parseMultistatus(xml, '/dav')
  assert.equal(out.length, 2)
  assert.equal(out[0].isDir, true)
  assert.equal(out[0].path, '/x')
  assert.equal(out[1].path, '/x/y.log')
  assert.equal(out[1].size, 99)
})

test('parseMultistatus：无 base pathname 时 href 直接是相对路径', () => {
  const xml = `<D:multistatus><D:response><D:href>/a%20b.txt</D:href></D:response></D:multistatus>`
  const out = parseMultistatus(xml, '')
  assert.equal(out.length, 1)
  assert.equal(out[0].path, '/a b.txt')
})

test('statusMessage：状态码到中文错误的映射', () => {
  assert.equal(statusMessage(401), '认证失败或没有权限')
  assert.equal(statusMessage(403), '认证失败或没有权限')
  assert.equal(statusMessage(404), '资源不存在')
  assert.equal(statusMessage(409), '目标父目录不存在')
  assert.equal(statusMessage(507), '远端空间不足')
  assert.equal(statusMessage(500), '远端服务器错误（HTTP 500）')
  assert.equal(statusMessage(0), 'WebDAV 请求失败')
})

test('WebDavError：携带 status 与 code', () => {
  const err = new WebDavError('认证失败或没有权限', 401, 'HTTP')
  assert.ok(err instanceof Error)
  assert.equal(err.message, '认证失败或没有权限')
  assert.equal(err.status, 401)
  assert.equal(err.code, 'HTTP')
})

test('statFromMultistatus：404 → null', () => {
  const result = statFromMultistatus(404, '', '/dav', '/a.txt')
  assert.equal(result, null)
})

test('statFromMultistatus：200/207 且匹配路径 → 条目', () => {
  const xml = `<d:multistatus><d:response><d:href>/dav/a.txt</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>5</d:getcontentlength></d:prop></d:propstat></d:response></d:multistatus>`
  for (const status of [200, 207]) {
    const entry = statFromMultistatus(status, xml, '/dav', '/a.txt')
    assert.equal(entry.path, '/a.txt')
    assert.equal(entry.size, 5)
  }
})

test('statFromMultistatus：200 无 response → null', () => {
  assert.equal(statFromMultistatus(200, '<d:multistatus/>', '/dav', '/a.txt'), null)
})

test('statFromMultistatus：其他状态抛中文 WebDavError', () => {
  assert.throws(
    () => statFromMultistatus(507, '', '/dav', '/a.txt'),
    (err) => err instanceof WebDavError && err.status === 507 && err.message === '远端空间不足'
  )
})
