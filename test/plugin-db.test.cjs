const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { PluginDatabase } = require('../src/plugin-db.cjs')

test('persists dbStorage key-value pairs per plugin', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-db-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const db1 = new PluginDatabase(dir, 'abcdef1234567890')
  assert.equal(db1.getItem('missing'), null)
  assert.equal(db1.setItem('note', { title: 'Hello', count: 2 }), true)
  assert.deepEqual(db1.getItem('note'), { title: 'Hello', count: 2 })

  const reloaded = new PluginDatabase(dir, 'abcdef1234567890')
  assert.deepEqual(reloaded.getItem('note'), { title: 'Hello', count: 2 })
  assert.equal(reloaded.removeItem('note'), true)
  assert.equal(reloaded.getItem('note'), null)
})

test('supports utools.db document put, _rev conflict detection, allDocs, and remove', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-docdb-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const db = new PluginDatabase(dir, '0123456789abcdef')
  const created = db.put({ _id: 'item/1', data: 'first' })
  assert.equal(created.ok, true)
  assert.equal(created.rev, '1-orbit')

  const conflict = db.put({ _id: 'item/1', data: 'stale' })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.name, 'conflict')

  const updated = db.put({ _id: 'item/1', _rev: created.rev, data: 'second' })
  assert.equal(updated.ok, true)
  assert.equal(updated.rev, '2-orbit')

  db.put({ _id: 'item/2', data: 'two' })
  db.put({ _id: 'other/1', data: 'other' })

  assert.equal(db.allDocs('item/').length, 2)
  assert.equal(db.allDocs(['item/1', 'other/1']).length, 2)

  const removed = db.remove('item/1')
  assert.equal(removed.ok, true)
  assert.equal(db.get('item/1'), null)
})

test('rejects invalid plugin storage identifiers', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-badid-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.throws(() => new PluginDatabase(dir, '../escape'), /无效/)
})
