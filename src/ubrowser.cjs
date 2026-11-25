'use strict'

const CHAIN_METHODS = [
  'goto', 'hide', 'show', 'useragent', 'viewport', 'css', 'press', 'hover',
  'input', 'paste', 'screenshot', 'pdf', 'markdown', 'device', 'end',
  'cookies', 'setCookies', 'removeCookies', 'clearCookies', 'devTools',
  'download', 'scroll', 'focus', 'file', 'value', 'check'
]

function wrapFn(fn, args) {
  return `(() => {
    const fn = ${String(fn)}
    const args = ${JSON.stringify(args)}
    const wrap = val => {
      if (val && (typeof val === 'object' || typeof val === 'function') && typeof val.then === 'function') {
        return val.then(wrap, err => ({ __ubErr: true, message: err?.message || String(err) }))
      }
      return { data: val }
    }
    try { return wrap(fn.apply(null, args)) } catch (err) { return { __ubErr: true, message: err?.message || String(err) } }
  })()`
}

function selectorWaitCode(selector, expected) {
  return wrapFn(function (sel, exp) {
    const isXpath = s => s.startsWith('/') || s.startsWith('(')
    let doc = window.document
    let target = sel
    if (sel.includes('>>')) {
      const parts = sel.split('>>').map(s => s.trim())
      target = parts.pop()
      for (const p of parts) {
        const frame = isXpath(p)
          ? doc.evaluate(p, doc, null, window.XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue
          : doc.querySelector(p)
        doc = frame?.contentDocument
        if (!doc) return !exp
      }
    }
    const node = isXpath(target)
      ? doc.evaluate(target, doc, null, window.XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue
      : doc.querySelector(target)
    return Boolean(node) === exp
  }, [selector, expected])
}

class UBrowserClient {
  constructor(runner) {
    this._queue = []
    this._runner = runner
    for (const method of CHAIN_METHODS) {
      this[method] = (...args) => {
        this._queue.push({ method, args })
        return this
      }
    }
  }

  userAgent(ua) {
    return this.useragent(ua)
  }

  evaluate(fn, ...args) {
    if (typeof fn !== 'function') throw new TypeError('ubrowser.evaluate requires a function')
    this._queue.push({ method: 'javascript', args: [wrapFn(fn, args)] })
    return this
  }

  javascript(code) {
    this._queue.push({ method: 'javascript', args: [String(code ?? '')] })
    return this
  }

  wait(first, second, ...rest) {
    if (typeof first === 'number') {
      this._queue.push({ method: 'wait', args: [Math.max(0, first)] })
      return this
    }
    let timeout = 60_000
    let interval = 300
    let result = true
    if (typeof second === 'number') timeout = second
    else if (typeof second === 'boolean') result = second
    else if (second && typeof second === 'object') {
      if (typeof second.timeout === 'number') timeout = second.timeout
      if (typeof second.interval === 'number') interval = second.interval
      if (typeof second.result === 'boolean') result = second.result
    }
    if (typeof first === 'string') {
      this._queue.push({ method: 'wait', args: [selectorWaitCode(first, result), timeout, interval] })
      return this
    }
    if (typeof first === 'function') {
      this._queue.push({ method: 'wait', args: [wrapFn(first, rest), timeout, interval] })
      return this
    }
    throw new TypeError('ubrowser.wait requires a number, selector string, or function')
  }

  when(first, ...rest) {
    if (typeof first === 'string') {
      const expected = typeof rest[0] === 'boolean' ? rest[0] : true
      this._queue.push({ method: 'when', args: [selectorWaitCode(first, expected)] })
      return this
    }
    if (typeof first === 'function') {
      this._queue.push({ method: 'when', args: [wrapFn(first, rest)] })
      return this
    }
    throw new TypeError('ubrowser.when requires a selector string or function')
  }

  endWhen() {
    this._queue.push({ method: 'end', args: [] })
    return this
  }

  click(selector) {
    return this.evaluate(sel => {
      const el = document.querySelector(sel)
      if (!el) throw new Error(`Element not found: ${sel}`)
      el.click()
      return true
    }, selector)
  }

  mousedown(selector) {
    return this.evaluate(sel => {
      const el = document.querySelector(sel)
      if (!el) throw new Error(`Element not found: ${sel}`)
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      return true
    }, selector)
  }

  mouseup(selector) {
    return this.evaluate(sel => {
      const el = document.querySelector(sel)
      if (!el) throw new Error(`Element not found: ${sel}`)
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }))
      return true
    }, selector)
  }

  dblclick(selector) {
    return this.evaluate(sel => {
      const el = document.querySelector(sel)
      if (!el) throw new Error(`Element not found: ${sel}`)
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
      return true
    }, selector)
  }

  async run(options = {}) {
    if (!this._queue.length) throw new Error('ubrowser has no queued actions')
    const queue = [...this._queue]
    this._queue = []
    if (typeof this._runner !== 'function') {
      throw new Error('ubrowser runner is not attached')
    }
    const res = await this._runner({ options, queue })
    if (res && res.error) {
      const err = new Error(res.message || 'ubrowser execution failed')
      err.data = res.data
      throw err
    }
    return res?.data ?? []
  }
}

module.exports = {
  CHAIN_METHODS,
  UBrowserClient
}
