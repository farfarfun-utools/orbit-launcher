'use strict'

const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const { readPlugin } = require('./catalog.cjs')

const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
const MAX_FILES = 10_000

function safeJoin(rootDir, relPath) {
  const normalized = path.normalize(relPath).replace(/^([/\\])+/, '')
  const resolved = path.resolve(rootDir, normalized)
  const rel = path.relative(rootDir, resolved)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`压缩包包含非法路径: ${relPath}`)
  }
  return resolved
}

function extractAsarBuffer(buf, targetDir) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    throw new Error('无效的 ASAR 归档数据')
  }
  const headerSize = buf.readUInt32LE(4)
  const jsonLen = buf.readUInt32LE(12)
  const dataOffset = 8 + headerSize
  if (jsonLen === 0 || 16 + jsonLen > buf.length || dataOffset > buf.length) {
    throw new Error('ASAR 头部损坏或超出文件边界')
  }
  const tree = JSON.parse(buf.subarray(16, 16 + jsonLen).toString('utf8'))
  fs.mkdirSync(targetDir, { recursive: true })

  let count = 0
  function walk(node, prefix) {
    for (const [name, entry] of Object.entries(node.files || {})) {
      if (name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
        throw new Error(`非法 ASAR 成员名: ${name}`)
      }
      const rel = prefix ? path.join(prefix, name) : name
      const dest = safeJoin(targetDir, rel)
      if (entry.files) {
        fs.mkdirSync(dest, { recursive: true })
        walk(entry, rel)
      } else if (!entry.unpacked && !entry.link) {
        if (++count > MAX_FILES) throw new Error('插件文件数量超过上限')
        const offset = dataOffset + Number(entry.offset || 0)
        const size = Number(entry.size || 0)
        if (offset < dataOffset || size < 0 || offset + size > buf.length) {
          throw new Error(`ASAR 成员越界: ${rel}`)
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, buf.subarray(offset, offset + size))
      }
    }
  }
  walk(tree, '')
}

function packAsarBuffer(sourceDir) {
  const chunks = []
  let offset = 0

  function scan(dir) {
    const files = {}
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        files[entry.name] = scan(full)
      } else if (entry.isFile()) {
        const data = fs.readFileSync(full)
        files[entry.name] = { size: data.length, offset: String(offset) }
        chunks.push(data)
        offset += data.length
      }
    }
    return { files }
  }

  const headerJson = Buffer.from(JSON.stringify(scan(sourceDir)), 'utf8')
  const jsonPaddedLen = Math.ceil(headerJson.length / 4) * 4
  const headerPayloadSize = 4 + jsonPaddedLen
  const headerPickleSize = 4 + headerPayloadSize
  const header = Buffer.alloc(16 + jsonPaddedLen)
  header.writeUInt32LE(4, 0)
  header.writeUInt32LE(headerPickleSize, 4)
  header.writeUInt32LE(headerPayloadSize, 8)
  header.writeUInt32LE(headerJson.length, 12)
  headerJson.copy(header, 16)
  return Buffer.concat([header, ...chunks])
}

function extractZipBuffer(buf, targetDir) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('无效的 ZIP 文件')
  }
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocd = -1
  const minSearch = Math.max(0, buf.length - 65557)
  for (let i = buf.length - 22; i >= minSearch; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd === -1) throw new Error('ZIP 中央目录缺失')

  const totalEntries = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (totalEntries > MAX_FILES) throw new Error('ZIP 文件数量超过上限')

  fs.mkdirSync(targetDir, { recursive: true })
  let pos = cdOffset
  let totalBytes = 0

  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('ZIP 中央目录损坏')
    }
    const method = buf.readUInt16LE(pos + 10)
    const compSize = buf.readUInt32LE(pos + 20)
    const uncompSize = buf.readUInt32LE(pos + 24)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localHeaderOffset = buf.readUInt32LE(pos + 42)
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    pos += 46 + nameLen + extraLen + commentLen

    if (!name || name.endsWith('/')) continue
    totalBytes += uncompSize
    if (totalBytes > MAX_ARCHIVE_BYTES) throw new Error('ZIP 解压体积超过 128 MB 上限')

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`ZIP 本地头损坏: ${name}`)
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const compData = buf.subarray(dataStart, dataStart + compSize)

    let outData
    if (method === 0) outData = compData
    else if (method === 8) outData = zlib.inflateRawSync(compData, { maxOutputLength: MAX_ARCHIVE_BYTES })
    else throw new Error(`不支持的 ZIP 压缩方式 (${method}): ${name}`)

    const dest = safeJoin(targetDir, name)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, outData)
  }
}

function findExtractedManifest(dir) {
  const direct = path.join(dir, 'plugin.json')
  if (fs.existsSync(direct)) return dir
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === '__MACOSX') continue
    const nested = path.join(dir, entry.name, 'plugin.json')
    if (fs.existsSync(nested)) return path.join(dir, entry.name)
    const utoolsNested = path.join(dir, entry.name, 'utools', 'plugin.json')
    if (fs.existsSync(utoolsNested)) return path.join(dir, entry.name, 'utools')
  }
  throw new Error('安装包中未找到 plugin.json')
}

function installPluginPackage(packagePath, installRoot) {
  const realPkg = fs.realpathSync(packagePath)
  const ext = path.extname(realPkg).toLowerCase()

  if (ext === '.json') {
    const parsed = readPlugin(realPkg)
    return { manifest: parsed.manifest, plugin: parsed, extracted: false }
  }

  if (ext === '.upxs') {
    throw new Error('暂不支持直接解包加密的 .upxs 文件，请导入未加密的 .upx / .zip 安装包或本地 plugin.json 目录')
  }

  if (ext !== '.upx' && ext !== '.zip') {
    throw new Error(`不支持的插件文件格式：${ext || '未知'}`)
  }

  const stat = fs.statSync(realPkg)
  if (stat.size > MAX_ARCHIVE_BYTES) {
    throw new Error('插件安装包超过 128 MB 上限')
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-pkg-'))
  try {
    const raw = fs.readFileSync(realPkg)
    if (ext === '.upx') {
      const asarBuf = zlib.gunzipSync(raw, { maxOutputLength: MAX_ARCHIVE_BYTES })
      extractAsarBuffer(asarBuf, stageDir)
    } else {
      extractZipBuffer(raw, stageDir)
    }

    const pluginSourceDir = findExtractedManifest(stageDir)
    const preview = readPlugin(path.join(pluginSourceDir, 'plugin.json'))
    const stableKey = createHash('sha256')
      .update(`${preview.name}:${preview.features.map(f => f.code).join(',')}`)
      .digest('hex')
      .slice(0, 20)

    const destDir = path.join(installRoot, stableKey)
    fs.mkdirSync(installRoot, { recursive: true })
    fs.rmSync(destDir, { recursive: true, force: true })
    fs.cpSync(pluginSourceDir, destDir, { recursive: true })

    const installedManifest = fs.realpathSync(path.join(destDir, 'plugin.json'))
    const installedPlugin = readPlugin(installedManifest)
    return { manifest: installedManifest, plugin: installedPlugin, extracted: true }
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true })
  }
}

module.exports = {
  extractAsarBuffer,
  extractZipBuffer,
  installPluginPackage,
  packAsarBuffer
}
