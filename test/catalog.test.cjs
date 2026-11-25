const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  bareDomainURL,
  createIconResolver,
  desktopEntry,
  macApps,
  parseExecCommand,
  pluginFile,
  readPlugin,
  webURL,
  windowsApps
} = require('../src/catalog.cjs')

test('loads the bundled plugin with metadata, height, text cmds, and regex matchers', () => {
  const plugin = readPlugin(path.join(__dirname, '../examples/quick-notes/plugin.json'))
  assert.equal(plugin.name, '便笺')
  assert.equal(plugin.version, '0.2.0')
  assert.equal(plugin.height, 380)
  assert.equal(path.basename(plugin.preload), 'bridge.js')
  assert.equal(plugin.features.length, 2)
  assert.deepEqual(plugin.features[0], {
    code: 'notes',
    label: '便笺',
    commands: ['便笺', 'notes'],
    matchers: [],
    icon: null
  })
  assert.equal(plugin.features[1].code, 'quick-append')
  assert.equal(plugin.features[1].matchers.length, 1)
  assert.equal(plugin.features[1].matchers[0].type, 'regex')
  assert.equal(plugin.features[1].matchers[0].label, '记入便笺')
})

test('parses plugin logo, feature description fallback, and over matcher', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-rich-plugin-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>ok</h1>')
  fs.writeFileSync(path.join(dir, 'logo.png'), 'png')
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({
    pluginName: 'Demo',
    logo: 'logo.png',
    pluginSetting: { height: 640 },
    features: [
      {
        code: 'over-feat',
        description: '解析任意文本',
        cmds: [{ type: 'over', label: '用 Demo 解析', minLength: 2, maxLength: 100, exclude: '/^ignore/' }]
      }
    ]
  }))
  const plugin = readPlugin(path.join(dir, 'plugin.json'))
  assert.equal(plugin.name, 'Demo')
  assert.equal(plugin.height, 640)
  assert.equal(path.basename(plugin.logo), 'logo.png')
  assert.equal(plugin.features[0].label, '解析任意文本')
  assert.equal(plugin.features[0].icon, plugin.logo)
  assert.equal(plugin.features[0].matchers[0].type, 'over')
  assert.equal(plugin.features[0].matchers[0].exclude, '/^ignore/')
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
  assert.ok(parsed.keywords.includes('Notes'))
  assert.ok(parsed.keywords.includes('note;text;'))

  assert.equal(desktopEntry(data, ['zh'], ['XFCE']), null)
  assert.equal(desktopEntry(data.replace('Exec=', 'Hidden=true\nExec='), ['zh'], ['GNOME']), null)
  assert.equal(desktopEntry(`${data.replace('OnlyShowIn=GNOME;KDE;', 'NotShowIn=GNOME;')}`, ['zh'], ['GNOME']), null)
})

test('parses Exec lines safely and strips desktop field codes', () => {
  assert.deepEqual(
    parseExecCommand('env FOO=1 "/usr/bin/my app" --open %U %%literal'),
    { command: 'env', args: ['FOO=1', '/usr/bin/my app', '--open', '%literal'] }
  )
  assert.equal(parseExecCommand('   '), null)
})

test('resolves icons from theme directories and absolute paths', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-icons-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const iconDir = path.join(root, 'icons/hicolor/48x48/apps')
  fs.mkdirSync(iconDir, { recursive: true })
  const svgFile = path.join(iconDir, 'orbit-demo.svg')
  fs.writeFileSync(svgFile, '<svg/>')

  const resolveIcon = createIconResolver([root])
  assert.equal(resolveIcon('orbit-demo'), svgFile)
  assert.equal(resolveIcon(svgFile), svgFile)
  assert.equal(resolveIcon('nonexistent-icon'), null)
})

test('launches only HTTP(S) URLs without credentials and recognizes bare domains', () => {
  assert.equal(webURL('https://example.com'), 'https://example.com/')
  assert.equal(webURL('file:///etc/passwd'), null)
  assert.equal(webURL('https://test@example.com'), null)
  assert.equal(bareDomainURL('github.com/farfarfun-utools'), 'https://github.com/farfarfun-utools')
  assert.equal(bareDomainURL('localhost:3000/test'), 'http://localhost:3000/test')
  assert.equal(bareDomainURL('javascript:alert(1)'), null)
  assert.equal(bareDomainURL('not a domain'), null)
})

test('discovers macOS .app bundles and Windows Start Menu shortcuts', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-cross-apps-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const macDir = path.join(root, 'Applications')
  fs.mkdirSync(path.join(macDir, 'Safari.app'), { recursive: true })
  fs.mkdirSync(path.join(macDir, 'Utilities', 'Terminal.app'), { recursive: true })
  const discoveredMac = macApps([macDir])
  assert.deepEqual(discoveredMac.map(a => a.label), ['Safari', 'Terminal'])

  const winDir = path.join(root, 'Programs')
  fs.mkdirSync(path.join(winDir, 'DevTools'), { recursive: true })
  fs.writeFileSync(path.join(winDir, 'Notepad.lnk'), '')
  fs.writeFileSync(path.join(winDir, 'DevTools', 'Orbit.lnk'), '')
  fs.writeFileSync(path.join(winDir, 'DevTools', 'Uninstall Orbit.lnk'), '')
  const discoveredWin = windowsApps([winDir])
  assert.deepEqual(discoveredWin.map(a => a.label), ['Notepad', 'Orbit'])
})
