const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function pluginFile(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative)) {
    throw new Error('插件文件必须使用相对路径')
  }
  const file = fs.realpathSync(path.resolve(root, relative))
  const location = path.relative(root, file)
  if (!location || location === '..' || location.startsWith('../') || !fs.statSync(file).isFile()) {
    throw new Error('插件文件必须位于插件目录内')
  }
  return file
}

function readPlugin(manifest) {
  const root = path.dirname(fs.realpathSync(manifest))
  const raw = JSON.parse(fs.readFileSync(manifest, 'utf8'))
  const main = pluginFile(root, raw.main ?? 'index.html')
  const preload = raw.preload ? pluginFile(root, raw.preload) : null
  const features = []
  for (const feature of Array.isArray(raw.features) ? raw.features : []) {
    if (typeof feature?.code !== 'string' || !feature.code.trim()) continue
    const commands = Array.isArray(feature.cmds) ? feature.cmds.filter(cmd => typeof cmd === 'string') : []
    if (!commands.length) continue
    const label = typeof feature.explain === 'string' && feature.explain.trim() ? feature.explain : commands[0]
    features.push({ code: feature.code, label, commands })
  }
  if (!features.length) throw new Error('plugin.json 需包含至少一个文本指令')
  return { root, main, preload, features }
}

function desktopEntry(data, locales) {
  const group = data.split(/^\[Desktop Entry\]\s*$/m)[1]?.split(/^\[/m)[0] ?? ''
  const fields = new Map(group.split(/\r?\n/).flatMap(line => {
    const split = line.indexOf('=')
    return split > 0 ? [[line.slice(0, split), line.slice(split + 1).trim()]] : []
  }))
  if (fields.get('Type') !== 'Application' || fields.get('Hidden') === 'true' ||
      fields.get('NoDisplay') === 'true' || !fields.get('Exec') && fields.get('DBusActivatable') !== 'true') return null
  const name = locales.map(locale => fields.get(`Name[${locale}]`)).find(Boolean) || fields.get('Name')
  if (!name) return null
  return { name, keywords: [fields.get('Name'), fields.get('GenericName'), fields.get('Keywords')].filter(Boolean) }
}

function desktopApps() {
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share')
  const dataDirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)
  const locale = (process.env.LC_MESSAGES || process.env.LANG || '').split('.')[0]
  const locales = [locale, locale.split('_')[0]]
  const seen = new Set()
  const apps = []
  for (const dir of [dataHome, ...dataDirs]) {
    const directory = path.join(dir, 'applications')
    let files
    try { files = fs.readdirSync(directory, { recursive: true }) } catch { continue }
    for (const file of files) {
      if (!file.endsWith('.desktop')) continue
      const id = file.replaceAll('/', '-')
      if (seen.has(id)) continue
      seen.add(id)
      const filename = path.join(directory, file)
      try {
        const entry = desktopEntry(fs.readFileSync(filename, 'utf8'), locales)
        if (entry) apps.push({ id: `app:${id}`, type: 'app', label: entry.name, keywords: entry.keywords, filename })
      } catch { continue }
    }
  }
  return apps.sort((a, b) => a.label.localeCompare(b.label))
}

function webURL(value) {
  try {
    const url = new URL(value)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch { return null }
  return null
}

module.exports = { desktopApps, desktopEntry, pluginFile, readPlugin, webURL }
