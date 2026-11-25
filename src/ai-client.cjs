'use strict'

function normalizeEndpoint(baseUrl) {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '')
  if (!clean) return ''
  if (clean.endsWith('/chat/completions')) return clean
  if (clean.endsWith('/v1')) return `${clean}/chat/completions`
  return `${clean}/v1/chat/completions`
}

async function callOpenAiCompatible({ modelConfig, params = {}, signal, onChunk }) {
  if (!modelConfig || !modelConfig.baseUrl) {
    throw new Error('尚未配置 AI 模型，请在「管理中心 → AI Agent / AI 模型」中添加模型配置')
  }
  const url = normalizeEndpoint(modelConfig.baseUrl)
  const isStream = Boolean(params.stream && typeof onChunk === 'function')
  const headers = { 'Content-Type': 'application/json' }
  if (modelConfig.apiKey) headers.Authorization = `Bearer ${modelConfig.apiKey}`

  const body = {
    model: modelConfig.model || params.model || 'gpt-4o-mini',
    messages: Array.isArray(params.messages) ? params.messages : [],
    stream: isStream
  }
  if (Array.isArray(params.tools) && params.tools.length) body.tools = params.tools
  if (typeof params.temperature === 'number') body.temperature = params.temperature

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal
  })
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`AI 请求失败 (${res.status}): ${errText.slice(0, 240)}`)
  }

  if (!isStream) {
    const json = await res.json()
    const msg = json?.choices?.[0]?.message || {}
    return {
      role: msg.role || 'assistant',
      content: msg.content ?? '',
      reasoning_content: msg.reasoning_content ?? undefined,
      tool_calls: msg.tool_calls ?? undefined
    }
  }

  const reader = res.body?.getReader()
  if (!reader) return { role: 'assistant', content: '' }
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let fullContent = ''
  let fullReasoning = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() || ''
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      try {
        const parsed = JSON.parse(payload)
        const delta = parsed?.choices?.[0]?.delta || {}
        if (delta.content) fullContent += delta.content
        if (delta.reasoning_content) fullReasoning += delta.reasoning_content
        onChunk({
          content: delta.content || '',
          reasoning_content: delta.reasoning_content || undefined,
          tool_calls: delta.tool_calls || undefined
        })
      } catch { /* ignore malformed SSE chunk */ }
    }
  }

  return {
    role: 'assistant',
    content: fullContent,
    reasoning_content: fullReasoning || undefined
  }
}

module.exports = {
  callOpenAiCompatible,
  normalizeEndpoint
}
