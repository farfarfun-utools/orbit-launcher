'use strict'

const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const MAX_DB_BYTES = 16 * 1024 * 1024
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const MAX_KEY_LENGTH = 256

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const payload = JSON.stringify(data)
  if (Buffer.byteLength(payload, 'utf8') > MAX_DB_BYTES) {
    throw new Error('插件存储空间超过 16 MB 上限')
  }
  const tmp = `${filePath}.tmp.${process.pid}`
  fs.writeFileSync(tmp, payload, { mode: 0o600 })
  fs.renameSync(tmp, filePath)
}

function validateId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_KEY_LENGTH
}

function nextRevision(currentRev) {
  if (typeof currentRev !== 'string') return '1-orbit'
  const num = Number.parseInt(currentRev.split('-')[0], 10)
  return `${Number.isFinite(num) && num > 0 ? num + 1 : 1}-orbit`
}

class PluginDatabase {
  constructor(baseDir, pluginId) {
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(pluginId)) {
      throw new Error('无效的插件存储标识')
    }
    this.baseDir = baseDir
    this.pluginId = pluginId
    this.filePath = path.join(baseDir, `${pluginId}.json`)
    this.attachDir = path.join(baseDir, `${pluginId}.attachments`)
    this.state = { docs: {}, kv: {}, cryptoKv: {}, attachments: {} }
    this._load()
  }

  _load() {
    if (!fs.existsSync(this.filePath)) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        if (parsed.docs && typeof parsed.docs === 'object') this.state.docs = parsed.docs
        if (parsed.kv && typeof parsed.kv === 'object') this.state.kv = parsed.kv
        if (parsed.cryptoKv && typeof parsed.cryptoKv === 'object') this.state.cryptoKv = parsed.cryptoKv
        if (parsed.attachments && typeof parsed.attachments === 'object') this.state.attachments = parsed.attachments
      }
    } catch {
      this.state = { docs: {}, kv: {}, cryptoKv: {}, attachments: {} }
    }
  }

  _save() {
    atomicWriteJson(this.filePath, this.state)
  }

  // utools.dbStorage
  getItem(key) {
    if (!validateId(key)) return null
    return Object.hasOwn(this.state.kv, key) ? structuredClone(this.state.kv[key]) : null
  }

  setItem(key, value) {
    if (!validateId(key)) return false
    const previous = Object.hasOwn(this.state.kv, key) ? this.state.kv[key] : undefined
    this.state.kv[key] = value === undefined ? null : structuredClone(value)
    try {
      this._save()
      return true
    } catch {
      if (previous === undefined) delete this.state.kv[key]
      else this.state.kv[key] = previous
      return false
    }
  }

  removeItem(key) {
    if (!validateId(key)) return false
    let changed = false
    if (Object.hasOwn(this.state.kv, key)) {
      delete this.state.kv[key]
      changed = true
    }
    if (Object.hasOwn(this.state.cryptoKv, key)) {
      delete this.state.cryptoKv[key]
      changed = true
    }
    if (changed) this._save()
    return true
  }

  // utools.dbCryptoStorage (encrypt/decrypt hooks supplied by main process via safeStorage)
  getCryptoItem(key, decryptFn) {
    if (!validateId(key)) return null
    if (!Object.hasOwn(this.state.cryptoKv, key)) return null
    const record = this.state.cryptoKv[key]
    try {
      if (record && record.enc && typeof decryptFn === 'function') {
        return JSON.parse(decryptFn(Buffer.from(record.data, 'base64')))
      }
      return structuredClone(record?.plain ?? null)
    } catch {
      return null
    }
  }

  setCryptoItem(key, value, encryptFn) {
    if (!validateId(key)) return false
    const previous = Object.hasOwn(this.state.cryptoKv, key) ? this.state.cryptoKv[key] : undefined
    const serialized = JSON.stringify(value === undefined ? null : value)
    if (typeof encryptFn === 'function') {
      try {
        const encrypted = encryptFn(serialized)
        this.state.cryptoKv[key] = { enc: true, data: Buffer.from(encrypted).toString('base64') }
      } catch {
        this.state.cryptoKv[key] = { enc: false, plain: value === undefined ? null : structuredClone(value) }
      }
    } else {
      this.state.cryptoKv[key] = { enc: false, plain: value === undefined ? null : structuredClone(value) }
    }
    try {
      this._save()
      return true
    } catch {
      if (previous === undefined) delete this.state.cryptoKv[key]
      else this.state.cryptoKv[key] = previous
      return false
    }
  }

  // utools.db
  get(id) {
    if (!validateId(id)) return null
    return Object.hasOwn(this.state.docs, id) ? structuredClone(this.state.docs[id]) : null
  }

  put(doc) {
    if (!doc || typeof doc !== 'object' || !validateId(doc._id)) {
      return { id: doc?._id || '', ok: false, error: true, name: 'invalid_doc', message: '文档必须包含有效的 _id' }
    }
    const existing = Object.hasOwn(this.state.docs, doc._id) ? this.state.docs[doc._id] : null
    if (existing && doc._rev !== existing._rev) {
      return { id: doc._id, ok: false, error: true, name: 'conflict', message: '文档版本冲突 (_rev 不匹配)' }
    }
    const rev = nextRevision(existing?._rev)
    const nextDoc = { ...structuredClone(doc), _rev: rev }
    this.state.docs[doc._id] = nextDoc
    try {
      this._save()
      return { id: doc._id, ok: true, rev }
    } catch (error) {
      if (existing) this.state.docs[doc._id] = existing
      else delete this.state.docs[doc._id]
      return { id: doc._id, ok: false, error: true, name: 'quota_exceeded', message: error.message }
    }
  }

  bulkDocs(docs) {
    if (!Array.isArray(docs)) {
      return { ok: false, error: true, name: 'invalid_arg', message: 'docs 必须是数组' }
    }
    return docs.map(doc => {
      if (doc && doc._deleted) return this.remove(doc)
      return this.put(doc)
    })
  }

  remove(docOrId) {
    const id = typeof docOrId === 'string' ? docOrId : docOrId?._id
    if (!validateId(id)) {
      return { id: id || '', ok: false, error: true, name: 'invalid_id', message: '缺少有效的文档 _id' }
    }
    const existing = Object.hasOwn(this.state.docs, id) ? this.state.docs[id] : null
    const existingAtt = Object.hasOwn(this.state.attachments, id) ? this.state.attachments[id] : null
    if (!existing && !existingAtt) {
      return { id, ok: false, error: true, name: 'not_found', message: '文档不存在' }
    }
    if (existing && typeof docOrId === 'object' && docOrId._rev && docOrId._rev !== existing._rev) {
      return { id, ok: false, error: true, name: 'conflict', message: '文档版本冲突 (_rev 不匹配)' }
    }
    if (existing) delete this.state.docs[id]
    if (existingAtt) {
      try { fs.rmSync(path.join(this.attachDir, existingAtt.file), { force: true }) } catch { /* ignore */ }
      delete this.state.attachments[id]
    }
    this._save()
    return { id, ok: true, rev: nextRevision(existing?._rev || existingAtt?.rev) }
  }

  allDocs(key) {
    const docs = Object.values(this.state.docs)
    if (Array.isArray(key)) {
      const set = new Set(key.filter(validateId))
      return docs.filter(doc => set.has(doc._id)).map(doc => structuredClone(doc))
    }
    if (typeof key === 'string' && key.length > 0) {
      return docs.filter(doc => doc._id.startsWith(key)).map(doc => structuredClone(doc))
    }
    return docs.map(doc => structuredClone(doc))
  }

  // Attachments: postAttachment / getAttachment / getAttachmentType
  postAttachment(docId, attachment, type) {
    if (!validateId(docId)) {
      return { id: docId || '', ok: false, error: true, name: 'invalid_id', message: '无效的附件 ID' }
    }
    const buf = Buffer.isBuffer(attachment)
      ? attachment
      : attachment instanceof Uint8Array
        ? Buffer.from(attachment)
        : typeof attachment === 'string'
          ? Buffer.from(attachment, 'utf8')
          : null
    if (!buf || buf.length > MAX_ATTACHMENT_BYTES) {
      return { id: docId, ok: false, error: true, name: 'invalid_attachment', message: '附件无效或超过 10 MB 上限' }
    }
    fs.mkdirSync(this.attachDir, { recursive: true })
    const fileName = `${createHash('sha256').update(docId).digest('hex')}.bin`
    const filePath = path.join(this.attachDir, fileName)
    fs.writeFileSync(filePath, buf, { mode: 0o600 })
    const existing = this.state.attachments[docId]
    const rev = nextRevision(existing?.rev)
    this.state.attachments[docId] = {
      file: fileName,
      type: typeof type === 'string' && type.trim() ? type.trim() : 'application/octet-stream',
      size: buf.length,
      rev
    }
    this._save()
    return { id: docId, ok: true, rev }
  }

  getAttachment(docId) {
    if (!validateId(docId) || !Object.hasOwn(this.state.attachments, docId)) return null
    const meta = this.state.attachments[docId]
    const filePath = path.join(this.attachDir, meta.file)
    if (!fs.existsSync(filePath)) return null
    return new Uint8Array(fs.readFileSync(filePath))
  }

  getAttachmentType(docId) {
    if (!validateId(docId) || !Object.hasOwn(this.state.attachments, docId)) return null
    return this.state.attachments[docId].type || null
  }

  getStats() {
    let bytes = 0
    try {
      if (fs.existsSync(this.filePath)) bytes += fs.statSync(this.filePath).size
    } catch { /* ignore */ }
    for (const meta of Object.values(this.state.attachments)) {
      bytes += Number(meta?.size || 0)
    }
    return {
      pluginId: this.pluginId,
      docCount: Object.keys(this.state.docs).length,
      kvCount: Object.keys(this.state.kv).length + Object.keys(this.state.cryptoKv).length,
      attachmentCount: Object.keys(this.state.attachments).length,
      bytes
    }
  }

  clearAll() {
    this.state = { docs: {}, kv: {}, cryptoKv: {}, attachments: {} }
    try { fs.rmSync(this.filePath, { force: true }) } catch { /* ignore */ }
    try { fs.rmSync(this.attachDir, { recursive: true, force: true }) } catch { /* ignore */ }
    return true
  }
}

module.exports = { PluginDatabase }
