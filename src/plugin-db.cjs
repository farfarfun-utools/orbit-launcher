'use strict'

const fs = require('node:fs')
const path = require('node:path')

const MAX_DB_BYTES = 4 * 1024 * 1024
const MAX_KEY_LENGTH = 256

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const payload = JSON.stringify(data)
  if (Buffer.byteLength(payload, 'utf8') > MAX_DB_BYTES) {
    throw new Error('插件存储空间超过 4 MB 上限')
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
    if (!/^[a-f0-9]{8,64}$/i.test(pluginId)) {
      throw new Error('无效的插件存储标识')
    }
    this.filePath = path.join(baseDir, `${pluginId}.json`)
    this.state = { docs: {}, kv: {} }
    this._load()
  }

  _load() {
    if (!fs.existsSync(this.filePath)) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        if (parsed.docs && typeof parsed.docs === 'object') this.state.docs = parsed.docs
        if (parsed.kv && typeof parsed.kv === 'object') this.state.kv = parsed.kv
      }
    } catch {
      this.state = { docs: {}, kv: {} }
    }
  }

  _save() {
    atomicWriteJson(this.filePath, this.state)
  }

  // utools.dbStorage compatible API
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
    if (!Object.hasOwn(this.state.kv, key)) return true
    delete this.state.kv[key]
    this._save()
    return true
  }

  // utools.db compatible API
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

  remove(docOrId) {
    const id = typeof docOrId === 'string' ? docOrId : docOrId?._id
    if (!validateId(id)) {
      return { id: id || '', ok: false, error: true, name: 'invalid_id', message: '缺少有效的文档 _id' }
    }
    const existing = Object.hasOwn(this.state.docs, id) ? this.state.docs[id] : null
    if (!existing) {
      return { id, ok: false, error: true, name: 'not_found', message: '文档不存在' }
    }
    if (typeof docOrId === 'object' && docOrId._rev && docOrId._rev !== existing._rev) {
      return { id, ok: false, error: true, name: 'conflict', message: '文档版本冲突 (_rev 不匹配)' }
    }
    delete this.state.docs[id]
    this._save()
    return { id, ok: true, rev: nextRevision(existing._rev) }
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
}

module.exports = { PluginDatabase }
