import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS } from './runtime-settings.mjs'
import { summarizeRemoteError } from './remote-error.mjs'
import { restorePipelines, listPipelines, getPipeline, stopPipeline, canStopPipeline, attachLocalFilm } from './pipeline.mjs'

test('default operator locks are off so empty fields stay editable', () => {
  assert.equal(DEFAULT_SETTINGS.lock_presenter, 0)
  assert.equal(DEFAULT_SETTINGS.lock_item, 0)
  assert.equal(DEFAULT_SETTINGS.lock_prompts, 0)
})

test('remote traceback collapses to one line', () => {
  const raw = [
    'Traceback (most recent call last):',
    '  File "C:\\remote.py", line 19, in api',
    'requests.exceptions.ConnectTimeout: HTTPSConnectionPool(host=\'www.autodl.art\', port=443): Max retries exceeded with url: /status (Caused by ConnectTimeoutError(..., \'Connection to www.autodl.art timed out. (connect timeout=60)\')) (exit 1)',
  ].join('\n')
  assert.equal(summarizeRemoteError(new Error(raw)), 'AutoDL 控制面超时（www.autodl.art）')
  assert.equal(summarizeRemoteError(new Error('remote.py timeout')), 'AutoDL 状态超时')
})

test('stop is rejected for finished jobs and allowed for live jobs', async () => {
  const live = { id: 'pipe_live', status: 'running', log: [] }
  const done = { id: 'pipe_done', status: 'failed', log: [] }
  assert.equal(canStopPipeline(live, {}), true)
  assert.equal(canStopPipeline(done, {}), false)
  assert.equal(canStopPipeline(done, { activeId: 'pipe_done', pendingIds: [] }), true)
  await assert.rejects(() => stopPipeline({ pipeline: done, persist: async () => {} }), (err) => err.code === 'H3_JOB_NOT_STOPPABLE' && err.status === 409)
  const persisted = []
  await stopPipeline({ pipeline: live, persist: async (row) => persisted.push(row.status) })
  assert.equal(live.status, 'stopping')
  assert.deepEqual(persisted, ['stopping'])
})

test('restore interrupts live jobs but does not rewrite a finished job without a film', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'h3-restore-'))
  await writeFile(join(dir, 'live.pipeline.json'), JSON.stringify({
    id: 'pipe_live',
    session: 'live',
    status: 'stopping',
    stage: 'render',
    updatedAt: '2026-09-16T13:00:00.000Z',
    log: [],
  }))
  await writeFile(join(dir, 'done.pipeline.json'), JSON.stringify({
    id: 'pipe_done',
    session: 'done',
    status: 'failed',
    stage: 'render',
    updatedAt: '2026-09-16T12:00:00.000Z',
    error: 'fetch failed',
    log: [],
  }))
  await restorePipelines(dir)
  assert.equal(getPipeline('pipe_live').status, 'interrupted')
  assert.equal(getPipeline('pipe_done').status, 'failed')
  assert.equal(getPipeline('pipe_done').error, 'fetch failed')
  assert.ok(listPipelines().length >= 2)
  const tiny = { id: 'pipe_tiny', session: 'tiny', status: 'failed', log: [] }
  await writeFile(join(dir, 'tiny.mp4'), 'not-a-film')
  tiny.session = 'tiny'
  const same = await attachLocalFilm(dir, tiny)
  assert.equal(same.status, 'failed')
  await rm(dir, { recursive: true, force: true })
})
