const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const { installPluginPackage, packAsarBuffer } = require('../src/installer.cjs')

function buildMinimalZip(entries) {
  // Minimal valid ZIP (stored, method 0) for testing pure-JS ZIP extraction
  const localParts = []
  const cdParts = []
  let offset = 0

  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const dataBuf = Buffer.from(content, 'utf8')
    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(dataBuf.length, 18)
    local.writeUInt32LE(dataBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)
    localParts.push(local, dataBuf)

    const cd = Buffer.alloc(46 + nameBuf.length)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0, 10)
    cd.writeUInt32LE(dataBuf.length, 20)
    cd.writeUInt32LE(dataBuf.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    nameBuf.copy(cd, 46)
    cdParts.push(cd)

    offset += local.length + dataBuf.length
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, cdBuf, eocd])
}

test('installs a .upx (gzipped ASAR) plugin package cleanly', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-upx-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const srcDir = path.join(dir, 'src-plugin')
  fs.mkdirSync(srcDir)
  fs.writeFileSync(path.join(srcDir, 'index.html'), '<h1>Hello UPX</h1>')
  fs.writeFileSync(path.join(srcDir, 'plugin.json'), JSON.stringify({
    pluginName: 'UPX Demo',
    main: 'index.html',
    features: [{ code: 'hello', cmds: ['hello'] }]
  }))

  const upxPath = path.join(dir, 'demo.upx')
  fs.writeFileSync(upxPath, zlib.gzipSync(packAsarBuffer(srcDir)))

  const installRoot = path.join(dir, 'installed')
  const res = installPluginPackage(upxPath, installRoot)
  assert.equal(res.extracted, true)
  assert.equal(res.plugin.name, 'UPX Demo')
  assert.ok(fs.existsSync(res.manifest))
})

test('installs a .zip plugin package with nested plugin.json and rejects path traversal', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-zip-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const zipPath = path.join(dir, 'demo.zip')
  const zipBuf = buildMinimalZip([
    ['my-plugin/index.html', '<h1>Hello ZIP</h1>'],
    ['my-plugin/plugin.json', JSON.stringify({
      pluginName: 'ZIP Demo',
      main: 'index.html',
      features: [{ code: 'zip', cmds: ['zipdemo'] }]
    })]
  ])
  fs.writeFileSync(zipPath, zipBuf)

  const res = installPluginPackage(zipPath, path.join(dir, 'installed'))
  assert.equal(res.extracted, true)
  assert.equal(res.plugin.name, 'ZIP Demo')

  const badZip = path.join(dir, 'evil.zip')
  fs.writeFileSync(badZip, buildMinimalZip([['../escape.txt', 'nope']]))
  assert.throws(() => installPluginPackage(badZip, path.join(dir, 'installed')), /非法路径/)
})

test('gives clear guidance for encrypted .upxs files', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-upxs-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const upxs = path.join(dir, 'test.upxs')
  fs.writeFileSync(upxs, 'encrypted')
  assert.throws(() => installPluginPackage(upxs, path.join(dir, 'installed')), /\.upxs/)
})
