const { test } = require('node:test')
const assert = require('node:assert/strict')
const { evaluateMath, filterAndRankEntries, matchPluginMatchers } = require('../src/search.cjs')
const { bareDomainURL, webURL } = require('../src/catalog.cjs')

test('evaluates arithmetic expressions accurately without eval', () => {
  assert.equal(evaluateMath('128 * 3.5 + 42').formatted, '490')
  assert.equal(evaluateMath('0.1 + 0.2').formatted, '0.3')
  assert.equal(evaluateMath('2^10').formatted, '1024')
  assert.equal(evaluateMath('2**8 / 4').formatted, '64')
  assert.equal(evaluateMath('sqrt(144) + max(3, 9, 5)').formatted, '21')
  assert.equal(evaluateMath('round(pi, 4)').formatted, '3.1416')
  assert.equal(evaluateMath('-(5 + 3) * 2').formatted, '-16')
  assert.equal(evaluateMath('10 / 0'), null)
  assert.equal(evaluateMath('42'), null)
  assert.equal(evaluateMath('process.exit(1)'), null)
  assert.equal(evaluateMath('require("fs")'), null)
})

test('ranks exact and prefix matches above substring and fuzzy matches, boosted by frecency', () => {
  const entries = [
    { id: 'app:1', type: 'app', label: 'Archive Manager', keywords: ['zip', 'code'] },
    { id: 'app:2', type: 'app', label: 'Visual Studio Code', keywords: ['editor', 'vscode'] },
    { id: 'app:3', type: 'app', label: 'Code', keywords: ['ide'] }
  ]

  const ranked = filterAndRankEntries({ entries, query: 'code', filter: 'all' })
  assert.deepEqual(ranked.map(item => item.id), ['app:3', 'app:2', 'app:1'])
  assert.deepEqual(ranked[0].ranges, [[0, 4]])

  // Fuzzy match "vsc" matches Visual Studio Code
  const fuzzy = filterAndRankEntries({ entries, query: 'vsc', filter: 'all' })
  assert.equal(fuzzy[0].id, 'app:2')

  // Frecency boosts frequently used app when scores tie
  const now = Date.now()
  const tieEntries = [
    { id: 'app:a', type: 'app', label: 'Alpha Tool', keywords: [] },
    { id: 'app:b', type: 'app', label: 'Alpha Editor', keywords: [] }
  ]
  const boosted = filterAndRankEntries({
    entries: tieEntries,
    query: 'alpha',
    filter: 'all',
    usage: { 'app:b': { count: 12, lastUsed: now - 1000 } },
    now
  })
  assert.equal(boosted[0].id, 'app:b')
})

test('surfaces calculator, URLs, and plugin regex/over matchers in search results', () => {
  const matchers = [
    {
      id: 'matcher:notes:quick-append',
      pluginName: '便笺',
      label: '记入便笺',
      matchType: 'regex',
      match: '/^(?:note|记)[:：]\\s*.+/i',
      minLength: 4,
      maxLength: 2000
    },
    {
      id: 'matcher:demo:over',
      pluginName: 'Demo',
      label: '发送给 Demo',
      matchType: 'over',
      exclude: '/^secret/i',
      minLength: 2,
      maxLength: 500
    }
  ]

  const regexHits = matchPluginMatchers(matchers, '记: 买牛奶')
  assert.equal(regexHits.length, 2)
  assert.equal(regexHits[0].matchType, 'regex')
  assert.equal(regexHits[0].payload, '记: 买牛奶')

  const excluded = matchPluginMatchers(matchers, 'secret token')
  assert.equal(excluded.length, 0)

  const mathRes = filterAndRankEntries({
    entries: [],
    query: '16 * 16',
    filter: 'all',
    urlCheck: webURL,
    bareUrlCheck: bareDomainURL
  })
  assert.equal(mathRes[0].id, 'calc')
  assert.equal(mathRes[0].value, '256')

  const urlRes = filterAndRankEntries({
    entries: [],
    query: 'example.com/docs',
    filter: 'all',
    urlCheck: webURL,
    bareUrlCheck: bareDomainURL
  })
  assert.equal(urlRes[0].id, 'url')
  assert.equal(urlRes[0].value, 'https://example.com/docs')
})

test('matches files and img attachments against plugin matchers', () => {
  const matchers = [
    {
      id: 'matcher:json:files',
      pluginName: 'JSON工坊',
      label: '用 JSON工坊打开',
      matchType: 'files',
      fileType: 'file',
      extensions: ['json', 'json5'],
      minLength: 1,
      maxLength: 5
    },
    {
      id: 'matcher:img:qr',
      pluginName: 'FunQR',
      label: '识别二维码',
      matchType: 'img'
    }
  ]

  const fileHits = matchPluginMatchers(matchers, '', {
    type: 'files',
    data: [{ isFile: true, isDirectory: false, name: 'data.json', path: '/tmp/data.json' }]
  })
  assert.equal(fileHits.length, 1)
  assert.equal(fileHits[0].matchType, 'files')

  const imgHits = matchPluginMatchers(matchers, '', {
    type: 'img',
    data: 'data:image/png;base64,iVBOR'
  })
  assert.equal(imgHits.length, 1)
  assert.equal(imgHits[0].matchType, 'img')
})
