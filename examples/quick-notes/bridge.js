'use strict'

const STORAGE_KEY = 'orbit-quick-notes:content'
let pendingAction = null
let handleEnter = null
let currentNoteEl = null

function loadSaved() {
  const fromDb = utools.dbStorage?.getItem(STORAGE_KEY)
  if (typeof fromDb === 'string') return fromDb
  try { return localStorage.getItem('note') || '' } catch { return '' }
}

function saveNote(value) {
  utools.dbStorage?.setItem(STORAGE_KEY, value)
  try { localStorage.setItem('note', value) } catch { /* ignore */ }
}

utools.onPluginEnter(action => {
  if (handleEnter) handleEnter(action)
  else pendingAction = action
})

utools.onPluginOut(() => {
  if (currentNoteEl) saveNote(currentNoteEl.value)
})

window.addEventListener('DOMContentLoaded', () => {
  const note = document.querySelector('#note')
  const status = document.querySelector('#status')
  const meta = document.querySelector('#meta')
  currentNoteEl = note

  const syncTheme = () => {
    document.documentElement.dataset.theme = utools.isDarkColors() ? 'dark' : 'light'
  }
  const updateMeta = () => {
    const text = note.value
    const lines = text ? text.split(/\r?\n/).length : 0
    meta.textContent = `${text.length} 字符 · ${lines} 行`
  }

  syncTheme()
  note.value = loadSaved()
  updateMeta()

  note.addEventListener('input', () => {
    saveNote(note.value)
    updateMeta()
  })

  document.querySelector('#copy').addEventListener('click', () => {
    status.textContent = utools.copyText(note.value) ? '已复制到剪贴板' : '无法复制'
  })

  document.querySelector('#clear').addEventListener('click', () => {
    if (!note.value) return
    note.value = ''
    saveNote('')
    updateMeta()
    status.textContent = '已清空便笺'
    note.focus()
  })

  handleEnter = ({ code, type, payload }) => {
    syncTheme()
    utools.setExpendHeight(380)
    if (code === 'quick-append' && type === 'regex' && typeof payload === 'string') {
      const content = payload.replace(/^(?:note|记)[:：]\s*/i, '').trim()
      if (content) {
        note.value = note.value ? `${note.value.replace(/\s+$/, '')}\n${content}` : content
        saveNote(note.value)
        updateMeta()
        status.textContent = '已追加一条新摘录'
      }
    }
    utools.setSubInput(({ text }) => {
      const trimmed = text.trim()
      if (!trimmed) {
        status.textContent = ''
        return
      }
      const matches = note.value.split(/\r?\n/).filter(line => line.toLocaleLowerCase().includes(trimmed.toLocaleLowerCase())).length
      status.textContent = `${matches} 行匹配`
    }, '在便笺中查找…', false)
  }

  if (pendingAction) {
    const act = pendingAction
    pendingAction = null
    handleEnter(act)
  }
})
