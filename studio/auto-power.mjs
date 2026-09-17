/** AutoDL auto power-on for compose/render queue jobs only. */

export function autodlStatusOf(parsed) {
  return String(parsed?.status || '').trim().toLowerCase()
}

export function autodlIsRunning(statusOrParsed) {
  const st = typeof statusOrParsed === 'string' ? statusOrParsed : autodlStatusOf(statusOrParsed)
  return st === 'running'
}

export function autodlIsBooting(statusOrParsed) {
  const st = typeof statusOrParsed === 'string' ? statusOrParsed : autodlStatusOf(statusOrParsed)
  return st === 'starting' || st === 'booting' || st === 'powering_on'
}

/**
 * @param {object} pipeline
 * @param {object} deps
 * @param {() => Promise<{out:string}>} deps.runRemote
 * @param {(out:string) => object} deps.parseStatus
 * @param {(row:object) => Promise<any>} deps.persist
 * @param {(id:string) => boolean} deps.featureEnabled
 * @param {boolean} [opts.waitForRunning]
 * @param {number} [opts.waitMs]
 * @param {number} [opts.pollMs]
 */
export async function ensureInstancePoweredForCompose(pipeline, deps, opts = {}) {
  const waitForRunning = opts.waitForRunning === true
  const waitMs = Number(opts.waitMs || 240000)
  const pollMs = Number(opts.pollMs || 5000)
  const { runRemote, parseStatus, persist, featureEnabled } = deps

  let parsed
  try {
    const { out } = await runRemote([], 15000)
    parsed = parseStatus(out)
  } catch (err) {
    parsed = { status: 'unknown', error: err.message || String(err) }
  }
  let st = autodlStatusOf(parsed)
  if (st === 'running') return parsed

  if (!featureEnabled('power_on')) {
    if (!waitForRunning) return parsed
    const err = new Error('开机功能已关闭，请先开机')
    err.code = 'POWER_ON_DISABLED'
    err.status = 403
    throw err
  }

  if (!autodlIsBooting(st)) {
    pipeline.lastAction = 'auto_power_on_requested'
    pipeline.log = pipeline.log || []
    pipeline.log.push({ t: new Date().toISOString(), note: 'auto_power_on_requested', autodl: st || 'unknown' })
    await persist(pipeline)
    try {
      await runRemote(['--power-on'], 60000)
    } catch (err) {
      pipeline.log.push({ t: new Date().toISOString(), note: 'auto_power_on_call_error: ' + (err.message || String(err)) })
      await persist(pipeline)
      if (!waitForRunning) return parsed
    }
  } else {
    pipeline.lastAction = 'auto_power_on_requested'
    pipeline.log = pipeline.log || []
    pipeline.log.push({ t: new Date().toISOString(), note: 'auto_power_on_already_booting', autodl: st })
    await persist(pipeline)
  }

  if (!waitForRunning) return parsed

  const started = Date.now()
  while (Date.now() - started < waitMs) {
    if (pipeline.stopRequested) throw new Error('stopped by operator')
    await new Promise((r) => setTimeout(r, pollMs))
    try {
      const { out } = await runRemote([], 15000)
      parsed = parseStatus(out)
      st = autodlStatusOf(parsed)
      if (st === 'running') {
        pipeline.lastAction = 'auto_power_on_ready'
        pipeline.log.push({ t: new Date().toISOString(), note: 'auto_power_on_ready' })
        await persist(pipeline)
        return parsed
      }
    } catch (_) {
      // keep polling
    }
  }
  const err = new Error('实例未开机，已请求开机但仍未就绪')
  err.code = 'INSTANCE_NOT_READY'
  err.status = 503
  throw err
}
