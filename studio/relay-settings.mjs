import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const RELAY_SCHEMA_VERSION = 1
export const RELAY_PROVIDERS = Object.freeze(['openai', 'gemini'])

function invalid(detail, code = 'RELAY_SETTINGS_INVALID', status = 400) {
  const err = new Error(detail || '中转配置不完整或格式无效')
  err.code = code
  err.status = status
  throw err
}

function clean(value) {
  return String(value || '').trim()
}

function redact(error) {
  const message = String(error?.message || error).replace(/Bearer\s+[A-Za-z0-9._-]+/g, 'Bearer [redacted]').replace(/key=[^&\s]+/g, 'key=[redacted]')
  const err = new Error(message.slice(0, 400))
  err.code = error?.code || 'RELAY_REQUEST_FAILED'
  err.status = error?.status || 502
  throw err
}

export function defaultRelay() {
  return {
    provider: 'openai',
    base_url: '',
    api_key_configured: false,
    models: [],
    selected_model: '',
    last_sync_at: null,
    last_probe_at: null,
    last_probe_ok: null,
  }
}

async function loadSecret(secretFile) {
  try {
    const raw = JSON.parse(await readFile(secretFile, 'utf8'))
    if (!raw?.key || typeof raw.key !== 'string') invalid('relay secret file is incomplete', 'RELAY_SECRET_INVALID', 503)
    return Buffer.from(raw.key, 'hex')
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      const key = randomBytes(32)
      await mkdir(dirname(secretFile), { recursive: true })
      await writeFile(secretFile, JSON.stringify({ key: key.toString('hex') }))
      return key
    }
    throw err
  }
}

function encrypt(secret, plaintext) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret, iv)
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return iv.toString('hex') + ':' + tag.toString('hex') + ':' + enc.toString('hex')
}

function decrypt(secret, packed) {
  const parts = String(packed || '').split(':')
  if (parts.length !== 3) invalid('stored api key is unreadable', 'RELAY_KEY_INVALID', 503)
  const [ivHex, tagHex, dataHex] = parts
  const decipher = createDecipheriv('aes-256-gcm', secret, Buffer.from(ivHex, 'hex'))
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'))
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8')
}

export function publicRelay(record) {
  return {
    schema_version: RELAY_SCHEMA_VERSION,
    provider: record.provider,
    base_url: record.base_url,
    api_key_configured: Boolean(record.api_key_configured),
    models: Array.isArray(record.models) ? record.models : [],
    selected_model: record.selected_model || '',
    last_sync_at: record.last_sync_at,
    last_probe_at: record.last_probe_at,
    last_probe_ok: record.last_probe_ok,
  }
}

export function normalizeBaseUrl(value) {
  const url = clean(value).replace(/\/+$/, '')
  if (!url) return ''
  let parsed
  try { parsed = new URL(url) } catch { invalid('Base URL 不是合法地址') }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') invalid('Base URL 只接受 http/https')
  if (parsed.username || parsed.password) invalid('Base URL 不能带账号密码')
  return url
}

export async function loadRelay(file, secretFile) {
  const secret = await loadSecret(secretFile)
  let raw
  try {
    raw = JSON.parse(await readFile(file, 'utf8'))
  } catch (err) {
    if (err && err.code === 'ENOENT') return { secret, record: { ...defaultRelay(), api_key_enc: '' } }
    throw err
  }
  if (!raw || raw.schema_version !== RELAY_SCHEMA_VERSION) invalid('relay schema_version must be ' + RELAY_SCHEMA_VERSION)
  const record = {
    ...defaultRelay(),
    provider: RELAY_PROVIDERS.includes(raw.provider) ? raw.provider : 'openai',
    base_url: clean(raw.base_url),
    api_key_configured: Boolean(raw.api_key_enc),
    api_key_enc: raw.api_key_enc || '',
    models: Array.isArray(raw.models) ? raw.models.map(clean).filter(Boolean) : [],
    selected_model: clean(raw.selected_model),
    last_sync_at: raw.last_sync_at || null,
    last_probe_at: raw.last_probe_at || null,
    last_probe_ok: raw.last_probe_ok ?? null,
  }
  return { secret, record }
}

export async function saveRelay(file, secretFile, patch = {}) {
  const current = await loadRelay(file, secretFile)
  const next = { ...current.record }
  if (patch.provider != null) {
    const provider = clean(patch.provider)
    if (!RELAY_PROVIDERS.includes(provider)) invalid('provider must be openai or gemini')
    next.provider = provider
  }
  if (patch.base_url != null) next.base_url = normalizeBaseUrl(patch.base_url)
  if (Object.hasOwn(patch, 'api_key')) {
    const key = clean(patch.api_key)
    if (key) {
      next.api_key_enc = encrypt(current.secret, key)
      next.api_key_configured = true
    } else if (!next.api_key_enc) {
      invalid('API Key 未配置')
    }
  }
  if (patch.selected_model != null) next.selected_model = clean(patch.selected_model)
  if (Array.isArray(patch.models)) next.models = patch.models.map(clean).filter(Boolean)
  if (Object.hasOwn(patch, 'last_sync_at')) next.last_sync_at = patch.last_sync_at
  if (Object.hasOwn(patch, 'last_probe_at')) next.last_probe_at = patch.last_probe_at
  if (Object.hasOwn(patch, 'last_probe_ok')) next.last_probe_ok = patch.last_probe_ok
  const stored = {
    schema_version: RELAY_SCHEMA_VERSION,
    provider: next.provider,
    base_url: next.base_url,
    api_key_enc: next.api_key_enc || '',
    models: next.models,
    selected_model: next.selected_model,
    last_sync_at: next.last_sync_at,
    last_probe_at: next.last_probe_at,
    last_probe_ok: next.last_probe_ok,
  }
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(stored, null, 2))
  return { secret: current.secret, record: { ...next, api_key_configured: Boolean(next.api_key_enc) } }
}

export function relayCredential(record, secret) {
  if (!record?.api_key_enc) invalid('API Key 未配置', 'RELAY_KEY_MISSING', 409)
  if (!record.base_url) invalid('Base URL 未配置', 'RELAY_URL_MISSING', 409)
  return { provider: record.provider, base_url: record.base_url, api_key: decrypt(secret, record.api_key_enc) }
}

export function extractModelIds(payload) {
  const rows = Array.isArray(payload)
    ? payload
    : (Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload?.models) ? payload.models : []))
  const ids = []
  const seen = new Set()
  for (const row of rows) {
    const raw = typeof row === 'string' ? row : (row?.id || row?.name || '')
    const id = clean(raw).replace(/^models\//, '')
    const key = id.toLowerCase()
    if (!id || seen.has(key)) continue
    seen.add(key)
    ids.push(id)
  }
  return ids
}

function modelsUrl(cred) {
  if (cred.provider === 'gemini') return cred.base_url.replace(/\/v1$/, '') + '/v1beta/models'
  return cred.base_url.replace(/\/v1$/, '') + '/v1/models'
}

async function relayFetch(cred, url, { method = 'GET', body, timeoutMs = 30000 } = {}) {
  const headers = { 'content-type': 'application/json' }
  const target = new URL(url)
  if (cred.provider === 'gemini') target.searchParams.set('key', cred.api_key)
  else headers.authorization = 'Bearer ' + cred.api_key
  let res
  try {
    res = await fetch(target, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) })
  } catch (err) {
    redact(err)
  }
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  if (!res.ok) {
    const err = new Error((json?.error?.message || json?.error || text || ('HTTP ' + res.status)).toString().slice(0, 300))
    err.status = res.status
    redact(err)
  }
  return json
}

export async function probeRelay(record, secret, timeoutMs = 30000) {
  const cred = relayCredential(record, secret)
  const payload = await relayFetch(cred, modelsUrl(cred), { timeoutMs })
  const models = extractModelIds(payload)
  if (!models.length) invalid('中转站未返回模型列表', 'RELAY_MODELS_EMPTY', 502)
  return { ok: true, models, count: models.length }
}

export async function syncRelayModels(file, secretFile, timeoutMs = 30000) {
  const current = await loadRelay(file, secretFile)
  const probed = await probeRelay(current.record, current.secret, timeoutMs)
  return saveRelay(file, secretFile, {
    models: probed.models,
    last_sync_at: new Date().toISOString(),
    last_probe_at: new Date().toISOString(),
    last_probe_ok: true,
    selected_model: current.record.selected_model && probed.models.includes(current.record.selected_model) ? current.record.selected_model : '',
  })
}

export function pathsFor(studioDir) {
  return {
    file: join(studioDir, 'relay-settings.json'),
    secretFile: join(studioDir, 'relay-secret.json'),
  }
}
