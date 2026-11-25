'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { LocalMcpServer } = require('../src/mcp-server.cjs')
const { PluginScheduler, matchesCron, validateCron } = require('../src/scheduler.cjs')
const { UsageStore } = require('../src/usage.cjs')

function postJson(port, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data)
      }
    }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve({ status: res.statusCode, json: raw ? JSON.parse(raw) : null })
      })
    })
    req.on('error', reject)
    req.write(data)
    req.end()
  })
}

test('LocalMcpServer serves MCP initialize, tools/list, and tools/call over HTTP', async () => {
  const srv = new LocalMcpServer({
    getTools: () => [
      {
        name: 'echo_tool',
        description: 'Echoes input text',
        inputSchema: { type: 'object', properties: { msg: { type: 'string' } } }
      }
    ],
    callTool: async (name, args) => {
      if (name === 'echo_tool') return { echoed: args.msg }
      throw new Error(`unknown tool ${name}`)
    }
  })

  const port = 34500 + Math.floor(Math.random() * 1000)
  const status = await srv.start(port)
  assert.equal(status.running, true)
  assert.equal(status.endpoint, `http://127.0.0.1:${port}/mcp`)

  try {
    const init = await postJson(port, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    assert.equal(init.status, 200)
    assert.equal(init.json.result.serverInfo.name, 'Orbit')

    const list = await postJson(port, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.equal(list.json.result.tools[0].name, 'echo_tool')

    const call = await postJson(port, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'echo_tool', arguments: { msg: 'uTools 8.0.2' } }
    })
    assert.equal(call.json.result.isError, false)
    assert.match(call.json.result.content[0].text, /uTools 8\.0\.2/)
  } finally {
    await srv.stop()
  }
  assert.equal(srv.getStatus().running, false)
})

test('PluginScheduler validates 5-field Cron, matches timestamps, and persists schedule runs', async () => {
  assert.equal(validateCron('*/15 * * * *'), true)
  assert.equal(validateCron('0 9 * * 1-5'), true)
  assert.equal(validateCron('bad cron'), false)
  assert.equal(validateCron('70 * * * *'), false)

  const monday9am = new Date(2026, 10, 23, 9, 0, 0) // Mon Nov 23 2026 09:00
  assert.equal(matchesCron('0 9 * * 1-5', monday9am), true)
  assert.equal(matchesCron('*/15 * * * *', monday9am), true)
  assert.equal(matchesCron('5 9 * * 1-5', monday9am), false)

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-sch-'))
  try {
    const store = new UsageStore(path.join(tmpDir, 'state.json'))
    const task = store.upsertSchedule({
      name: '早间同步',
      targetId: 'native:clear',
      cron: '0 9 * * 1-5',
      enabled: true
    })
    assert.ok(task.id)

    const ran = []
    const scheduler = new PluginScheduler({
      getTasks: () => store.getSchedules(),
      onRunTask: async t => { ran.push(t.id) },
      onTaskUpdated: (id, patch) => store.updateScheduleRun(id, patch)
    })

    await scheduler.tick(monday9am)
    assert.deepEqual(ran, [task.id])
    // Second tick in same minute must not double-fire cron
    await scheduler.tick(monday9am)
    assert.deepEqual(ran, [task.id])

    const updated = store.getSchedules()[0]
    assert.equal(updated.runCount, 1)
    assert.equal(updated.lastStatus, 'ok')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
