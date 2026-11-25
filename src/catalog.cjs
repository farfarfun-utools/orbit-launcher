const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ICON_EXTENSIONS = ['.svg', '.png', '.xpm']
const ICON_SIZES = ['scalable', '256x256', '128x128', '64x64', '48x48', '32x32']
const ICON_CATEGORIES = ['apps', 'categories', 'places', 'actions', 'mimetypes']

function pluginFile(root, relative) {
  if (typeof relative !== 'string' || !relative.trim() || path.isAbsolute(relative)) {
    throw new Error('插件文件必须使用相对路径')
  }
  const realRoot = fs.realpathSync(root)
  const file = fs.realpathSync(path.resolve(realRoot, relative))
  const location = path.relative(realRoot, file)
  if (!location || location === '..' || location.startsWith(`..${path.sep}`) || !fs.statSync(file).isFile()) {
    throw new Error('插件文件必须位于插件目录内')
  }
  return file
}

function parseRegexLiteral(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length < 3 || trimmed.length > 512 || !trimmed.startsWith('/')) return null
  const lastSlash = trimmed.lastIndexOf('/')
  if (lastSlash <= 0) return null
  const pattern = trimmed.slice(1, lastSlash)
  const flags = trimmed.slice(lastSlash + 1)
  if (!pattern || /[^imsu]/.test(flags)) return null
  try {
    return new RegExp(pattern, flags)
  } catch {
    return null
  }
}

function normalizeMatcher(cmd) {
  if (!cmd || typeof cmd !== 'object') return null
  const label = typeof cmd.label === 'string' && cmd.label.trim() ? cmd.label.trim() : null
  if (!label) return null

  if (cmd.type === 'regex') {
    const regex = parseRegexLiteral(cmd.match)
    if (!regex) return null
    const minLength = Number.isInteger(cmd.minLength) && cmd.minLength > 0 ? cmd.minLength : 1
    const maxLength = Number.isInteger(cmd.maxLength) && cmd.maxLength >= minLength ? cmd.maxLength : 100_000
    return { type: 'regex', label, match: cmd.match, minLength, maxLength }
  }

  if (cmd.type === 'over') {
    const exclude = typeof cmd.exclude === 'string' && parseRegexLiteral(cmd.exclude) ? cmd.exclude : null
    const minLength = Number.isInteger(cmd.minLength) && cmd.minLength > 0 ? cmd.minLength : 1
    const maxLength = Number.isInteger(cmd.maxLength) && cmd.maxLength >= minLength ? cmd.maxLength : 200_000
    return { type: 'over', label, exclude, minLength, maxLength }
  }

  if (cmd.type === 'files') {
    const fileType = cmd.fileType === 'file' || cmd.fileType === 'directory' ? cmd.fileType : 'all'
    const match = typeof cmd.match === 'string' && parseRegexLiteral(cmd.match) ? cmd.match : null
    const extensions = Array.isArray(cmd.extensions)
      ? cmd.extensions.filter(e => typeof e === 'string' && e.trim()).map(e => e.trim().toLowerCase().replace(/^\./, ''))
      : []
    const minLength = Number.isInteger(cmd.minLength) && cmd.minLength > 0 ? cmd.minLength : 1
    const maxLength = Number.isInteger(cmd.maxLength) && cmd.maxLength >= minLength ? cmd.maxLength : 100
    return { type: 'files', label, fileType, match, extensions, minLength, maxLength }
  }

  if (cmd.type === 'img') {
    return { type: 'img', label }
  }

  if (cmd.type === 'window' && cmd.match && typeof cmd.match === 'object') {
    const appList = Array.isArray(cmd.match.app)
      ? cmd.match.app.filter(a => typeof a === 'string' && a.trim()).map(a => a.trim().toLowerCase())
      : []
    const title = typeof cmd.match.title === 'string' && parseRegexLiteral(cmd.match.title) ? cmd.match.title : null
    const classList = Array.isArray(cmd.match.class)
      ? cmd.match.class.filter(c => typeof c === 'string' && c.trim()).map(c => c.trim().toLowerCase())
      : []
    if (!appList.length && !title && !classList.length) return null
    return { type: 'window', label, app: appList, title, classList }
  }

  return null
}

function tryPluginAsset(root, relative) {
  if (typeof relative !== 'string' || !relative.trim()) return null
  try {
    return pluginFile(root, relative)
  } catch {
    return null
  }
}

function readPlugin(manifest) {
  const realManifest = fs.realpathSync(manifest)
  const root = path.dirname(realManifest)
  const raw = JSON.parse(fs.readFileSync(realManifest, 'utf8'))
  const main = raw.main ? pluginFile(root, raw.main) : tryPluginAsset(root, 'index.html')
  const devMain = typeof raw.development?.main === 'string' && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(raw.development.main.trim())
    ? raw.development.main.trim()
    : null
  const preload = raw.preload ? pluginFile(root, raw.preload) : null
  if (!main && !devMain && !preload) {
    throw new Error('plugin.json 需指定有效的 main 或 preload 文件')
  }
  const isTemplate = !main && !devMain && Boolean(preload)
  const logo = tryPluginAsset(root, raw.logo)
  const pluginName = typeof raw.pluginName === 'string' && raw.pluginName.trim()
    ? raw.pluginName.trim()
    : typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim()
      : ''
  const description = typeof raw.description === 'string' && raw.description.trim() ? raw.description.trim() : ''
  const version = typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : ''
  const author = typeof raw.author === 'string' && raw.author.trim() ? raw.author.trim() : ''
  const rawHeight = raw.pluginSetting?.height
  const height = Number.isFinite(rawHeight) && rawHeight >= 120 ? Math.min(Math.round(rawHeight), 1200) : null
  const single = raw.pluginSetting?.single !== false
  const id = createHash('sha256').update(root).digest('hex').slice(0, 24)
  const platformList = Array.isArray(raw.platform) ? raw.platform.filter(p => typeof p === 'string') : null
  const tools = raw.tools && typeof raw.tools === 'object' ? Object.keys(raw.tools) : []

  const features = []
  for (const feature of Array.isArray(raw.features) ? raw.features : []) {
    if (typeof feature?.code !== 'string' || !feature.code.trim()) continue
    if (Array.isArray(feature.platform) && feature.platform.length && !feature.platform.includes(process.platform)) {
      continue
    }
    const rawCmds = Array.isArray(feature.cmds) ? feature.cmds : []
    const commands = rawCmds
      .filter(cmd => typeof cmd === 'string' && cmd.trim())
      .map(cmd => cmd.trim())
    const matchers = rawCmds
      .map(normalizeMatcher)
      .filter(Boolean)
    if (!commands.length && !matchers.length) continue
    const explain = typeof feature.explain === 'string' && feature.explain.trim()
      ? feature.explain.trim()
      : typeof feature.description === 'string' && feature.description.trim()
        ? feature.description.trim()
        : ''
    const label = commands[0] || matchers[0].label || explain
    const icon = tryPluginAsset(root, feature.icon) || logo
    features.push({
      code: feature.code.trim(),
      label,
      explain: explain || label,
      commands,
      matchers,
      mainPush: Boolean(feature.mainPush),
      mainHide: Boolean(feature.mainHide),
      icon
    })
  }
  if (!features.length) throw new Error('plugin.json 需包含至少一个可用指令')
  return {
    id,
    manifest: realManifest,
    root,
    main,
    devMain,
    isTemplate,
    preload,
    logo,
    name: pluginName || features[0].label,
    description,
    version,
    author,
    height,
    single,
    platform: platformList,
    tools,
    features
  }
}

function discoverPluginManifests(directory, maxDepth = 3) {
  const found = []
  const seen = new Set()

  function walk(dir, depth) {
    if (depth > maxDepth) return
    let items
    try { items = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const item of items) {
      if (item.name === 'node_modules' || item.name === '.git' || item.name === 'dist' && depth > 1) continue
      const full = path.join(dir, item.name)
      if (item.isFile() && item.name === 'plugin.json') {
        try {
          const real = fs.realpathSync(full)
          if (!seen.has(real)) {
            readPlugin(real)
            seen.add(real)
            found.push(real)
          }
        } catch {
          // skip invalid or unbuilt plugin.json
        }
      } else if (item.isDirectory()) {
        walk(full, depth + 1)
      }
    }
  }

  walk(directory, 0)
  return found.sort()
}

function splitDesktopList(value) {
  if (!value) return []
  return value.split(';').map(part => part.trim()).filter(Boolean)
}

function desktopEntry(data, locales = [], currentDesktops = []) {
  const group = data.split(/^\[Desktop Entry\]\s*$/m)[1]?.split(/^\[/m)[0] ?? ''
  const fields = new Map(group.split(/\r?\n/).flatMap(line => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) return []
    const split = trimmed.indexOf('=')
    return split > 0 ? [[trimmed.slice(0, split).trim(), trimmed.slice(split + 1).trim()]] : []
  }))
  if (fields.get('Type') !== 'Application' || fields.get('Hidden') === 'true' ||
      fields.get('NoDisplay') === 'true' || (!fields.get('Exec') && fields.get('DBusActivatable') !== 'true')) {
    return null
  }
  const activeDesktops = new Set(currentDesktops.map(item => item.toLowerCase()).filter(Boolean))
  if (activeDesktops.size) {
    const onlyShowIn = splitDesktopList(fields.get('OnlyShowIn')).map(item => item.toLowerCase())
    if (onlyShowIn.length && !onlyShowIn.some(item => activeDesktops.has(item))) return null
    const notShowIn = splitDesktopList(fields.get('NotShowIn')).map(item => item.toLowerCase())
    if (notShowIn.some(item => activeDesktops.has(item))) return null
  }
  const pickLocalized = key => locales.map(locale => locale && fields.get(`${key}[${locale}]`)).find(Boolean) || fields.get(key) || ''
  const name = pickLocalized('Name')
  if (!name) return null
  const comment = pickLocalized('Comment')
  const genericName = pickLocalized('GenericName')
  const localizedKeywords = pickLocalized('Keywords')
  const keywords = [...new Set([
    fields.get('Name'),
    genericName,
    fields.get('GenericName'),
    comment,
    localizedKeywords,
    fields.get('Keywords')
  ].filter(Boolean))]
  return {
    name,
    hint: comment || genericName || '',
    iconName: fields.get('Icon') || '',
    exec: fields.get('Exec') || '',
    terminal: fields.get('Terminal') === 'true',
    keywords
  }
}

function parseExecCommand(execLine) {
  if (typeof execLine !== 'string' || !execLine.trim()) return null
  const tokens = []
  let current = ''
  let quote = ''
  for (let i = 0; i < execLine.length; i += 1) {
    const ch = execLine[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < execLine.length) {
        i += 1
        current += execLine[i]
      } else if (ch === quote) {
        quote = ''
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
    } else if (ch === '\\' && i + 1 < execLine.length) {
      i += 1
      current += execLine[i]
    } else {
      current += ch
    }
  }
  if (current) tokens.push(current)

  const cleaned = tokens
    .map(token => token.replace(/%%|%[fFuUdDnNickvm]/g, match => (match === '%%' ? '%' : '')))
    .filter(Boolean)
  if (!cleaned.length) return null
  return { command: cleaned[0], args: cleaned.slice(1) }
}

function createIconResolver(searchRoots) {
  const cache = new Map()
  const iconDirs = []
  const pixmapDirs = []

  for (const root of searchRoots) {
    const iconsBase = path.join(root, 'icons')
    if (fs.existsSync(iconsBase)) {
      let themes = []
      try {
        themes = fs.readdirSync(iconsBase, { withFileTypes: true })
          .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
          .map(entry => entry.name)
      } catch {
        themes = []
      }
      const prioritized = [
        ...themes.filter(theme => theme === 'hicolor'),
        ...themes.filter(theme => theme !== 'hicolor')
      ]
      for (const theme of prioritized) {
        for (const size of ICON_SIZES) {
          for (const category of ICON_CATEGORIES) {
            const candidate = path.join(iconsBase, theme, size, category)
            if (fs.existsSync(candidate)) iconDirs.push(candidate)
          }
        }
      }
    }
    const pixmaps = path.join(root, 'pixmaps')
    if (fs.existsSync(pixmaps)) pixmapDirs.push(pixmaps)
  }

  return function resolveIcon(iconName) {
    if (typeof iconName !== 'string' || !iconName.trim()) return null
    const key = iconName.trim()
    if (cache.has(key)) return cache.get(key)

    let resolved = null
    if (path.isAbsolute(key)) {
      try {
        if (fs.statSync(key).isFile()) resolved = key
      } catch {
        resolved = null
      }
    } else {
      const hasExt = ICON_EXTENSIONS.some(ext => key.toLowerCase().endsWith(ext))
      const names = hasExt ? [key] : ICON_EXTENSIONS.map(ext => `${key}${ext}`)
      outer: for (const dir of [...iconDirs, ...pixmapDirs]) {
        for (const name of names) {
          const candidate = path.join(dir, name)
          if (fs.existsSync(candidate)) {
            resolved = candidate
            break outer
          }
        }
      }
    }

    cache.set(key, resolved)
    return resolved
  }
}

function macApps(appDirs) {
  const dirs = appDirs || [
    '/Applications',
    '/System/Applications',
    path.join(os.homedir(), 'Applications')
  ]
  const seen = new Set()
  const apps = []

  const scanDir = (dir, depth = 0) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const fullPath = path.join(dir, entry.name)
      if (entry.name.endsWith('.app')) {
        const label = entry.name.slice(0, -4)
        const key = label.toLocaleLowerCase()
        if (!label || seen.has(key)) continue
        seen.add(key)
        apps.push({
          id: `app:${key}`,
          type: 'app',
          icon: 'app',
          iconPath: null,
          label,
          hint: dir,
          keywords: [label, entry.name],
          filename: fullPath
        })
      } else if (depth === 0 && !entry.name.startsWith('.')) {
        scanDir(fullPath, 1)
      }
    }
  }

  for (const dir of dirs) scanDir(dir, 0)
  return apps.sort((a, b) => a.label.localeCompare(b.label))
}

function windowsApps(startMenuDirs) {
  const dirs = startMenuDirs || [
    process.env.ProgramData && path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  ].filter(Boolean)
  const seen = new Set()
  const apps = []

  for (const dir of dirs) {
    let files
    try { files = fs.readdirSync(dir, { recursive: true }) } catch { continue }
    for (const file of files) {
      if (typeof file !== 'string') continue
      const ext = path.extname(file).toLowerCase()
      if (ext !== '.lnk' && ext !== '.url') continue
      const label = path.basename(file, ext).trim()
      if (!label || /^uninstall\b|^卸载/i.test(label)) continue
      const key = label.toLocaleLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const folder = path.dirname(file)
      apps.push({
        id: `app:${key}`,
        type: 'app',
        icon: 'app',
        iconPath: null,
        label,
        hint: folder === '.' ? '' : folder,
        keywords: [label, folder === '.' ? '' : folder].filter(Boolean),
        filename: path.join(dir, file)
      })
    }
  }
  return apps.sort((a, b) => a.label.localeCompare(b.label))
}

function desktopApps() {
  if (process.platform === 'darwin') return macApps()
  if (process.platform === 'win32') return windowsApps()

  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share')
  const dataDirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)
  const locale = (process.env.LC_MESSAGES || process.env.LANG || '').split('.')[0]
  const locales = [locale, locale.split('_')[0]].filter(Boolean)
  const currentDesktops = (process.env.XDG_CURRENT_DESKTOP || '').split(':').filter(Boolean)
  const roots = [dataHome, ...dataDirs]
  const resolveIcon = createIconResolver(roots)
  const seen = new Set()
  const apps = []

  for (const dir of roots) {
    const directory = path.join(dir, 'applications')
    let files
    try { files = fs.readdirSync(directory, { recursive: true }) } catch { continue }
    for (const file of files) {
      if (typeof file !== 'string' || !file.endsWith('.desktop')) continue
      const id = file.replaceAll('/', '-')
      if (seen.has(id)) continue
      seen.add(id)
      const filename = path.join(directory, file)
      try {
        const entry = desktopEntry(fs.readFileSync(filename, 'utf8'), locales, currentDesktops)
        if (!entry) continue
        apps.push({
          id: `app:${id}`,
          type: 'app',
          icon: 'app',
          iconPath: resolveIcon(entry.iconName),
          label: entry.name,
          hint: entry.hint,
          keywords: entry.keywords,
          exec: entry.exec,
          terminal: entry.terminal,
          filename
        })
      } catch {
        continue
      }
    }
  }
  return apps.sort((a, b) => a.label.localeCompare(b.label))
}

function webURL(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || /\s/.test(trimmed)) return null
  try {
    const url = new URL(trimmed)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.hostname) {
      return url.href
    }
  } catch {
    return null
  }
  return null
}

function bareDomainURL(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || /\s/.test(trimmed) || /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d{1,5}(?:\/|$))/.test(trimmed)) return null
  if (!/^(?:localhost(?::\d{1,5})?|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d{1,5})?)(?:\/[^\s]*)?$/i.test(trimmed)) {
    return null
  }
  const protocol = /^localhost(?:[:/]|$)/i.test(trimmed) ? 'http://' : 'https://'
  return webURL(`${protocol}${trimmed}`)
}

module.exports = {
  bareDomainURL,
  createIconResolver,
  desktopApps,
  desktopEntry,
  discoverPluginManifests,
  macApps,
  parseExecCommand,
  parseRegexLiteral,
  pluginFile,
  readPlugin,
  webURL,
  windowsApps
}
