'use strict'

const fs = require('node:fs')
const path = require('node:path')

const MAX_ENTRIES = 500
const DEFAULT_PREFS = Object.freeze({
  theme: 'system',          // 'system' | 'light' | 'dark'
  hotkey: 'Alt+Space',      // global toggle shortcut
  hideOnBlur: true,
  clipboardAutoStart: true
})

class UsageStore {
  constructor(filePath) {
    this.filePath = filePath
    this.data = {
      usage: {},
      pinnedIds: [],
      prefs: { ...DEFAULT_PREFS }
    }
    this._load()
  }

  _load() {
    if (!fs.existsSync(this.filePath)) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        if (parsed.usage && typeof parsed.usage === 'object') {
          this.data.usage = parsed.usage
        }
        if (Array.isArray(parsed.pinnedIds)) {
          this.data.pinnedIds = parsed.pinnedIds.filter(id => typeof id === 'string')
        }
        if (parsed.prefs && typeof parsed.prefs === 'object') {
          this.data.prefs = { ...DEFAULT_PREFS, ...parsed.prefs }
        }
      }
    } catch {
      this.data = { usage: {}, pinnedIds: [], prefs: { ...DEFAULT_PREFS } }
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp.${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.filePath)
  }

  record(id, now = Date.now()) {
    if (typeof id !== 'string' || !id) return
    const current = this.data.usage[id] || { count: 0, lastUsed: 0 }
    this.data.usage[id] = { count: current.count + 1, lastUsed: now }
    const keys = Object.keys(this.data.usage)
    if (keys.length > MAX_ENTRIES) {
      keys
        .sort((a, b) => (this.data.usage[a].lastUsed || 0) - (this.data.usage[b].lastUsed || 0))
        .slice(0, keys.length - MAX_ENTRIES)
        .forEach(oldKey => delete this.data.usage[oldKey])
    }
    try {
      this._save()
    } catch {
      // ignore disk errors for non-critical frecency stats
    }
  }

  getUsage() {
    return { ...this.data.usage }
  }

  getPinnedIds() {
    return [...this.data.pinnedIds]
  }

  togglePinnedId(id) {
    if (typeof id !== 'string' || !id) return false
    const idx = this.data.pinnedIds.indexOf(id)
    let pinned
    if (idx !== -1) {
      this.data.pinnedIds.splice(idx, 1)
      pinned = false
    } else {
      this.data.pinnedIds.push(id)
      pinned = true
    }
    try {
      this._save()
    } catch {
      // ignore
    }
    return pinned
  }

  getPrefs() {
    return { ...this.data.prefs }
  }

  setPref(key, value) {
    this.data.prefs[key] = value
    try {
      this._save()
    } catch {
      // ignore
    }
  }

  updatePrefs(patch) {
    if (!patch || typeof patch !== 'object') return this.getPrefs()
    this.data.prefs = { ...this.data.prefs, ...patch }
    try {
      this._save()
    } catch {
      // ignore
    }
    return this.getPrefs()
  }
}

module.exports = { DEFAULT_PREFS, UsageStore }
