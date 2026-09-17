import assert from 'node:assert/strict'
import test from 'node:test'
import { ensureInstancePoweredForCompose, autodlIsRunning } from './auto-power.mjs'

function mockDeps({ statusSeq, featureOn = true, powerOnCalls = [] }) {
  let i = 0
  return {
    runRemote: async (args) => {
      if (args[0] === '--power-on') {
        powerOnCalls.push(args)
        return { out: JSON.stringify({ instance: 'x', status: 'starting' }) }
      }
      const status = statusSeq[Math.min(i, statusSeq.length - 1)]
      i += 1
      return { out: JSON.stringify({ instance: 'x', status }) }
    },
    parseStatus: (out) => JSON.parse(out.split(/\n/).find((l) => l.includes('"instance"')) || out),
    persist: async () => {},
    featureEnabled: (id) => id === 'power_on' && featureOn,
  }
}

test('skips when already running', async () => {
  const calls = []
  const deps = mockDeps({ statusSeq: ['running'], powerOnCalls: calls })
  const pipeline = { log: [] }
  const got = await ensureInstancePoweredForCompose(pipeline, deps, { waitForRunning: true })
  assert.equal(got.status, 'running')
  assert.equal(calls.length, 0)
  assert.equal(pipeline.lastAction, undefined)
})

test('enqueue kick requests power-on when shutdown', async () => {
  const calls = []
  const deps = mockDeps({ statusSeq: ['shutdown'], powerOnCalls: calls })
  const pipeline = { log: [] }
  await ensureInstancePoweredForCompose(pipeline, deps, { waitForRunning: false })
  assert.equal(calls.length, 1)
  assert.equal(pipeline.lastAction, 'auto_power_on_requested')
})

test('feature off fails wait path with Chinese error', async () => {
  const deps = mockDeps({ statusSeq: ['shutdown'], featureOn: false })
  const pipeline = { log: [] }
  await assert.rejects(
    () => ensureInstancePoweredForCompose(pipeline, deps, { waitForRunning: true }),
    (err) => err.code === 'POWER_ON_DISABLED' && /开机功能已关闭/.test(err.message),
  )
})

test('wait path polls until running', async () => {
  const calls = []
  const deps = mockDeps({ statusSeq: ['shutdown', 'starting', 'running'], powerOnCalls: calls })
  const pipeline = { log: [] }
  const got = await ensureInstancePoweredForCompose(pipeline, deps, { waitForRunning: true, waitMs: 20000, pollMs: 10 })
  assert.equal(got.status, 'running')
  assert.equal(calls.length, 1)
  assert.equal(pipeline.lastAction, 'auto_power_on_ready')
})

test('timeout yields Chinese INSTANCE_NOT_READY', async () => {
  const deps = mockDeps({ statusSeq: ['shutdown', 'starting', 'starting'] })
  const pipeline = { log: [] }
  await assert.rejects(
    () => ensureInstancePoweredForCompose(pipeline, deps, { waitForRunning: true, waitMs: 30, pollMs: 5 }),
    (err) => err.code === 'INSTANCE_NOT_READY' && /已请求开机但仍未就绪/.test(err.message),
  )
})

test('autodlIsRunning helper', () => {
  assert.equal(autodlIsRunning('running'), true)
  assert.equal(autodlIsRunning({ status: 'shutdown' }), false)
})
