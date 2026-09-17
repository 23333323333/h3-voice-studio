import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, snapshotOf, validateRuntimeSettings, saveRuntimeSettings, loadRuntimeSettings } from './runtime-settings.mjs'
import { H3JobQueue } from './job-queue.mjs'
import { planPrompts, dryRunGraphShape } from './prompt-plan.mjs'

test('runtime settings reject extra keys and parallel H3', () => {
  assert.equal(validateRuntimeSettings({ ...DEFAULT_SETTINGS }).h3_max_active_jobs, 1)
  assert.throws(() => validateRuntimeSettings({ ...DEFAULT_SETTINGS, unknown: 1 }), /unknown runtime setting/)
  assert.throws(() => validateRuntimeSettings({ ...DEFAULT_SETTINGS, h3_max_active_jobs: 2 }), /single-card|must be in \[1, 1\]/)
  assert.throws(() => validateRuntimeSettings({ ...DEFAULT_SETTINGS, planner_backend: 'openai' }), /not connected/)
  assert.throws(() => validateRuntimeSettings({ ...DEFAULT_SETTINGS, planner_model: 'gpt' }), /does not take a model id/)
})

test('settings snapshot roundtrip keeps revision', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'h3-settings-'))
  const file = join(dir, 'runtime-settings.json')
  const saved = await saveRuntimeSettings(file, { ...DEFAULT_SETTINGS, max_segments: 8, h3_max_queued_jobs: 3 })
  const loaded = await loadRuntimeSettings(file)
  assert.equal(loaded.revision, saved.revision)
  assert.equal(loaded.settings.max_segments, 8)
  assert.equal(loaded.settings.h3_max_queued_jobs, 3)
  await rm(dir, { recursive: true, force: true })
})

test('corrupt settings fail closed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'h3-settings-bad-'))
  const file = join(dir, 'runtime-settings.json')
  await writeFile(file, JSON.stringify({ schema_version: 99, revision: 'x', settings: DEFAULT_SETTINGS }))
  await assert.rejects(() => loadRuntimeSettings(file), /schema_version/)
  await rm(dir, { recursive: true, force: true })
})

test('settings auto-heal missing chain_seed_random', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'h3-settings-heal-'))
  const file = join(dir, 'runtime-settings.json')
  const partial = { ...DEFAULT_SETTINGS }
  delete partial.chain_seed_random
  await writeFile(file, JSON.stringify({ schema_version: 1, revision: 'stale', settings: partial }))
  const loaded = await loadRuntimeSettings(file)
  assert.equal(loaded.settings.chain_seed_random, 0)
  assert.notEqual(loaded.revision, 'stale')
  await rm(dir, { recursive: true, force: true })
})

test('plan follows brief lines and honors max_segments / seconds', () => {
  const three = planPrompts({ brief: '第一段。\n第二段。\n第三段。', settings: { ...DEFAULT_SETTINGS, max_segments: 12, seconds_per_segment: 7, timing_mode: 'fixed' } })
  assert.equal(three.prompts.length, 3)
  assert.deepEqual(three.seconds, [7, 7, 7])
  assert.equal(three.backend, 'template-v2')
  assert.throws(() => planPrompts({ brief: 'a\nb\nc', settings: { ...DEFAULT_SETTINGS, max_segments: 2 } }), /raise max_segments/)
  const report = dryRunGraphShape(three.prompts, { seconds: three.seconds, width: 480, height: 864 })
  assert.equal(report.segments, 3)
  assert.equal(report.videoSockets, 0)
})

test('single-card queue serializes jobs and rejects overflow', async () => {
  const jobs = new Map()
  const events = []
  const queue = new H3JobQueue({
    maxQueued: 1,
    getJob: (id) => jobs.get(id),
    runJob: async (id) => {
      jobs.get(id).status = 'running'
      events.push('run:' + id)
      await new Promise((resolve) => setTimeout(resolve, 20))
      jobs.get(id).status = 'delivered'
    },
  })
  jobs.set('a', { id: 'a', status: 'queued' })
  jobs.set('b', { id: 'b', status: 'queued' })
  jobs.set('c', { id: 'c', status: 'queued' })
  await queue.enqueue('a')
  await queue.enqueue('b')
  await assert.rejects(() => queue.enqueue('c'), /full/)
  await queue.whenIdle()
  assert.deepEqual(events, ['run:a', 'run:b'])
  assert.equal(jobs.get('a').status, 'delivered')
  assert.equal(jobs.get('b').status, 'delivered')
})

test('queued job can be canceled before GPU', async () => {
  const jobs = new Map()
  const queue = new H3JobQueue({
    maxQueued: 8,
    getJob: (id) => jobs.get(id),
    runJob: async (id) => {
      jobs.get(id).status = 'running'
      await new Promise((resolve) => setTimeout(resolve, 30))
      jobs.get(id).status = 'delivered'
    },
  })
  jobs.set('a', { id: 'a', status: 'queued' })
  jobs.set('b', { id: 'b', status: 'queued' })
  await queue.enqueue('a')
  await queue.enqueue('b')
  const canceled = await queue.cancel('b')
  assert.equal(canceled.canceled, 'queued')
  await queue.whenIdle()
  assert.equal(jobs.get('a').status, 'delivered')
  assert.equal(jobs.get('b').status, 'queued')
})

test('snapshot revision is stable for the same payload', () => {
  const a = snapshotOf({ ...DEFAULT_SETTINGS })
  const b = snapshotOf({ ...DEFAULT_SETTINGS })
  assert.equal(a.revision, b.revision)
  assert.match(a.revision, /^[a-f0-9]{64}$/)
})

test('chain_seed_random and timing_mode validate', () => {
  const on = validateRuntimeSettings({ ...DEFAULT_SETTINGS, chain_seed_random: 1, timing_mode: 'auto' })
  assert.equal(on.chain_seed_random, 1)
  assert.equal(on.timing_mode, 'auto')
  assert.throws(() => validateRuntimeSettings({ ...DEFAULT_SETTINGS, timing_mode: 'magic' }), /timing_mode/)
  assert.throws(() => validateRuntimeSettings({ ...DEFAULT_SETTINGS, chain_seed_random: 2 }), /chain_seed_random/)
})

test('auto timing allocates by dialogue; fixed uses seconds_per_segment', async () => {
  const { resolveComposeSeconds } = await import('./prompt-plan.mjs')
  const auto = planPrompts({
    brief: '短。\n这一段台词明显更长一些，用来拉开自动分配的秒数差异，继续加字。',
    settings: { ...DEFAULT_SETTINGS, timing_mode: 'auto', seconds_per_segment: 8 },
  })
  assert.equal(auto.prompts.length, 2)
  assert.notDeepEqual(auto.seconds, [8, 8])
  assert.ok(auto.seconds.every((s) => s >= 4 && s <= 15))
  const fixed = planPrompts({
    brief: '短。\n这一段台词明显更长一些，用来拉开自动分配的秒数差异，继续加字。',
    settings: { ...DEFAULT_SETTINGS, timing_mode: 'fixed', seconds_per_segment: 9 },
  })
  assert.deepEqual(fixed.seconds, [9, 9])
  const composed = resolveComposeSeconds(auto.prompts, { ...DEFAULT_SETTINGS, timing_mode: 'auto' })
  assert.equal(composed.length, auto.prompts.length)
  assert.ok(composed.every((s) => s >= 4 && s <= 15))
  const composedFixed = resolveComposeSeconds(auto.prompts, { ...DEFAULT_SETTINGS, timing_mode: 'fixed', seconds_per_segment: 6 })
  assert.deepEqual(composedFixed, [6, 6])
})
