'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const native = require('../src/native.cjs')
const { filterAndRankEntries, matchText } = require('../src/search.cjs')

const expectedAddon = path.join(
  __dirname,
  '..',
  'native',
  `orbit-native.${process.platform}-${process.arch}.node`
)

test('native addon loads when compiled and exposes Rust engine metadata', () => {
  const info = native.info()
  assert.equal(typeof info.engine, 'string')
  assert.equal(typeof info.available, 'boolean')
  if (fs.existsSync(expectedAddon)) {
    assert.equal(native.available, true)
    assert.equal(info.available, true)
    assert.equal(info.engine, 'orbit-native-rust')
    assert.ok(info.features.includes('pinyin-search'))
    assert.ok(info.features.includes('input-simulation'))
  }
})

test('Rust Pinyin core matches Chinese initials, full spelling, and mixed ASCII+Hanzi with highlight ranges', () => {
  if (!native.available) return

  const keys = native.pinyinKeys('剪贴板历史')
  assert.equal(keys.full, 'jiantiebanlishi')
  assert.equal(keys.initials, 'jtbls')

  const initHit = matchText('剪贴板历史', 'jtb')
  assert.ok(initHit)
  assert.ok(initHit.score >= 90)
  assert.deepEqual(initHit.ranges, [[0, 3]])

  const fullHit = matchText('算有所得', 'suanyousuode')
  assert.ok(fullHit)
  assert.ok(fullHit.score >= 100)
  assert.deepEqual(fullHit.ranges, [[0, 4]])

  const mixedHit = matchText('JSON工坊', 'jsongf')
  assert.ok(mixedHit)
  assert.ok(mixedHit.score >= 90)
  assert.deepEqual(mixedHit.ranges, [[0, 6]])
})

test('filterAndRankEntries ranks Chinese plugins via Rust Pinyin initials and full spelling', () => {
  if (!native.available) return

  const entries = [
    { id: 'p1', type: 'plugin', label: '剪贴板历史', hint: '查看最近复制内容', keywords: ['clipboard'] },
    { id: 'p2', type: 'plugin', label: '算有所得', hint: '单位换算与计算', keywords: ['calc'] },
    { id: 'p3', type: 'plugin', label: 'JSON工坊', hint: 'JSON 格式化与转换', keywords: ['json'] }
  ]

  const r1 = filterAndRankEntries({ entries, query: 'jtb' })
  assert.equal(r1[0]?.id, 'p1')
  assert.deepEqual(r1[0]?.ranges, [[0, 3]])

  const r2 = filterAndRankEntries({ entries, query: 'suanyou' })
  assert.equal(r2[0]?.id, 'p2')
  assert.deepEqual(r2[0]?.ranges, [[0, 2]])

  const r3 = filterAndRankEntries({ entries, query: 'jsongf' })
  assert.equal(r3[0]?.id, 'p3')
  assert.deepEqual(r3[0]?.ranges, [[0, 6]])
})
