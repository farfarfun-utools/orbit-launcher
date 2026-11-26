'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { readPlugin } = require('../src/catalog.cjs')
const { filterAndRankEntries, matchWindowCondition } = require('../src/search.cjs')
const { UsageStore } = require('../src/usage.cjs')

test('catalog parses template (preload-only) plugins, development.main, and window matchers', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-tpl-plugin-'))
  try {
    fs.writeFileSync(path.join(tmpDir, 'preload.js'), 'window.exports = { demo: { mode: "list", args: { enter() {} } } }\n')
    fs.writeFileSync(path.join(tmpDir, 'plugin.json'), JSON.stringify({
      pluginName: '模板插件测试',
      version: '1.0.0',
      preload: 'preload.js',
      development: { main: 'http://127.0.0.1:5173' },
      features: [
        {
          code: 'demo',
          explain: '测试列表模板',
          mainPush: true,
          cmds: [
            '模板测试',
            {
              type: 'window',
              label: 'VS Code 快捷动作',
              match: { app: ['Code.app', 'code.exe'], title: '/\\.ts$/' }
            }
          ]
        }
      ]
    }))

    const plugin = readPlugin(path.join(tmpDir, 'plugin.json'))
    assert.equal(plugin.devMain, 'http://127.0.0.1:5173')
    assert.equal(plugin.isTemplate, false) // devMain overrides template mode
    assert.equal(plugin.features[0].mainPush, true)
    assert.equal(plugin.features[0].matchers[0].type, 'window')
    assert.deepEqual(plugin.features[0].matchers[0].app, ['code.app', 'code.exe'])

    // Without development.main -> pure template plugin
    fs.writeFileSync(path.join(tmpDir, 'plugin.json'), JSON.stringify({
      pluginName: '纯模板插件',
      preload: 'preload.js',
      features: [{ code: 'demo', cmds: ['纯模板'] }]
    }))
    const pureTpl = readPlugin(path.join(tmpDir, 'plugin.json'))
    assert.equal(pureTpl.main, null)
    assert.equal(pureTpl.isTemplate, true)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('window matchers match active OS app and window title regex accurately', () => {
  const matcher = {
    id: 'matcher:vscode:ts',
    pluginName: '代码助手',
    label: '格式化 TS',
    matchType: 'window',
    app: ['code.app', 'code.exe'],
    title: '/\\.ts$/'
  }
  assert.equal(matchWindowCondition(matcher, { app: 'Code', title: 'index.ts' }), true)
  assert.equal(matchWindowCondition(matcher, { app: 'Code', title: 'readme.md' }), false)
  assert.equal(matchWindowCondition(matcher, { app: 'Safari', title: 'index.ts' }), false)

  const hits = filterAndRankEntries({
    entries: [],
    matchers: [matcher],
    query: '',
    activeWindow: { app: 'Visual Studio Code', title: 'app.ts' }
  })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].matchType, 'window')
  assert.equal(hits[0].label, '格式化 TS')
})

test('UsageStore persists autoDetachPlugins, detachSizes, and inputHistory', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-v8-usage-'))
  try {
    const file = path.join(tmpDir, 'state.json')
    const store = new UsageStore(file)
    assert.equal(store.setPluginAutoDetach('plug1', true), true)
    store.setDetachSize('plug1', { width: 960, height: 680, zoom: 1.1 })
    store.recordInputHistory('json 格式化')
    store.recordInputHistory('剪贴板')
    store.recordInputHistory('json 格式化') // deduplicates & moves to front

    const reloaded = new UsageStore(file)
    assert.deepEqual(reloaded.getAutoDetachPlugins(), ['plug1'])
    assert.deepEqual(reloaded.getDetachSize('plug1'), { width: 960, height: 680, zoom: 1.1 })
    assert.deepEqual(reloaded.getInputHistory(), ['json 格式化', '剪贴板'])

    reloaded.togglePinnedId('a')
    reloaded.togglePinnedId('b')
    reloaded.togglePinnedId('c')
    assert.equal(reloaded.reorderPinnedIds('c', 'a'), true)
    assert.deepEqual(reloaded.getPinnedIds(), ['c', 'a', 'b'])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
