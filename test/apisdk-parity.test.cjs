'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const { callOpenAiCompatible, normalizeEndpoint } = require('../src/ai-client.cjs')
const { UBrowserClient } = require('../src/ubrowser.cjs')
const { UsageStore } = require('../src/usage.cjs')

// Complete 108 top-level `window.utools` API contract from uTools 8.0.2
const UTOOLS_802_TOP_APIS = [
  '__event__', '__tools__',
  'onPluginReady', 'onPluginEnter', 'onPluginOut', 'onPluginDetach', 'onDbPull', 'onScheduleTrigger', 'onMainPush',
  'registerTool',
  'hideMainWindow', 'showMainWindow', 'setExpendHeight', 'setExpandHeight',
  'setSubInput', 'removeSubInput', 'setSubInputValue', 'subInputFocus', 'subInputSelect', 'subInputBlur',
  'createBrowserWindow', 'sendToParent', 'outPlugin',
  'isDarkColors', 'getUser', 'fetchUserServerTemporaryToken',
  'openPayment', 'fetchUserPayments', 'openAccountPurchase', 'openPurchase', 'isPurchasedUser',
  'setFeature', 'removeFeature', 'getFeatures',
  'requestSchedule', 'getSchedules', 'removeSchedule',
  'redirect',
  'getIdleUBrowsers', 'setUBrowserProxy', 'clearUBrowserCache',
  'showNotification', 'showOpenDialog', 'showSaveDialog', 'findInPage', 'stopFindInPage', 'startDrag',
  'screenColorPick', 'screenCapture', 'captureDisplay',
  'getLocalId', 'getNativeId', 'getAppName', 'getAppVersion',
  'getPath', 'getPluginLocalDataPath', 'getPluginTempPath',
  'getFileIcon', 'getFileIconAsync', 'getWindowType',
  'copyFile', 'copyImage', 'copyText',
  'hideMainWindowPasteFile', 'hideMainWindowPasteImage', 'hideMainWindowPasteText', 'hideMainWindowTypeString',
  'getCopyedFiles', 'getCopiedFiles',
  'readCurrentFolderPath', 'readCurrentBrowserUrl',
  'shellOpenItem', 'shellOpenPath', 'shellTrashItem', 'shellShowItemInFolder', 'shellOpenExternal', 'shellBeep',
  'simulateKeyboardTap', 'simulateMouseClick', 'simulateMouseRightClick', 'simulateMouseDoubleClick', 'simulateMouseMove',
  'getCursorScreenPoint', 'getPrimaryDisplay', 'getAllDisplays', 'getDisplayNearestPoint', 'getDisplayMatching',
  'screenToDipPoint', 'dipToScreenPoint', 'screenToDipRect', 'dipToScreenRect', 'desktopCaptureSources',
  'isDev', 'isMacOs', 'isMacOS', 'isWindows', 'isLinux',
  'getCmdHotKey', 'redirectHotKeySetting', 'redirectAiModelsSetting',
  'allAiModels', 'ai',
  'db', 'dbStorage', 'dbCryptoStorage',
  'ubrowser', 'sharp', 'runFFmpeg'
]

test('src/apisdk.cjs exposes 100% (108/108) of uTools 8.0.2 window.utools APIs plus ipcRenderer.sendTo shim', () => {
  const sdkPath = path.join(__dirname, '..', 'src', 'apisdk.cjs')
  const code = fs.readFileSync(sdkPath, 'utf8')
  const sent = []
  const ipcRenderer = {
    on() {},
    once() {},
    send: (...args) => sent.push(args),
    sendSync: () => null,
    invoke: async () => null,
    removeAllListeners() {}
  }
  const sandbox = {
    window: { File: { prototype: {} } },
    global: {},
    process: { once() {}, platform: 'linux', arch: 'x64' },
    setImmediate,
    console,
    __dirname: path.dirname(sdkPath),
    __filename: sdkPath,
    require(mod) {
      if (mod === 'electron') {
        return {
          ipcRenderer,
          nativeImage: null,
          webUtils: { getPathForFile: () => '/mock/file.txt' }
        }
      }
      if (mod.startsWith('./')) return require(path.join(path.dirname(sdkPath), mod))
      return require(mod)
    }
  }
  vm.runInNewContext(code, sandbox)

  const u = sandbox.window.utools
  const present = new Set(Object.getOwnPropertyNames(u))
  const missing = UTOOLS_802_TOP_APIS.filter(name => !present.has(name))
  assert.deepEqual(missing, [], `Missing window.utools APIs: ${missing.join(', ')}`)

  assert.equal(typeof ipcRenderer.sendTo, 'function')
  ipcRenderer.sendTo(42, 'hello', 'world')
  assert.equal(sent.some(args => args[0] === 'plugin.api' && args[1] === 'fitIpcRendererSendTo'), true)

  // Verify sub-objects completeness
  for (const key of ['put', 'get', 'remove', 'bulkDocs', 'allDocs', 'postAttachment', 'getAttachment', 'getAttachmentType', 'replicateStateFromCloud', 'promises']) {
    assert.ok(key in u.db, `missing utools.db.${key}`)
  }
  for (const key of ['setItem', 'getItem', 'removeItem']) {
    assert.ok(key in u.dbStorage, `missing utools.dbStorage.${key}`)
    assert.ok(key in u.dbCryptoStorage, `missing utools.dbCryptoStorage.${key}`)
  }

  // Verify ubrowser getter returns chainable client
  const ub = u.ubrowser
  assert.equal(typeof ub.goto, 'function')
  assert.equal(typeof ub.evaluate, 'function')
  assert.equal(typeof ub.run, 'function')
})

test('UBrowserClient queues chained operations and dispatches to runner', async () => {
  let captured = null
  const ub = new UBrowserClient(async payload => {
    captured = payload
    return { data: ['Orbit Page Title'] }
  })

  const res = await ub
    .userAgent('OrbitTest/1.0')
    .viewport(1280, 720)
    .goto('https://example.com')
    .wait(100)
    .evaluate(() => document.title)
    .run({ show: false })

  assert.deepEqual(res, ['Orbit Page Title'])
  assert.equal(captured.queue.length, 5)
  assert.equal(captured.queue[0].method, 'useragent')
  assert.equal(captured.queue[2].method, 'goto')
  assert.equal(captured.queue[4].method, 'javascript')
})

test('callOpenAiCompatible supports both non-streaming and SSE streaming responses', async () => {
  assert.equal(normalizeEndpoint('https://api.openai.com/v1'), 'https://api.openai.com/v1/chat/completions')
  assert.equal(normalizeEndpoint('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1/chat/completions')

  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello ' } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Orbit!' } }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'pong' } }] }))
      }
    })
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const cfg = { baseUrl: `http://127.0.0.1:${port}/v1`, model: 'mock-gpt', apiKey: 'sk-test' }
    const direct = await callOpenAiCompatible({ modelConfig: cfg, params: { messages: [{ role: 'user', content: 'ping' }] } })
    assert.equal(direct.content, 'pong')

    const deltas = []
    const streamed = await callOpenAiCompatible({
      modelConfig: cfg,
      params: { messages: [{ role: 'user', content: 'hi' }], stream: true },
      onChunk: c => deltas.push(c.content)
    })
    assert.equal(streamed.content, 'Hello Orbit!')
    assert.deepEqual(deltas, ['Hello ', 'Orbit!'])
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('UsageStore persists custom AI models', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ai-models-'))
  try {
    const file = path.join(tmpDir, 'state.json')
    const store = new UsageStore(file)
    const m = store.upsertAiModel({ label: 'Local Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5' })
    assert.ok(m.id)
    const reloaded = new UsageStore(file)
    assert.equal(reloaded.getAiModels().length, 1)
    assert.equal(reloaded.getAiModels()[0].model, 'qwen2.5')
    assert.equal(reloaded.removeAiModel(m.id), true)
    assert.equal(reloaded.getAiModels().length, 0)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
