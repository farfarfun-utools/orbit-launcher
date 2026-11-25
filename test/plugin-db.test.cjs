const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { PluginDatabase } = require('../src/plugin-db.cjs')

test('persists dbStorage and dbCryptoStorage per plugin', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-db-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const db1 = new PluginDatabase(dir, 'abcdef1234567890')
  assert.equal(db1.setItem('note', { title: 'Hello', count: 2 }), true)
  const enc = s => Buffer.from(s, 'utf8').reverse()
  const dec = b => Buffer.from(b).reverse().toString('utf8')
  assert.equal(db1.setCryptoItem('secret', { token: 'xyz' }, enc), true)

  const reloaded = new PluginDatabase(dir, 'abcdef1234567890')
  assert.deepEqual(reloaded.getItem('note'), { title: 'Hello', count: 2 })
  assert.deepEqual(reloaded.getCryptoItem('secret', dec), { token: 'xyz' })
  assert.equal(reloaded.removeItem('secret'), true)
  assert.equal(reloaded.getCryptoItem('secret', dec), null)
})

test('supports db put, bulkDocs, _rev conflicts, allDocs, and binary attachments', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-docdb-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const db = new PluginDatabase(dir, '0123456789abcdef')
  const created = db.put({ _id: 'item/1', data: 'first' })
  assert.equal(created.ok, true)
  assert.equal(db.put({ _id: 'item/1', data: 'stale' }).name, 'conflict')

  const bulk = db.bulkDocs([
    { _id: 'item/1', _rev: created.rev, data: 'updated' },
    { _id: 'item/2', data: 'two' }
  ])
  assert.equal(bulk.every(r => r.ok), true)
  assert.equal(db.allDocs('item/').length, 2)

  const att = db.postAttachment('att/img', new Uint8Array([137, 80, 78, 71]), 'image/png')
  assert.equal(att.ok, true)
  assert.equal(db.getAttachmentType('att/img'), 'image/png')
  assert.deepEqual([...db.getAttachment('att/img')], [137, 80, 78, 71])

  assert.equal(db.remove('att/img').ok, true)
  assert.equal(db.getAttachment('att/img'), null)
})

test('rejects invalid plugin storage identifiers', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-badid-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.throws(() => new PluginDatabase(dir, '../escape'), /无效/)
})
