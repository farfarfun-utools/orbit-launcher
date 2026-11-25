const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  bareDomainURL,
  createIconResolver,
  desktopEntry,
  discoverPluginManifests,
  macApps,
  parseExecCommand,
  pluginFile,
  readPlugin,
  webURL,
  windowsApps
} = require('../src/catalog.cjs')

test('loads bundled manager, clipboard, and quick-notes plugins with metadata and matchers', () => {
  const manager = readPlugin(path.join(__dirname, '../builtin/manager/plugin.json'))
  assert.equal(manager.name, '管理中心')
  assert.equal(manager.features.length, 9)
  assert.deepEqual(
    manager.features.map(f => f.code),
    ['plugins', 'localopen', 'shortcuts', 'superpanel', 'schedules', 'mcp', 'data', 'settings', 'tools']
  )

  const clip = readPlugin(path.join(__dirname, '../builtin/clipboard/plugin.json'))
  assert.equal(clip.name, '剪贴板历史')
  assert.equal(clip.height, 520)

  const notes = readPlugin(path.join(__dirname, '../examples/quick-notes/plugin.json'))
  assert.equal(notes.name, '便笺')
  assert.equal(notes.version, '0.2.0')
  assert.equal(notes.height, 380)
  assert.equal(path.basename(notes.preload), 'bridge.js')
  assert.equal(notes.features[0].code, 'notes')
  assert.deepEqual(notes.features[0].commands, ['便笺', 'notes'])
  assert.equal(notes.features[1].matchers[0].type, 'regex')
})

test('parses files, img, over matchers, mainPush, tools, and batch discovers plugins', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-rich-plugin-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const sub = path.join(dir, 'demo-plugin')
  fs.mkdirSync(sub)
  fs.writeFileSync(path.join(sub, 'index.html'), '<h1>ok</h1>')
  fs.writeFileSync(path.join(sub, 'logo.png'), 'png')
  fs.writeFileSync(path.join(sub, 'plugin.json'), JSON.stringify({
    pluginName: 'Demo',
    logo: 'logo.png',
    pluginSetting: { height: 640, single: false },
    tools: { format_text: { description: 'Format' } },
    features: [
      {
        code: 'over-feat',
        description: '解析任意文本',
        mainPush: true,
        cmds: [{ type: 'over', label: '用 Demo 解析', minLength: 2, maxLength: 100, exclude: '/^ignore/' }]
      },
      {
        code: 'files-feat',
        cmds: [{ type: 'files', label: '打开 JSON', fileType: 'file', extensions: ['json', '.json5'], minLength: 1, maxLength: 5 }]
      },
      {
        code: 'img-feat',
        cmds: [{ type: 'img', label: '识别图片' }]
      }
    ]
  }))

  const discovered = discoverPluginManifests(dir)
  assert.equal(discovered.length, 1)
  const plugin = readPlugin(discovered[0])
  assert.equal(plugin.name, 'Demo')
  assert.equal(plugin.height, 640)
  assert.equal(plugin.single, false)
  assert.deepEqual(plugin.tools, ['format_text'])
  assert.equal(plugin.features[0].mainPush, true)
  assert.equal(plugin.features[1].matchers[0].type, 'files')
  assert.deepEqual(plugin.features[1].matchers[0].extensions, ['json', 'json5'])
  assert.equal(plugin.features[2].matchers[0].type, 'img')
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

test('indexes localized applications, comments, icons, and respects desktop filters', () => {
  const data = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Notes',
    'Name[zh]=便笺',
    'Comment[zh]=本地笔记',
    'Icon=notes-app',
    'Exec=notes %U',
    'Keywords=note;text;',
    'OnlyShowIn=GNOME;KDE;',
    '[Desktop Action Other]',
    'Name=Other'
  ].join('\n')

  const parsed = desktopEntry(data, ['zh_CN', 'zh'], ['GNOME'])
  assert.equal(parsed.name, '便笺')
  assert.equal(parsed.hint, '本地笔记')
  assert.equal(parsed.iconName, 'notes-app')
  assert.equal(desktopEntry(data, ['zh'], ['XFCE']), null)
  assert.equal(desktopEntry(data.replace('Exec=', 'Hidden=true\nExec='), ['zh'], ['GNOME']), null)
})

test('parses Exec lines safely and resolves icons', t => {
  assert.deepEqual(
    parseExecCommand('env FOO=1 "/usr/bin/my app" --open %U %%literal'),
    { command: 'env', args: ['FOO=1', '/usr/bin/my app', '--open', '%literal'] }
  )
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-icons-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const iconDir = path.join(root, 'icons/hicolor/48x48/apps')
  fs.mkdirSync(iconDir, { recursive: true })
  const svgFile = path.join(iconDir, 'orbit-demo.svg')
  fs.writeFileSync(svgFile, '<svg/>')
  const resolveIcon = createIconResolver([root])
  assert.equal(resolveIcon('orbit-demo'), svgFile)
})

test('launches only HTTP(S) URLs without credentials and discovers macOS/Windows apps', t => {
  assert.equal(webURL('https://example.com'), 'https://example.com/')
  assert.equal(webURL('file:///etc/passwd'), null)
  assert.equal(bareDomainURL('github.com/farfarfun-utools'), 'https://github.com/farfarfun-utools')
  assert.equal(bareDomainURL('localhost:3000/test'), 'http://localhost:3000/test')
  assert.equal(bareDomainURL('javascript:alert(1)'), null)

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-cross-apps-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const macDir = path.join(root, 'Applications')
  fs.mkdirSync(path.join(macDir, 'Safari.app'), { recursive: true })
  fs.mkdirSync(path.join(macDir, 'Utilities', 'Terminal.app'), { recursive: true })
  assert.deepEqual(macApps([macDir]).map(a => a.label), ['Safari', 'Terminal'])

  const winDir = path.join(root, 'Programs')
  fs.mkdirSync(path.join(winDir, 'DevTools'), { recursive: true })
  fs.writeFileSync(path.join(winDir, 'Notepad.lnk'), '')
  fs.writeFileSync(path.join(winDir, 'DevTools', 'Orbit.lnk'), '')
  fs.writeFileSync(path.join(winDir, 'DevTools', 'Uninstall Orbit.lnk'), '')
  assert.deepEqual(windowsApps([winDir]).map(a => a.label), ['Notepad', 'Orbit'])
})
