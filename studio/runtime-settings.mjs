import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const SETTINGS_SCHEMA_VERSION = 1
export const PLANNER_BACKENDS = Object.freeze(['template-v2', 'openai-relay', 'grok-cli'])
export const TIMING_MODES = Object.freeze(['fixed', 'auto'])

export const RUNTIME_LIMITS = Object.freeze({
  planner_temperature: [0, 2],
  max_segments: [1, 12],
  seconds_per_segment: [0.1, 15],
  handoff_seconds: [0, 4],
  width: [16, 1920],
  height: [16, 1920],
  turbo: [0, 1],
  lock_presenter: [0, 1],
  lock_item: [0, 1],
  lock_prompts: [0, 1],
  request_timeout_ms: [1000, 1800000],
  h3_max_active_jobs: [1, 1],
  h3_max_queued_jobs: [1, 32],
  chain_seed: [1, 2147483647],
  chain_seed_random: [0, 1],
})

const TEXT_KEYS = Object.freeze(['planner_backend', 'planner_model', 'timing_mode', 'dialogue_speaker'])
const INT_KEYS = new Set([
  'max_segments', 'width', 'height', 'turbo', 'lock_presenter', 'lock_item',
  'lock_prompts', 'request_timeout_ms', 'h3_max_active_jobs', 'h3_max_queued_jobs',
  'chain_seed', 'chain_seed_random',
])

export const DEFAULT_SETTINGS = Object.freeze({
  planner_backend: 'template-v2',
  planner_model: '',
  planner_temperature: 0.4,
  max_segments: 12,
  seconds_per_segment: 8,
  handoff_seconds: 1.625,
  width: 480,
  height: 864,
  turbo: 1,
  lock_presenter: 0,
  lock_item: 0,
  lock_prompts: 0,
  request_timeout_ms: 300000,
  h3_max_active_jobs: 1,
  h3_max_queued_jobs: 8,
  chain_seed: 8814402,
  chain_seed_random: 0,
  timing_mode: 'auto',
  dialogue_speaker: '主播',
})

function invalid(detail) {
  const err = new Error(detail || '运行配置不完整或格式无效')
  err.code = 'RUNTIME_SETTINGS_INVALID'
  err.status = 400
  throw err
}

export function validateRuntimeSettings(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('settings must be an object')
  const extra = Object.keys(raw).filter((key) => !Object.hasOwn(DEFAULT_SETTINGS, key))
  if (extra.length) invalid('unknown runtime setting: ' + extra.join(','))
  const settings = {}
  for (const [key, [min, max]] of Object.entries(RUNTIME_LIMITS)) {
    if (!Object.hasOwn(raw, key)) invalid('missing runtime setting: ' + key)
    const num = typeof raw[key] === 'number' ? raw[key] : Number(raw[key])
    if (!Number.isFinite(num) || num < min || num > max) invalid(key + ' must be in [' + min + ', ' + max + ']')
    if (INT_KEYS.has(key) && !Number.isInteger(num)) invalid(key + ' must be an integer')
    if (key === 'h3_max_active_jobs' && num !== 1) invalid('H3 GPU is single-card; h3_max_active_jobs must be 1')
    settings[key] = num
  }
  for (const key of TEXT_KEYS) {
    if (!Object.hasOwn(raw, key) || typeof raw[key] !== 'string' || raw[key].includes('\0') || Buffer.byteLength(raw[key]) > 256) {
      invalid(key + ' must be a string')
    }
    settings[key] = raw[key]
  }
  if (!PLANNER_BACKENDS.includes(settings.planner_backend)) {
    invalid('planner backend ' + settings.planner_backend + ' is not connected')
  }
  if (settings.planner_backend === 'template-v2' && settings.planner_model.trim()) {
    invalid('template-v2 does not take a model id; leave planner_model empty')
  }
  if (settings.planner_backend === 'openai-relay' && !settings.planner_model.trim()) {
    invalid('openai-relay requires planner_model')
  }
  if (!TIMING_MODES.includes(settings.timing_mode)) {
    invalid('timing_mode must be fixed or auto')
  }
  if (!settings.dialogue_speaker.trim() || Buffer.byteLength(settings.dialogue_speaker) > 64) {
    invalid('dialogue_speaker must be a non-empty string up to 64 bytes')
  }
  // grok-cli: planner_model optional (defaults inside grok-cli-plan)
  if (settings.h3_max_active_jobs !== 1) {
    invalid('H3 GPU is single-card; h3_max_active_jobs must be 1')
  }
  return Object.freeze(settings)
}

export function revisionOf(settings) {
  return createHash('sha256').update(JSON.stringify(settings)).digest('hex')
}

export function snapshotOf(settings) {
  const values = validateRuntimeSettings(settings)
  return Object.freeze({
    schema_version: SETTINGS_SCHEMA_VERSION,
    revision: revisionOf(values),
    settings: values,
  })
}

export async function loadRuntimeSettings(file) {
  let raw
  try {
    raw = JSON.parse(await readFile(file, 'utf8'))
  } catch (err) {
    if (err && err.code === 'ENOENT') return snapshotOf({ ...DEFAULT_SETTINGS })
    throw err
  }
  if (!raw || raw.schema_version !== SETTINGS_SCHEMA_VERSION) invalid('settings schema_version must be ' + SETTINGS_SCHEMA_VERSION)
  const merged = { ...DEFAULT_SETTINGS, ...(raw.settings || {}) }
  const snapshot = snapshotOf(merged)
  const beforeKeys = Object.keys(raw.settings || {}).sort().join(',')
  const afterKeys = Object.keys(merged).sort().join(',')
  if (beforeKeys !== afterKeys || (raw.revision && raw.revision !== snapshot.revision)) {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(snapshot, null, 2))
  }
  return snapshot
}

export async function saveRuntimeSettings(file, rawSettings) {
  const snapshot = snapshotOf(rawSettings)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(snapshot, null, 2))
  return snapshot
}
