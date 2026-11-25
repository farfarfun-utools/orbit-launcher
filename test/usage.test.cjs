const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { UsageStore } = require('../src/usage.cjs')

test('records usage counts and persists preferences across restarts', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-usage-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'state.json')

  const store = new UsageStore(file)
  store.record('app:firefox', 1000)
  store.record('app:firefox', 2000)
  store.setPref('hideOnBlur', false)

  const reloaded = new UsageStore(file)
  assert.deepEqual(reloaded.getUsage()['app:firefox'], { count: 2, lastUsed: 2000 })
  assert.equal(reloaded.getPrefs().hideOnBlur, false)
})
