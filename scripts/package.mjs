#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { packager } from '@electron/packager'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

function parseArgs(argv) {
  const opts = {
    platform: process.platform,
    arch: process.platform === 'darwin' ? 'universal' : process.arch,
    archive: true,
    outDir: path.join(root, 'dist'),
    releaseDir: path.join(root, 'release')
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--platform') opts.platform = argv[++i]
    else if (arg === '--arch') opts.arch = argv[++i]
    else if (arg === '--out') opts.outDir = path.resolve(root, argv[++i])
    else if (arg === '--release-dir') opts.releaseDir = path.resolve(root, argv[++i])
    else if (arg === '--no-archive') opts.archive = false
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/package.mjs [--platform linux|darwin|win32] [--arch x64|arm64|universal] [--no-archive]')
      process.exit(0)
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return opts
}

function sha256File(filePath) {
  const hash = createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

function createArchive({ platform, arch, appPath, releaseDir, productName, version }) {
  fs.mkdirSync(releaseDir, { recursive: true })
  const platformTag = platform === 'darwin' ? 'macos' : platform
  const baseName = `${productName}-v${version}-${platformTag}-${arch}`

  if (platform === 'linux') {
    const archivePath = path.join(releaseDir, `${baseName}.tar.gz`)
    fs.rmSync(archivePath, { force: true })
    execFileSync('tar', ['-czf', archivePath, '-C', path.dirname(appPath), path.basename(appPath)], {
      stdio: 'inherit'
    })
    return archivePath
  }

  if (platform === 'darwin') {
    const archivePath = path.join(releaseDir, `${baseName}.zip`)
    fs.rmSync(archivePath, { force: true })
    const appBundle = fs.readdirSync(appPath).find(name => name.endsWith('.app'))
    if (!appBundle) throw new Error(`No .app bundle found in ${appPath}`)
    execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', path.join(appPath, appBundle), archivePath], {
      stdio: 'inherit'
    })
    return archivePath
  }

  if (platform === 'win32') {
    const archivePath = path.join(releaseDir, `${baseName}.zip`)
    fs.rmSync(archivePath, { force: true })
    const ps = `Compress-Archive -Path '${appPath.replaceAll("'", "''")}' -DestinationPath '${archivePath.replaceAll("'", "''")}' -Force`
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      stdio: 'inherit'
    })
    return archivePath
  }

  throw new Error(`Unsupported platform for archiving: ${platform}`)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const productName = pkg.productName || 'Orbit'
  const version = pkg.version

  console.log(`Packaging ${productName} v${version} for ${opts.platform}-${opts.arch}...`)
  const appPaths = await packager({
    dir: root,
    name: productName,
    platform: opts.platform,
    arch: opts.arch,
    out: opts.outDir,
    overwrite: true,
    asar: true,
    appVersion: version,
    appBundleId: 'fun.farfar.orbit',
    ignore: [/^\/(dist|release|test|\.github|scripts)(\/|$)/]
  })

  if (!appPaths.length) {
    throw new Error('electron-packager produced no output')
  }

  const appPath = appPaths[0]
  console.log(`Packaged directory: ${appPath}`)

  if (!opts.archive) return

  const archivePath = createArchive({
    platform: opts.platform,
    arch: opts.arch,
    appPath,
    releaseDir: opts.releaseDir,
    productName,
    version
  })
  const digest = sha256File(archivePath)
  console.log(`Release archive: ${archivePath}`)
  console.log(`SHA-256: ${digest}`)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
