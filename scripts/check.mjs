#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const targets = [
  'src',
  'builtin/manager',
  'builtin/clipboard',
  'examples/quick-notes',
  'scripts',
  'test'
]

let checked = 0
for (const dir of targets) {
  const fullDir = path.join(root, dir)
  if (!fs.existsSync(fullDir)) continue
  for (const entry of fs.readdirSync(fullDir)) {
    if (!/\.(?:c?js|mjs)$/.test(entry)) continue
    const file = path.join(fullDir, entry)
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' })
    checked += 1
  }
}

console.log(`Syntax check passed (${checked} files).`)
