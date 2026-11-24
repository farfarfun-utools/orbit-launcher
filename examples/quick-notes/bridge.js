const note = document.querySelector('#note')
const status = document.querySelector('#status')
note.value = localStorage.getItem('note') || ''
note.addEventListener('input', () => localStorage.setItem('note', note.value))
document.querySelector('#copy').addEventListener('click', () => {
  status.textContent = utools.copyText(note.value) ? '已复制' : '无法复制'
})
utools.onPluginEnter(() => {
  utools.setExpandHeight(352)
  utools.setSubInput(({ text }) => {
    const matches = text ? note.value.split('\n').filter(line => line.includes(text)).length : 0
    status.textContent = text ? `${matches} 行匹配` : ''
  }, '在便笺中查找…', false)
})
