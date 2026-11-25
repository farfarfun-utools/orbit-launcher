'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { PluginDatabase } = require('../src/plugin-db.cjs')
const { buildSuperPanelPayload } = require('../src/superpanel.cjs')
const { UsageStore } = require('../src/usage.cjs')

test('UsageStore manages Super Panel pins, disabled plugins, shortcuts, and Local Open items', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-usage-v5-'))
  try {
    const file = path.join(tmpDir, 'state.json')
    const store = new UsageStore(file)

    assert.equal(store.toggleSuperPanelPin('plugin:abc:main'), true)
    assert.deepEqual(store.getSuperPanelPins(), ['plugin:abc:main'])
    assert.equal(store.toggleSuperPanelPin('plugin:abc:main'), false)
    assert.deepEqual(store.getSuperPanelPins(), [])

    assert.equal(store.setPluginDisabled('p1', true), true)
    assert.deepEqual(store.getDisabledPlugins(), ['p1'])
    assert.equal(store.setPluginNoKeepAlive('p1', true), true)
    assert.deepEqual(store.getNoKeepAlivePlugins(), ['p1'])

    const sc = store.upsertShortcut({ accelerator: 'Alt+C', targetId: 'plugin:clip:main', label: '剪贴板' })
    assert.ok(sc.id)
    assert.equal(store.getShortcuts().length, 1)

    const lo = store.addLocalOpen({ name: '项目文档', target: '/tmp/docs', keywords: 'doc,wd', isUrl: false })
    assert.equal(lo.name, '项目文档')
    assert.deepEqual(lo.keywords, ['doc', 'wd'])

    // Reload from disk to verify persistence
    const reloaded = new UsageStore(file)
    assert.deepEqual(reloaded.getDisabledPlugins(), ['p1'])
    assert.equal(reloaded.getShortcuts()[0].accelerator, 'Alt+C')
    assert.equal(reloaded.getLocalOpen()[0].target, '/tmp/docs')

    assert.equal(reloaded.removeShortcut(sc.id), true)
    assert.equal(reloaded.removeLocalOpen(lo.id), true)
    reloaded.record('plugin:clip:main')
    assert.equal(Object.keys(reloaded.getUsage()).length, 1)
    reloaded.clearUsage()
    assert.equal(Object.keys(reloaded.getUsage()).length, 0)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('PluginDatabase exposes getStats and clearAll', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-db-v5-'))
  try {
    const db = new PluginDatabase(tmpDir, 'plugin_stats_test')
    db.put({ _id: 'doc1', text: 'hello' })
    db.setItem('theme', 'dark')
    db.postAttachment('att1', Buffer.from('abc123'), 'text/plain')

    const stats = db.getStats()
    assert.equal(stats.docCount, 1)
    assert.equal(stats.kvCount, 1)
    assert.equal(stats.attachmentCount, 1)
    assert.ok(stats.bytes > 0)

    db.clearAll()
    const empty = db.getStats()
    assert.equal(empty.docCount, 0)
    assert.equal(empty.kvCount, 0)
    assert.equal(empty.attachmentCount, 0)
    assert.equal(empty.bytes, 0)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('buildSuperPanelPayload generates context-aware matchers, math, URL, file, and pinned sections', () => {
  const entries = [
    { id: 'native:clear', type: 'action', icon: 'clear', label: 'clear', hint: '清理后台' },
    { id: 'plugin:json:main', type: 'plugin', icon: 'plugin', label: 'JSON工坊', hint: 'JSON 格式化' }
  ]
  const matchers = [
    {
      id: 'matcher:json:regex',
      pluginName: 'JSON工坊',
      label: '格式化 JSON',
      matchType: 'regex',
      match: '/^\\s*\\{/',
      minLength: 2,
      maxLength: 10000
    },
    {
      id: 'matcher:files:img',
      pluginName: '图片工具',
      label: '压缩图片',
      matchType: 'files',
      fileType: 'file',
      extensions: ['png', 'jpg'],
      minLength: 1,
      maxLength: 20
    }
  ]

  // Text math + URL + pinned
  const mathPanel = buildSuperPanelPayload({
    dark: true,
    context: { type: 'text', data: '12 * 8 + 4' },
    entries,
    matchers,
    pinnedIds: ['native:clear']
  })
  assert.equal(mathPanel.dark, true)
  const quickSec = mathPanel.sections.find(s => s.title === '上下文快捷操作')
  assert.ok(quickSec.items.some(i => i.label === '= 100'))
  const pinSec = mathPanel.sections.find(s => s.title === '已固定到超级面板')
  assert.equal(pinSec.items[0].id, 'native:clear')

  // JSON text triggers regex matcher
  const jsonPanel = buildSuperPanelPayload({
    dark: false,
    context: { type: 'text', data: '{"a":1}' },
    entries,
    matchers
  })
  assert.equal(jsonPanel.sections[0].title, '匹配插件')
  assert.equal(jsonPanel.sections[0].items[0].id, 'matcher:json:regex')

  // Files trigger files matcher + add-localopen + reveal + copy-path
  const filePanel = buildSuperPanelPayload({
    dark: false,
    context: {
      type: 'files',
      data: [{ isFile: true, isDirectory: false, name: 'photo.png', path: '/tmp/photo.png' }]
    },
    entries,
    matchers
  })
  assert.equal(filePanel.sections[0].items[0].id, 'matcher:files:img')
  const fileQuick = filePanel.sections.find(s => s.title === '上下文快捷操作')
  assert.ok(fileQuick.items.some(i => i.kind === 'add-localopen'))
  assert.ok(fileQuick.items.some(i => i.kind === 'reveal-path'))
})
