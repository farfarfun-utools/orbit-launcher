#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const nativeDir = path.join(root, 'native')
const manifestPath = path.join(nativeDir, 'Cargo.toml')

function parseArgs(argv) {
  let target = ''
  let arch = process.arch
  let platform = process.platform
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--target') target = argv[++i]
    else if (a === '--arch') arch = argv[++i]
    else if (a === '--platform') platform = argv[++i]
  }
  return { target, arch, platform }
}

function resolveTargetDir() {
  if (process.env.CARGO_TARGET_DIR) {
    return path.resolve(process.env.CARGO_TARGET_DIR)
  }
  try {
    const raw = execFileSync(
      'cargo',
      ['metadata', '--no-deps', '--format-version', '1', '--manifest-path', manifestPath],
      { cwd: nativeDir, encoding: 'utf8' }
    )
    const meta = JSON.parse(raw)
    if (meta && typeof meta.target_directory === 'string') {
      return meta.target_directory
    }
  } catch { /* fallback below */ }
  return path.join(nativeDir, 'target')
}

const { target, arch, platform } = parseArgs(process.argv.slice(2))
const cargoArgs = ['build', '--release', '--manifest-path', manifestPath]
if (target) cargoArgs.push('--target', target)

console.log(`Building orbit-native (Rust napi-rs) for ${platform}-${arch}${target ? ` [${target}]` : ''}...`)
execFileSync('cargo', cargoArgs, { stdio: 'inherit', cwd: nativeDir })

const libName = platform === 'darwin'
  ? 'liborbit_native.dylib'
  : platform === 'win32'
    ? 'orbit_native.dll'
    : 'liborbit_native.so'

const targetBase = resolveTargetDir()
const releaseDir = target
  ? path.join(targetBase, target, 'release')
  : path.join(targetBase, 'release')

const builtLib = path.join(releaseDir, libName)
if (!fs.existsSync(builtLib)) {
  throw new Error(`Expected compiled Rust library not found at ${builtLib}`)
}

const outNode = path.join(nativeDir, `orbit-native.${platform}-${arch}.node`)
fs.copyFileSync(builtLib, outNode)
console.log(`Compiled Rust addon -> ${outNode} (${(fs.statSync(outNode).size / 1024).toFixed(1)} KB)`)
