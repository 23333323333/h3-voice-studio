const ACTIVE = new Set(['queued', 'uploading', 'submitting', 'running', 'stopping'])
const BUSY = new Set(['uploading', 'submitting', 'running', 'stopping'])

function queueError(message, code, status = 409) {
  const err = new Error(message)
  err.code = code
  err.status = status
  return err
}

export class H3JobQueue {
  constructor(options = {}) {
    this.maxActive = 1
    this.maxQueued = Math.max(1, Number(options.maxQueued) || 8)
    this.pending = []
    this.activeId = null
    this.stopping = false
    this.pumpScheduled = false
    this.runJob = typeof options.runJob === 'function' ? options.runJob : null
    this.getJob = typeof options.getJob === 'function' ? options.getJob : null
    this.onChange = typeof options.onChange === 'function' ? options.onChange : null
    this.idleWaiters = []
  }

  configure({ maxQueued } = {}) {
    if (maxQueued != null) {
      const next = Number(maxQueued)
      if (!Number.isInteger(next) || next < 1 || next > 32) {
        throw queueError('h3_max_queued_jobs must be 1..32', 'RUNTIME_SETTINGS_INVALID', 400)
      }
      this.maxQueued = next
    }
  }

  notifyWaiters() {
    if (this.pumpScheduled || this.activeId || this.pending.length) return
    const waiters = this.idleWaiters.splice(0)
    for (const resolve of waiters) resolve()
  }

  whenIdle() {
    if (!this.pumpScheduled && !this.activeId && this.pending.length === 0) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  stats() {
    return {
      active: this.activeId ? 1 : 0,
      queued: this.pending.length,
      maxActive: this.maxActive,
      maxQueued: this.maxQueued,
      activeId: this.activeId,
      pendingIds: [...this.pending],
    }
  }

  position(id) {
    const index = this.pending.indexOf(id)
    return index < 0 ? 0 : index + 1
  }

  snapshot(jobs = []) {
    const stats = this.stats()
    const rows = jobs.map((job) => ({
      ...job,
      queue: {
        position: job.id === this.activeId ? 0 : this.position(job.id),
        slot: job.id === this.activeId ? 'active' : (this.pending.includes(job.id) ? 'queued' : 'idle'),
        ...stats,
      },
    }))
    return { ...stats, jobs: rows }
  }

  async enqueue(id) {
    if (this.stopping) throw queueError('queue is shutting down', 'H3_QUEUE_STOPPING', 503)
    if (!this.runJob || !this.getJob) throw queueError('queue is not wired', 'H3_QUEUE_NOT_WIRED', 500)
    if (this.activeId === id || this.pending.includes(id)) return this.stats()
    const job = this.getJob(id)
    if (!job) throw queueError('pipeline missing', 'H3_JOB_NOT_FOUND', 404)
    if (!ACTIVE.has(job.status) && job.status !== 'queued') {
      throw queueError('job cannot be queued from status ' + job.status, 'H3_JOB_NOT_QUEUABLE', 409)
    }
    if (this.activeId && this.pending.length >= this.maxQueued) {
      throw queueError('H3 queue is full', 'H3_QUEUE_FULL', 429)
    }
    if (this.activeId) this.pending.push(id)
    else this.activeId = id
    await this.onChange?.(id, { event: 'queued', queue: this.stats() })
    this.schedulePump()
    return this.stats()
  }

  schedulePump() {
    if (this.pumpScheduled) return
    this.pumpScheduled = true
    queueMicrotask(() => {
      this.pumpScheduled = false
      const running = this.pump()
      running.finally(() => this.notifyWaiters())
      running.catch((err) => {
        console.error(JSON.stringify({
          event: 'h3-queue-pump-failed',
          error: err.message,
          code: err.code || 'H3_QUEUE_PUMP_FAILED',
        }))
      })
    })
  }

  async pump() {
    while (!this.stopping && this.activeId) {
      const id = this.activeId
      const job = this.getJob(id)
      if (!job) {
        this.activeId = this.pending.shift() || null
        continue
      }
      if (BUSY.has(job.status)) return
      if (job.status !== 'queued') {
        this.activeId = this.pending.shift() || null
        continue
      }
      try {
        await this.runJob(id)
      } catch (err) {
        console.error(JSON.stringify({
          event: 'h3-queue-job-failed',
          id,
          error: err.message,
          code: err.code || 'H3_JOB_FAILED',
        }))
      }
      if (this.activeId === id) this.activeId = this.pending.shift() || null
    }
  }

  async cancel(id, { interruptActive } = {}) {
    if (this.pending.includes(id)) {
      this.pending = this.pending.filter((item) => item !== id)
      await this.onChange?.(id, { event: 'canceled-queued', queue: this.stats() })
      this.notifyWaiters()
      return { canceled: 'queued', queue: this.stats() }
    }
    if (this.activeId === id) {
      await interruptActive?.(id)
      await this.onChange?.(id, { event: 'stop-requested', queue: this.stats() })
      return { canceled: 'active', queue: this.stats() }
    }
    throw queueError('job is not in the H3 queue', 'H3_JOB_NOT_IN_QUEUE', 409)
  }
}
