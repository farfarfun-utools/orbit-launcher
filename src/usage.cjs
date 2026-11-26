'use strict'

const fs = require('node:fs')
const path = require('node:path')

const MAX_ENTRIES = 500
const DEFAULT_PREFS = Object.freeze({
  theme: 'system',              // 'system' | 'light' | 'dark'
  hotkey: 'Alt+Space',          // global main launcher toggle shortcut
  superPanelEnabled: true,
  superPanelHotkey: 'Alt+Q',    // global Super Panel trigger shortcut
  hideOnBlur: true,
  clipboardAutoStart: true,
  keepPluginsAlive: true,       // keep closed plugins warm in background until `clear`
  placeholder: 'Hi, Orbit',
  acrylic: true,                // uTools 8.0 macOS vibrancy / Windows 11 acrylic glass
  mcpEnabled: false,            // uTools 8.0 local MCP Server for AI Agents
  mcpPort: 33128,
  floatBallEnabled: false,      // uTools 8.0.2 desktop floating ball
  floatBallPos: null,
  floatBallHiddenUntil: 0,      // timestamp for 30-min temporary hide auto-restore
  autoPasteSeconds: 0,          // 0 = off, 3 / 5 / 10 / -1 (always)
  launchAtLogin: false
})

class UsageStore {
  constructor(filePath) {
    this.filePath = filePath
    this.data = {
      usage: {},
      pinnedIds: [],
      superPanelPins: [],
      disabledPlugins: [],
      noKeepAlivePlugins: [],
      autoDetachPlugins: [],
      detachSizes: {},
      inputHistory: [],
      shortcuts: [],            // [{ id, accelerator, targetId, label, enabled }]
      localOpen: [],            // [{ id, name, target, keywords, isUrl }]
      schedules: [],            // [{ id, name, pluginId, targetId, cron, intervalMinutes, payload, enabled, lastRunAt, lastStatus, runCount }]
      aiModels: [],             // [{ id, label, description, baseUrl, apiKey, model }]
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
        if (Array.isArray(parsed.superPanelPins)) {
          this.data.superPanelPins = parsed.superPanelPins.filter(id => typeof id === 'string')
        }
        if (Array.isArray(parsed.disabledPlugins)) {
          this.data.disabledPlugins = parsed.disabledPlugins.filter(id => typeof id === 'string')
        }
        if (Array.isArray(parsed.noKeepAlivePlugins)) {
          this.data.noKeepAlivePlugins = parsed.noKeepAlivePlugins.filter(id => typeof id === 'string')
        }
        if (Array.isArray(parsed.autoDetachPlugins)) {
          this.data.autoDetachPlugins = parsed.autoDetachPlugins.filter(id => typeof id === 'string')
        }
        if (parsed.detachSizes && typeof parsed.detachSizes === 'object') {
          this.data.detachSizes = parsed.detachSizes
        }
        if (Array.isArray(parsed.inputHistory)) {
          this.data.inputHistory = parsed.inputHistory.filter(s => typeof s === 'string' && s.trim()).slice(0, 30)
        }
        if (Array.isArray(parsed.shortcuts)) {
          this.data.shortcuts = parsed.shortcuts.filter(s => (
            s && typeof s.id === 'string' && typeof s.accelerator === 'string' && typeof s.targetId === 'string'
          ))
        }
        if (Array.isArray(parsed.localOpen)) {
          this.data.localOpen = parsed.localOpen.filter(item => (
            item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.target === 'string'
          ))
        }
        if (Array.isArray(parsed.schedules)) {
          this.data.schedules = parsed.schedules.filter(item => (
            item && typeof item.id === 'string' && typeof item.name === 'string'
          ))
        }
        if (Array.isArray(parsed.aiModels)) {
          this.data.aiModels = parsed.aiModels.filter(item => (
            item && typeof item.id === 'string' && typeof item.baseUrl === 'string' && typeof item.model === 'string'
          ))
        }
        if (parsed.prefs && typeof parsed.prefs === 'object') {
          this.data.prefs = { ...DEFAULT_PREFS, ...parsed.prefs }
        }
      }
    } catch {
      this.data = {
        usage: {},
        pinnedIds: [],
        superPanelPins: [],
        disabledPlugins: [],
        noKeepAlivePlugins: [],
        shortcuts: [],
        localOpen: [],
        schedules: [],
        aiModels: [],
        prefs: { ...DEFAULT_PREFS }
      }
    }
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.tmp.${process.pid}`
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
      fs.renameSync(tmp, this.filePath)
    } catch {
      // ignore disk errors for non-critical state
    }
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
    this._save()
  }

  clearUsage() {
    this.data.usage = {}
    this._save()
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
    this._save()
    return pinned
  }

  reorderPinnedIds(sourceId, targetId) {
    if (typeof sourceId !== 'string' || typeof targetId !== 'string' || sourceId === targetId) return false
    const from = this.data.pinnedIds.indexOf(sourceId)
    const to = this.data.pinnedIds.indexOf(targetId)
    if (from === -1 || to === -1) return false
    const [moved] = this.data.pinnedIds.splice(from, 1)
    this.data.pinnedIds.splice(to, 0, moved)
    this._save()
    return true
  }

  getSuperPanelPins() {
    return [...this.data.superPanelPins]
  }

  toggleSuperPanelPin(id) {
    if (typeof id !== 'string' || !id) return false
    const idx = this.data.superPanelPins.indexOf(id)
    let pinned
    if (idx !== -1) {
      this.data.superPanelPins.splice(idx, 1)
      pinned = false
    } else {
      this.data.superPanelPins.push(id)
      pinned = true
    }
    this._save()
    return pinned
  }

  getDisabledPlugins() {
    return [...this.data.disabledPlugins]
  }

  setPluginDisabled(pluginId, disabled) {
    if (typeof pluginId !== 'string' || !pluginId) return false
    const set = new Set(this.data.disabledPlugins)
    if (disabled) set.add(pluginId)
    else set.delete(pluginId)
    this.data.disabledPlugins = [...set]
    this._save()
    return set.has(pluginId)
  }

  getNoKeepAlivePlugins() {
    return [...this.data.noKeepAlivePlugins]
  }

  setPluginNoKeepAlive(pluginId, noKeepAlive) {
    if (typeof pluginId !== 'string' || !pluginId) return false
    const set = new Set(this.data.noKeepAlivePlugins)
    if (noKeepAlive) set.add(pluginId)
    else set.delete(pluginId)
    this.data.noKeepAlivePlugins = [...set]
    this._save()
    return set.has(pluginId)
  }

  getAutoDetachPlugins() {
    return [...this.data.autoDetachPlugins]
  }

  setPluginAutoDetach(pluginId, enabled) {
    if (typeof pluginId !== 'string' || !pluginId) return false
    const set = new Set(this.data.autoDetachPlugins)
    if (enabled) set.add(pluginId)
    else set.delete(pluginId)
    this.data.autoDetachPlugins = [...set]
    this._save()
    return set.has(pluginId)
  }

  getDetachSize(pluginId) {
    const rec = this.data.detachSizes?.[pluginId]
    if (!rec || !Number.isFinite(rec.width) || !Number.isFinite(rec.height)) return null
    return { width: rec.width, height: rec.height, zoom: Number.isFinite(rec.zoom) ? rec.zoom : 1 }
  }

  setDetachSize(pluginId, patch) {
    if (typeof pluginId !== 'string' || !pluginId || !patch || typeof patch !== 'object') return
    const prev = this.data.detachSizes[pluginId] || {}
    this.data.detachSizes[pluginId] = { ...prev, ...patch }
    this._save()
  }

  getInputHistory() {
    return [...this.data.inputHistory]
  }

  recordInputHistory(text) {
    if (typeof text !== 'string') return
    const clean = text.trim()
    if (!clean || clean.length > 200) return
    this.data.inputHistory = [clean, ...this.data.inputHistory.filter(s => s !== clean)].slice(0, 30)
    this._save()
  }

  getShortcuts() {
    return this.data.shortcuts.map(s => ({ ...s }))
  }

  upsertShortcut(entry) {
    if (!entry || typeof entry.accelerator !== 'string' || typeof entry.targetId !== 'string') return null
    const accel = entry.accelerator.trim()
    const targetId = entry.targetId.trim()
    if (!accel || !targetId) return null
    const id = entry.id || `sc:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 6)}`
    const record = {
      id,
      accelerator: accel,
      targetId,
      label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : targetId,
      enabled: entry.enabled !== false
    }
    const idx = this.data.shortcuts.findIndex(s => s.id === id)
    if (idx !== -1) this.data.shortcuts[idx] = record
    else this.data.shortcuts.push(record)
    this._save()
    return record
  }

  removeShortcut(id) {
    const before = this.data.shortcuts.length
    this.data.shortcuts = this.data.shortcuts.filter(s => s.id !== id)
    if (this.data.shortcuts.length !== before) {
      this._save()
      return true
    }
    return false
  }

  getLocalOpen() {
    return this.data.localOpen.map(item => ({ ...item, keywords: [...(item.keywords || [])] }))
  }

  addLocalOpen({ name, target, keywords = [], isUrl = false }) {
    if (typeof target !== 'string' || !target.trim()) return null
    const cleanTarget = target.trim()
    const existing = this.data.localOpen.find(i => i.target === cleanTarget)
    const cleanName = typeof name === 'string' && name.trim() ? name.trim() : path.basename(cleanTarget) || cleanTarget
    const cleanKeywords = Array.isArray(keywords)
      ? keywords.filter(k => typeof k === 'string' && k.trim()).map(k => k.trim())
      : typeof keywords === 'string'
        ? keywords.split(/[,，\s]+/).map(k => k.trim()).filter(Boolean)
        : []
    if (existing) {
      existing.name = cleanName
      existing.keywords = cleanKeywords
      existing.isUrl = Boolean(isUrl)
      this._save()
      return { ...existing }
    }
    const item = {
      id: `localopen:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      target: cleanTarget,
      keywords: cleanKeywords,
      isUrl: Boolean(isUrl)
    }
    this.data.localOpen.push(item)
    this._save()
    return { ...item }
  }

  removeLocalOpen(id) {
    const before = this.data.localOpen.length
    this.data.localOpen = this.data.localOpen.filter(item => item.id !== id)
    if (this.data.localOpen.length !== before) {
      this._save()
      return true
    }
    return false
  }

  getSchedules(pluginId = null) {
    const list = pluginId
      ? this.data.schedules.filter(s => s.pluginId === pluginId)
      : this.data.schedules
    return list.map(s => ({ ...s }))
  }

  upsertSchedule(task) {
    if (!task || typeof task.name !== 'string' || !task.name.trim()) return null
    const id = task.id || `sch:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 6)}`
    const idx = this.data.schedules.findIndex(s => s.id === id)
    const prev = idx !== -1 ? this.data.schedules[idx] : {}
    const record = {
      id,
      name: task.name.trim(),
      pluginId: typeof task.pluginId === 'string' ? task.pluginId : (prev.pluginId || ''),
      targetId: typeof task.targetId === 'string' ? task.targetId : (prev.targetId || ''),
      cron: typeof task.cron === 'string' ? task.cron.trim() : (prev.cron || ''),
      intervalMinutes: Number.isFinite(Number(task.intervalMinutes)) && Number(task.intervalMinutes) > 0
        ? Number(task.intervalMinutes)
        : (prev.intervalMinutes || 0),
      payload: task.payload !== undefined ? task.payload : (prev.payload ?? ''),
      enabled: task.enabled !== false,
      lastRunAt: prev.lastRunAt || 0,
      lastStatus: prev.lastStatus || '',
      runCount: prev.runCount || 0
    }
    if (!record.cron && !record.intervalMinutes) return null
    if (idx !== -1) this.data.schedules[idx] = record
    else this.data.schedules.push(record)
    this._save()
    return { ...record }
  }

  updateScheduleRun(id, patch) {
    const item = this.data.schedules.find(s => s.id === id)
    if (!item || !patch) return false
    Object.assign(item, patch)
    this._save()
    return true
  }

  removeSchedule(id) {
    const before = this.data.schedules.length
    this.data.schedules = this.data.schedules.filter(s => s.id !== id)
    if (this.data.schedules.length !== before) {
      this._save()
      return true
    }
    return false
  }

  getAiModels() {
    return this.data.aiModels.map(m => ({ ...m }))
  }

  upsertAiModel(entry) {
    if (!entry || typeof entry.baseUrl !== 'string' || typeof entry.model !== 'string') return null
    const baseUrl = entry.baseUrl.trim()
    const model = entry.model.trim()
    if (!baseUrl || !model) return null
    const id = entry.id || `ai:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 6)}`
    const record = {
      id,
      label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : model,
      description: typeof entry.description === 'string' ? entry.description.trim() : baseUrl,
      baseUrl,
      apiKey: typeof entry.apiKey === 'string' ? entry.apiKey.trim() : '',
      model
    }
    const idx = this.data.aiModels.findIndex(m => m.id === id)
    if (idx !== -1) this.data.aiModels[idx] = record
    else this.data.aiModels.push(record)
    this._save()
    return { ...record }
  }

  removeAiModel(id) {
    const before = this.data.aiModels.length
    this.data.aiModels = this.data.aiModels.filter(m => m.id !== id)
    if (this.data.aiModels.length !== before) {
      this._save()
      return true
    }
    return false
  }

  getPrefs() {
    return { ...this.data.prefs }
  }

  setPref(key, value) {
    this.data.prefs[key] = value
    this._save()
  }

  updatePrefs(patch) {
    if (!patch || typeof patch !== 'object') return this.getPrefs()
    this.data.prefs = { ...this.data.prefs, ...patch }
    this._save()
    return this.getPrefs()
  }
}

module.exports = { DEFAULT_PREFS, UsageStore }
