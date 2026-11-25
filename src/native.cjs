'use strict'

const fs = require('node:fs')
const path = require('node:path')

let addon = null
let loadError = null
let loadedPath = null

function candidatePaths() {
  const filename = `orbit-native.${process.platform}-${process.arch}.node`
  const devPath = path.join(__dirname, '..', 'native', filename)
  const unpackedPath = devPath.includes('app.asar')
    ? devPath.replace('app.asar', 'app.asar.unpacked')
    : null
  return [unpackedPath, devPath].filter(Boolean)
}

for (const candidate of candidatePaths()) {
  if (!fs.existsSync(candidate)) continue
  try {
    addon = require(candidate)
    loadedPath = candidate
    break
  } catch (error) {
    loadError = error
  }
}

const available = Boolean(addon)

function info() {
  if (addon && typeof addon.nativeInfo === 'function') {
    return {
      available: true,
      loadedPath,
      ...addon.nativeInfo()
    }
  }
  return {
    available: false,
    loadedPath: null,
    engine: 'js-fallback',
    version: '0.0.0',
    platform: process.platform,
    arch: process.arch,
    features: [],
    error: loadError ? loadError.message : null
  }
}

function pinyinKeys(text) {
  if (addon && typeof addon.pinyinKeys === 'function' && typeof text === 'string') {
    return addon.pinyinKeys(text)
  }
  const lower = String(text || '').toLocaleLowerCase()
  return { full: lower, initials: lower }
}

function matchTextWithPinyin(target, term) {
  if (!addon || typeof addon.matchTextWithPinyin !== 'function') return null
  if (typeof target !== 'string' || typeof term !== 'string' || !target || !term) return null
  const res = addon.matchTextWithPinyin(target, term)
  if (!res || !res.matched) return null
  return { score: res.score, ranges: res.ranges || [] }
}

function simulatePaste() {
  if (!addon || typeof addon.simulatePaste !== 'function') return false
  try {
    return Boolean(addon.simulatePaste())
  } catch {
    return false
  }
}

function simulateKeyboardTap(key, modifiers = []) {
  if (!addon || typeof addon.simulateKeyboardTap !== 'function' || typeof key !== 'string' || !key) {
    return false
  }
  const mods = Array.isArray(modifiers) ? modifiers.filter(m => typeof m === 'string') : []
  try {
    return Boolean(addon.simulateKeyboardTap(key, mods))
  } catch {
    return false
  }
}

function simulateMouseMove(x, y) {
  if (!addon || typeof addon.simulateMouseMove !== 'function') return false
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false
  try {
    return Boolean(addon.simulateMouseMove(Math.round(x), Math.round(y)))
  } catch {
    return false
  }
}

function simulateMouseClick(x, y, button = 'left', clicks = 1) {
  if (!addon || typeof addon.simulateMouseClick !== 'function') return false
  const px = Number.isFinite(x) ? Math.round(x) : null
  const py = Number.isFinite(y) ? Math.round(y) : null
  try {
    return Boolean(addon.simulateMouseClick(px, py, String(button || 'left'), Math.max(1, Math.min(3, Math.round(clicks || 1)))))
  } catch {
    return false
  }
}

function getActiveWindowInfo() {
  if (!addon || typeof addon.getActiveWindowInfo !== 'function') {
    return { app: '', title: '' }
  }
  try {
    return addon.getActiveWindowInfo() || { app: '', title: '' }
  } catch {
    return { app: '', title: '' }
  }
}

function readCurrentFolderPath() {
  if (!addon || typeof addon.readCurrentFolderPath !== 'function') return ''
  try {
    return addon.readCurrentFolderPath() || ''
  } catch {
    return ''
  }
}

function readCurrentBrowserUrl() {
  if (!addon || typeof addon.readCurrentBrowserUrl !== 'function') return ''
  try {
    return addon.readCurrentBrowserUrl() || ''
  } catch {
    return ''
  }
}

function extractAppIconPng(appPath, outPngPath) {
  if (!addon || typeof addon.extractAppIconPng !== 'function') return false
  if (typeof appPath !== 'string' || typeof outPngPath !== 'string' || !appPath || !outPngPath) return false
  try {
    return Boolean(addon.extractAppIconPng(appPath, outPngPath))
  } catch {
    return false
  }
}

module.exports = {
  available,
  extractAppIconPng,
  getActiveWindowInfo,
  info,
  matchTextWithPinyin,
  pinyinKeys,
  readCurrentBrowserUrl,
  readCurrentFolderPath,
  simulateKeyboardTap,
  simulateMouseClick,
  simulateMouseMove,
  simulatePaste
}
