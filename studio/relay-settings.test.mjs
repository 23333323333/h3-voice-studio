import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveRelay, loadRelay, publicRelay, extractModelIds, relayCredential } from './relay-settings.mjs'
import { DEFAULT_SETTINGS, validateRuntimeSettings } from './runtime-settings.mjs'

test('relay public view never returns api key', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'h3-relay-'))
  const file = join(dir, 'relay-settings.json')
  const secretFile = join(dir, 'relay-secret.json')
  const saved = await saveRelay(file, secretFile, { provider: 'openai', base_url: 'https://api.example.com/v1', api_key: 'sk-test-secret' })
  const view = publicRelay(saved.record)
  assert.equal(view.api_key_configured, true)
  assert.equal(view.api_key, undefined)
  const raw = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(raw.api_key, undefined)
  assert.ok(raw.api_key_enc)
  assert.doesNotMatch(JSON.stringify(view), /sk-test-secret/)
  const loaded = await loadRelay(file, secretFile)
  const cred = relayCredential(loaded.record, loaded.secret)
  assert.equal(cred.api_key, 'sk-test-secret')
  await rm(dir, { recursive: true, force: true })
})

test('blank api key keeps existing secret', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'h3-relay-keep-'))
  const file = join(dir, 'relay-settings.json')
  const secretFile = join(dir, 'relay-secret.json')
  await saveRelay(file, secretFile, { provider: 'openai', base_url: 'https://api.example.com/v1', api_key: 'sk-one' })
  const kept = await saveRelay(file, secretFile, { base_url: 'https://api.example.com/v1' })
  const cred = relayCredential(kept.record, kept.secret)
  assert.equal(cred.api_key, 'sk-one')
  await rm(dir, { recursive: true, force: true })
})

test('openai-relay requires model id', () => {
  assert.throws(() => validateRuntimeSettings({ ...DEFAULT_SETTINGS, planner_backend: 'openai-relay', planner_model: '' }), /requires planner_model/)
  assert.doesNotThrow(() => validateRuntimeSettings({ ...DEFAULT_SETTINGS, planner_backend: 'openai-relay', planner_model: 'gpt-4.1-mini' }))
})

test('extractModelIds accepts OpenAI and Gemini shapes', () => {
  assert.deepEqual(extractModelIds({ data: [{ id: 'gpt-4.1-mini' }, { id: 'gpt-4.1-mini' }] }), ['gpt-4.1-mini'])
  assert.deepEqual(extractModelIds({ models: [{ name: 'models/gemini-2.5-flash' }] }), ['gemini-2.5-flash'])
})
