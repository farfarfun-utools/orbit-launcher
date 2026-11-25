'use strict'

const http = require('node:http')

const DEFAULT_MCP_PORT = 33128
const MAX_BODY_BYTES = 1_048_576

class LocalMcpServer {
  constructor({ getTools, callTool }) {
    this.getTools = getTools
    this.callTool = callTool
    this.server = null
    this.port = DEFAULT_MCP_PORT
    this.running = false
    this.lastError = null
    this.requestCount = 0
  }

  getStatus() {
    return {
      running: this.running,
      port: this.port,
      endpoint: this.running ? `http://127.0.0.1:${this.port}/mcp` : '',
      lastError: this.lastError,
      requestCount: this.requestCount
    }
  }

  async start(port = DEFAULT_MCP_PORT) {
    const cleanPort = Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_MCP_PORT
    if (this.running && this.port === cleanPort) return this.getStatus()
    await this.stop()
    this.port = cleanPort
    this.lastError = null

    return new Promise(resolve => {
      const server = http.createServer((req, res) => {
        this._handleHttp(req, res).catch(err => {
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: err.message } }))
          }
        })
      })

      server.once('error', err => {
        this.running = false
        this.server = null
        this.lastError = err.message
        resolve(this.getStatus())
      })

      server.listen(cleanPort, '127.0.0.1', () => {
        this.server = server
        this.running = true
        this.lastError = null
        resolve(this.getStatus())
      })
    })
  }

  async stop() {
    if (!this.server) {
      this.running = false
      return this.getStatus()
    }
    const srv = this.server
    this.server = null
    this.running = false
    await new Promise(resolve => {
      try {
        srv.close(() => resolve())
      } catch {
        resolve()
      }
    })
    return this.getStatus()
  }

  async _handleHttp(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health' || url.pathname === '/mcp')) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        name: 'orbit-mcp-server',
        protocol: 'mcp-streamable-http',
        status: 'ok',
        toolsCount: (await Promise.resolve(this.getTools())).length
      }))
      return
    }

    if (req.method !== 'POST' || (url.pathname !== '/mcp' && url.pathname !== '/')) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'Not Found' }))
      return
    }

    const body = await new Promise((resolve, reject) => {
      const chunks = []
      let total = 0
      req.on('data', chunk => {
        total += chunk.length
        if (total > MAX_BODY_BYTES) {
          reject(new Error('Request body too large'))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })

    let rpc
    try {
      rpc = JSON.parse(body)
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }))
      return
    }

    this.requestCount += 1
    const reply = await this.handleRpc(rpc)
    if (reply === null) {
      res.writeHead(202)
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(reply))
  }

  async handleRpc(rpc) {
    if (!rpc || typeof rpc !== 'object' || typeof rpc.method !== 'string') {
      return { jsonrpc: '2.0', id: rpc?.id ?? null, error: { code: -32600, message: 'Invalid Request' } }
    }
    const id = rpc.id ?? null

    // Notifications (no id) require no JSON-RPC response body
    if (rpc.method === 'notifications/initialized' || (rpc.id === undefined && rpc.method.startsWith('notifications/'))) {
      return null
    }

    if (rpc.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: {
            tools: { listChanged: false }
          },
          serverInfo: {
            name: 'Orbit',
            version: '0.6.0'
          }
        }
      }
    }

    if (rpc.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} }
    }

    if (rpc.method === 'tools/list') {
      const tools = await Promise.resolve(this.getTools())
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: tools.map(t => ({
            name: t.name,
            description: t.description || t.name,
            inputSchema: t.inputSchema || { type: 'object', properties: {} }
          }))
        }
      }
    }

    if (rpc.method === 'tools/call') {
      const name = rpc.params?.name
      const args = rpc.params?.arguments && typeof rpc.params.arguments === 'object' ? rpc.params.arguments : {}
      if (typeof name !== 'string' || !name) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing tool name' } }
      }
      try {
        const output = await Promise.resolve(this.callTool(name, args))
        const text = typeof output === 'string' ? output : JSON.stringify(output, null, 2)
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text }],
            isError: false
          }
        }
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: String(err?.message || err) }],
            isError: true
          }
        }
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${rpc.method}` }
    }
  }
}

module.exports = {
  DEFAULT_MCP_PORT,
  LocalMcpServer
}
