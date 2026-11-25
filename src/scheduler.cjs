'use strict'

function matchesCronField(expr, value, min, max) {
  if (typeof expr !== 'string' || !expr.trim()) return false
  const parts = expr.trim().split(',')
  for (const part of parts) {
    const stepSplit = part.split('/')
    if (stepSplit.length > 2) return false
    const step = stepSplit.length === 2 ? Number.parseInt(stepSplit[1], 10) : 1
    if (!Number.isInteger(step) || step <= 0) return false
    const base = stepSplit[0]
    if (base === '*') {
      if ((value - min) % step === 0) return true
      continue
    }
    if (base.includes('-')) {
      const [sStr, eStr] = base.split('-')
      const s = Number.parseInt(sStr, 10)
      const e = Number.parseInt(eStr, 10)
      if (!Number.isInteger(s) || !Number.isInteger(e) || s < min || e > max || s > e) return false
      if (value >= s && value <= e && (value - s) % step === 0) return true
      continue
    }
    const exact = Number.parseInt(base, 10)
    if (!Number.isInteger(exact) || exact < min || exact > max) return false
    if (value === exact) return true
  }
  return false
}

function validateCron(cronExpr) {
  if (typeof cronExpr !== 'string') return false
  const fields = cronExpr.trim().split(/\s+/)
  if (fields.length !== 5) return false
  const bounds = [
    [0, 59], // minute
    [0, 23], // hour
    [1, 31], // day of month
    [1, 12], // month
    [0, 7]   // day of week (0 or 7 = Sunday)
  ]
  return fields.every((field, idx) => {
    const [min, max] = bounds[idx]
    for (let v = min; v <= max; v += 1) {
      if (matchesCronField(field, v, min, max)) return true
    }
    return false
  })
}

function matchesCron(cronExpr, date = new Date()) {
  if (typeof cronExpr !== 'string') return false
  const fields = cronExpr.trim().split(/\s+/)
  if (fields.length !== 5) return false
  const minute = date.getMinutes()
  const hour = date.getHours()
  const day = date.getDate()
  const month = date.getMonth() + 1
  const dow = date.getDay() // 0..6

  return (
    matchesCronField(fields[0], minute, 0, 59) &&
    matchesCronField(fields[1], hour, 0, 23) &&
    matchesCronField(fields[2], day, 1, 31) &&
    matchesCronField(fields[3], month, 1, 12) &&
    (matchesCronField(fields[4], dow, 0, 7) || (dow === 0 && matchesCronField(fields[4], 7, 0, 7)))
  )
}

class PluginScheduler {
  constructor({ getTasks, onRunTask, onTaskUpdated }) {
    this.getTasks = getTasks
    this.onRunTask = onRunTask
    this.onTaskUpdated = onTaskUpdated
    this.timer = null
    this.lastMinuteKey = ''
  }

  start() {
    if (this.timer) return
    this.timer = setInterval(() => {
      this.tick(new Date()).catch(() => {})
    }, 15_000)
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  stop() {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
  }

  async tick(now = new Date()) {
    const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`
    const isNewMinute = minuteKey !== this.lastMinuteKey
    this.lastMinuteKey = minuteKey

    const tasks = this.getTasks() || []
    for (const task of tasks) {
      if (!task.enabled) continue
      let due = false
      if (task.cron) {
        due = isNewMinute && matchesCron(task.cron, now)
      } else if (Number.isFinite(task.intervalMinutes) && task.intervalMinutes > 0) {
        const elapsedMs = now.getTime() - (task.lastRunAt || 0)
        due = elapsedMs >= task.intervalMinutes * 60_000
      }
      if (due) {
        await this.runTask(task, now.getTime())
      }
    }
  }

  async runTask(task, nowMs = Date.now()) {
    try {
      await Promise.resolve(this.onRunTask(task))
      this.onTaskUpdated?.(task.id, {
        lastRunAt: nowMs,
        lastStatus: 'ok',
        runCount: (task.runCount || 0) + 1
      })
      return { ok: true }
    } catch (err) {
      this.onTaskUpdated?.(task.id, {
        lastRunAt: nowMs,
        lastStatus: `error: ${err?.message || err}`,
        runCount: (task.runCount || 0) + 1
      })
      return { ok: false, error: err?.message || String(err) }
    }
  }
}

module.exports = {
  PluginScheduler,
  matchesCron,
  matchesCronField,
  validateCron
}
