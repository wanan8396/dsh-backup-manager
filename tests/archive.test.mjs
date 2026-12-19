import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createArchive, extractArchive, listArchive, compileExcludes } from '../archive.js'

/** 创建 os.tmpdir() 下带随机后缀的独立目录 */
function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `bm-${prefix}-`))
}

/** 递归删除目录（尽力而为） */
function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    // 清理失败不影响断言
  }
}

/** 递归列出目标目录下所有文件（相对路径） */
function walkFiles(dir, base = dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walkFiles(full, base, out)
    else out.push(path.relative(base, full))
  }
  return out
}

test('compileExcludes 规则：注释、同名剪枝、后缀、build/** 段通配', () => {
  const match = compileExcludes([
    '# 这是注释',
    '',
    'node_modules',
    '*.log',
    'build/**',
    'TEMP'
  ])
  assert.equal(match('node_modules'), true)
  assert.equal(match('a/b/node_modules'), true)
  assert.equal(match('a/b/node_modules/x.js'), true)
  assert.equal(match('a/node_modules2'), false)
  assert.equal(match('debug.log'), true)
  assert.equal(match('a/b/debug.log'), true)
  assert.equal(match('debug.log.bak'), false)
  assert.equal(match('build'), true)
  assert.equal(match('build/a.js'), true)
  assert.equal(match('build/deep/a.js'), true)
  assert.equal(match('rebuild/a.js'), false)
  assert.equal(match('a/temp/x'), true)
  assert.equal(match('A/TEMP'), true)
})

test('中文文件名与超长路径（>100 字节）往返', async () => {
  const base = makeTemp('roundtrip')
  const src = path.join(base, '源目录')
  const dst = path.join(base, 'out')
  const arc = path.join(base, 'a.tar.gz')
  const longName = '很长的文件名'.repeat(12) + '.txt'
  try {
    fs.mkdirSync(src, { recursive: true })
    fs.writeFileSync(path.join(src, '中文文件.txt'), 'hello 中文')
    fs.writeFileSync(path.join(src, longName), 'long path content')
    assert.ok(Buffer.byteLength(longName, 'utf8') > 100)

    const r = await createArchive({ sources: [{ root: src }], destination: arc })
    assert.equal(r.files, 2)
    await extractArchive({ archive: arc, destination: dst, overwrite: true })

    assert.equal(fs.readFileSync(path.join(dst, '源目录', '中文文件.txt'), 'utf8'), 'hello 中文')
    assert.equal(fs.readFileSync(path.join(dst, '源目录', longName), 'utf8'), 'long path content')
    const listed = await listArchive({ archive: arc })
    assert.ok(listed.some((e) => e.path.endsWith(longName)))
  } finally {
    cleanup(base)
  }
})

test('嵌套目录与空目录往返', async () => {
  const base = makeTemp('nested')
  const src = path.join(base, 'src')
  const dst = path.join(base, 'out')
  const arc = path.join(base, 'a.tar.gz')
  try {
    fs.mkdirSync(path.join(src, 'a', 'b', 'c'), { recursive: true })
    fs.mkdirSync(path.join(src, 'empty'), { recursive: true })
    fs.mkdirSync(path.join(src, 'a', 'empty2'), { recursive: true })
    fs.writeFileSync(path.join(src, 'a', 'b', 'c', 'deep.txt'), 'deep')
    fs.writeFileSync(path.join(src, 'a', 'root.txt'), 'root')

    await createArchive({ sources: [{ root: src }], destination: arc })
    const listed = await listArchive({ archive: arc })
    assert.ok(listed.some((e) => e.isDir && e.path === 'src/a/b/c'))
    assert.ok(listed.some((e) => e.isDir && e.path === 'src/empty'))
    assert.ok(listed.some((e) => e.isDir && e.path === 'src/a/empty2'))

    await extractArchive({ archive: arc, destination: dst })
    assert.ok(fs.statSync(path.join(dst, 'src', 'empty')).isDirectory())
    assert.ok(fs.statSync(path.join(dst, 'src', 'a', 'empty2')).isDirectory())
    assert.equal(fs.readFileSync(path.join(dst, 'src', 'a', 'b', 'c', 'deep.txt'), 'utf8'), 'deep')
  } finally {
    cleanup(base)
  }
})

test('排除规则：node_modules 任意层级剪枝、*.log、build/**', async () => {
  const base = makeTemp('excludes')
  const src = path.join(base, 'src')
  const dst = path.join(base, 'out')
  const arc = path.join(base, 'a.tar.gz')
  try {
    fs.mkdirSync(path.join(src, 'node_modules', 'pkg'), { recursive: true })
    fs.mkdirSync(path.join(src, 'x', 'y', 'node_modules'), { recursive: true })
    fs.mkdirSync(path.join(src, 'build', 'nested'), { recursive: true })
    fs.mkdirSync(path.join(src, 'keep'), { recursive: true })
    fs.writeFileSync(path.join(src, 'node_modules', 'pkg', 'a.js'), 'no')
    fs.writeFileSync(path.join(src, 'x', 'y', 'node_modules', 'b.js'), 'no')
    fs.writeFileSync(path.join(src, 'build', 'nested', 'c.js'), 'no')
    fs.writeFileSync(path.join(src, 'keep', 'yes.log'), 'no')
    fs.writeFileSync(path.join(src, 'keep', 'yes.txt'), 'yes')

    const r = await createArchive({
      sources: [{ root: src }],
      excludes: ['node_modules', '*.log', 'build/**'],
      destination: arc
    })
    assert.equal(r.files, 1)
    assert.ok(r.skipped >= 4)

    const listed = await listArchive({ archive: arc })
    assert.ok(!listed.some((e) => e.path.includes('node_modules')))
    assert.ok(!listed.some((e) => e.path.includes('build')))
    assert.ok(!listed.some((e) => e.path.endsWith('.log')))
    assert.ok(listed.some((e) => e.path.endsWith('keep/yes.txt')))

    await extractArchive({ archive: arc, destination: dst })
    assert.deepEqual(walkFiles(dst).sort(), [path.join('src', 'keep', 'yes.txt')])
  } finally {
    cleanup(base)
  }
})

test('大文件（>1 MiB，多 chunk）往返', async () => {
  const base = makeTemp('large')
  const src = path.join(base, 'src')
  const dst = path.join(base, 'out')
  const arc = path.join(base, 'a.tar.gz')
  try {
    fs.mkdirSync(src, { recursive: true })
    const size = 3 * 1024 * 1024 + 123
    const data = Buffer.alloc(size)
    for (let i = 0; i < size; i++) data[i] = i % 251
    fs.writeFileSync(path.join(src, 'big.bin'), data)

    const r = await createArchive({ sources: [{ root: src }], destination: arc })
    assert.equal(r.files, 1)
    assert.equal(r.bytesIn, size)

    await extractArchive({ archive: arc, destination: dst })
    const got = fs.readFileSync(path.join(dst, 'src', 'big.bin'))
    assert.equal(got.length, size)
    assert.ok(got.equals(data))

    const listed = await listArchive({ archive: arc })
    assert.equal(listed.find((e) => e.path === 'src/big.bin').size, size)
  } finally {
    cleanup(base)
  }
})

test('listArchive 条目数与大小正确', async () => {
  const base = makeTemp('list')
  const src = path.join(base, 'src')
  const arc = path.join(base, 'a.tar.gz')
  try {
    fs.mkdirSync(path.join(src, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(src, 'a.txt'), '12345')
    fs.writeFileSync(path.join(src, 'sub', 'b.txt'), Buffer.alloc(2048))
    await createArchive({ sources: [{ root: src, prefix: 'root' }], destination: arc })

    const entries = await listArchive({ archive: arc })
    assert.equal(entries.length, 3)
    const a = entries.find((e) => e.path === 'root/a.txt')
    const b = entries.find((e) => e.path === 'root/sub/b.txt')
    assert.equal(a.size, 5)
    assert.equal(a.isDir, false)
    assert.equal(b.size, 2048)
    assert.ok(entries.some((e) => e.isDir && e.path === 'root/sub'))
  } finally {
    cleanup(base)
  }
})

test('extractArchive overwrite:false 跳过计数', async () => {
  const base = makeTemp('overwrite')
  const src = path.join(base, 'src')
  const dst = path.join(base, 'out')
  const arc = path.join(base, 'a.tar.gz')
  try {
    fs.mkdirSync(src, { recursive: true })
    fs.writeFileSync(path.join(src, 'a.txt'), 'new')
    fs.writeFileSync(path.join(src, 'b.txt'), 'new b')
    await createArchive({ sources: [{ root: src }], destination: arc })

    fs.mkdirSync(path.join(dst, 'src'), { recursive: true })
    fs.writeFileSync(path.join(dst, 'src', 'a.txt'), 'old')

    const r = await extractArchive({ archive: arc, destination: dst, overwrite: false })
    assert.equal(r.files, 1)
    assert.equal(r.skipped, 1)
    assert.equal(fs.readFileSync(path.join(dst, 'src', 'a.txt'), 'utf8'), 'old')
    assert.equal(fs.readFileSync(path.join(dst, 'src', 'b.txt'), 'utf8'), 'new b')
  } finally {
    cleanup(base)
  }
})

test('AbortSignal 中止后未完成的目标文件被删除', async () => {
  const base = makeTemp('abort')
  const src = path.join(base, 'src')
  const dst = path.join(base, 'out')
  const arc = path.join(base, 'a.tar.gz')
  try {
    fs.mkdirSync(src, { recursive: true })
    const big = Buffer.alloc(6 * 1024 * 1024, 7)
    fs.writeFileSync(path.join(src, 'big.bin'), big)
    await createArchive({ sources: [{ root: src }], destination: arc })

    const ac = new AbortController()
    let first = true
    await assert.rejects(
      extractArchive({
        archive: arc,
        destination: dst,
        signal: ac.signal,
        onProgress: () => {
          if (first) {
            first = false
            setTimeout(() => ac.abort(), 5)
          }
        }
      }),
      (err) => err && err.name === 'AbortError'
    )
    assert.deepEqual(walkFiles(dst), [])
  } finally {
    cleanup(base)
  }
})
