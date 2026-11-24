const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { desktopEntry, pluginFile, readPlugin, webURL } = require('../src/catalog.cjs')

test('loads the bundled plugin and preserves command aliases', () => {
  const plugin = readPlugin(path.join(__dirname, '../examples/quick-notes/plugin.json'))
  assert.deepEqual(plugin.features[0], { code: 'notes', label: '便笺', commands: ['便笺', 'notes'] })
  assert.equal(path.basename(plugin.preload), 'bridge.js')
})

test('rejects relative traversal and symlinks outside a plugin', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-plugin-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const root = path.join(directory, 'plugin')
  fs.mkdirSync(root)
  const external = path.join(directory, 'other.html')
  fs.writeFileSync(external, 'outside')
  fs.symlinkSync(external, path.join(root, 'link.html'))
  assert.throws(() => pluginFile(root, '../other.html'), /插件目录/)
  assert.throws(() => pluginFile(root, 'link.html'), /插件目录/)
  assert.throws(() => pluginFile(root, external), /相对路径/)
})

test('indexes localized applications and skips hidden entries', () => {
  const data = '[Desktop Entry]\nType=Application\nName=Notes\nName[zh]=便笺\nExec=notes %U\nKeywords=note;text;\n[Desktop Action Other]\nName=Other'
  assert.deepEqual(desktopEntry(data, ['zh_CN', 'zh']), { name: '便笺', keywords: ['Notes', 'note;text;'] })
  assert.equal(desktopEntry(data.replace('Exec=', 'Hidden=true\nExec='), ['zh']), null)
})

test('launches only HTTP(S) URLs without credentials', () => {
  assert.equal(webURL('https://example.com'), 'https://example.com/')
  assert.equal(webURL('file:///etc/passwd'), null)
  assert.equal(webURL('https://test@example.com'), null)
})
