import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAdminAccount, login, logout, requireSession, sessionCookie, clearCookie } from './admin-auth.mjs'

const STUDIO = resolve(fileURLToPath(new URL('.', import.meta.url)))
const PUBLIC = join(STUDIO, 'admin-public')
const ACCOUNT_FILE = join(STUDIO, 'admin-account.json')
const STUDIO_ORIGIN = process.env.H3_STUDIO_ORIGIN || 'http://127.0.0.1:9906'
const INSTANCE_FALLBACK = 'pro-78921eb593e3'
const PORT = Number(process.env.H3_ADMIN_PORT || 9907)
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

let account = null

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)
  res.writeHead(status, {
    'content-type': typeof body === 'string' && !headers['content-type'] ? 'text/plain; charset=utf-8' : (headers['content-type'] || 'application/json; charset=utf-8'),
    ...headers,
  })
  res.end(payload)
}

function fail(res, status, message, code, headers = {}) {
  send(res, status, { ok: false, error: message, ...(code ? { code } : {}) }, headers)
}

async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!raw.trim()) throw Object.assign(new Error('empty json body'), { status: 400, code: 'EMPTY_JSON' })
  return JSON.parse(raw)
}

async function studioFetch(path, opts = {}) {
  const res = await fetch(STUDIO_ORIGIN.replace(/\/+$/, '') + path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'content-type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(opts.timeoutMs || 20000),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  if (!res.ok || json?.ok === false) {
    const err = new Error(json?.error || text.slice(0, 240) || ('studio HTTP ' + res.status))
    err.status = json?.status || res.status
    err.code = json?.code
    throw err
  }
  return json
}

async function handleApi(req, res, url) {
  if (req.method === 'POST' && url.pathname === '/api/login') {
    const body = await readJson(req)
    const id = login(account, String(body.username || ''), String(body.password || ''))
    return send(res, 200, { ok: true, username: account.username }, { 'set-cookie': sessionCookie(id) })
  }
  if (req.method === 'POST' && url.pathname === '/api/logout') {
    logout(req)
    return send(res, 200, { ok: true }, { 'set-cookie': clearCookie() })
  }
  const session = requireSession(req)
  if (req.method === 'GET' && url.pathname === '/api/me') {
    return send(res, 200, { ok: true, username: session.username, studio: STUDIO_ORIGIN })
  }
  if (req.method === 'GET' && url.pathname === '/api/overview') {
    const [settings, features, queue, health, relay] = await Promise.all([
      studioFetch('/api/settings'),
      studioFetch('/api/features'),
      studioFetch('/api/queue'),
      studioFetch('/api/health').catch((err) => ({ ok: false, error: err.message, status: 'unreachable' })),
      studioFetch('/api/relay').catch((err) => ({ ok: false, error: err.message })),
    ])
    const status = {
      ok: health.ok !== false,
      instance: health.instance || INSTANCE_FALLBACK,
      status: health.status || (health.ok === false ? 'unreachable' : 'idle'),
      error: health.error,
      queue: health.queue || queue,
    }
    return send(res, 200, {
      ok: true,
      username: session.username,
      studio: STUDIO_ORIGIN,
      settings,
      features,
      queue,
      status,
      relay,
    })
  }
  if (req.method === 'GET' && url.pathname === '/api/settings') return send(res, 200, await studioFetch('/api/settings'))
  if (req.method === 'POST' && url.pathname === '/api/settings') {
    const body = await readJson(req)
    return send(res, 200, await studioFetch('/api/settings', { method: 'POST', body }))
  }
  if (req.method === 'GET' && url.pathname === '/api/relay') return send(res, 200, await studioFetch('/api/relay'))
  if (req.method === 'POST' && url.pathname === '/api/relay') {
    const body = await readJson(req)
    return send(res, 200, await studioFetch('/api/relay', { method: 'POST', body }))
  }
  if (req.method === 'POST' && url.pathname === '/api/relay/sync') {
    return send(res, 200, await studioFetch('/api/relay/sync', { method: 'POST', body: {}, timeoutMs: 60000 }))
  }
  if (req.method === 'GET' && url.pathname === '/api/features') return send(res, 200, await studioFetch('/api/features'))
  if (req.method === 'POST' && url.pathname === '/api/features') {
    const body = await readJson(req)
    return send(res, 200, await studioFetch('/api/features', { method: 'POST', body }))
  }
  if (req.method === 'GET' && url.pathname === '/api/queue') return send(res, 200, await studioFetch('/api/queue'))
  if (req.method === 'POST' && url.pathname.startsWith('/api/pipeline/') && url.pathname.endsWith('/stop')) {
    const id = decodeURIComponent(url.pathname.slice('/api/pipeline/'.length).replace(/\/stop$/, ''))
    return send(res, 200, await studioFetch('/api/pipeline/' + encodeURIComponent(id) + '/stop', { method: 'POST', body: {}, timeoutMs: 30000 }))
  }
  if (req.method === 'POST' && url.pathname === '/api/power-on') return send(res, 200, await studioFetch('/api/power-on', { method: 'POST', body: {}, timeoutMs: 60000 }))
  if (req.method === 'POST' && url.pathname === '/api/power-off') return send(res, 200, await studioFetch('/api/power-off', { method: 'POST', body: {}, timeoutMs: 120000 }))
  fail(res, 404, 'unknown api')
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://' + (req.headers.host || '127.0.0.1'))
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url)
    let rel = url.pathname === '/' ? '/index.html' : url.pathname
    if (rel === '/index.html') {
      try { requireSession(req) } catch {
        res.writeHead(302, { location: '/login.html' })
        res.end()
        return
      }
    }
    const file = join(PUBLIC, rel.replace(/\\/g, '/').replace(/\.\./g, ''))
    if (!file.startsWith(PUBLIC)) return fail(res, 400, 'bad path')
    if (!existsSync(file)) return fail(res, 404, 'not found')
    const data = await readFile(file)
    send(res, 200, data, { 'content-type': MIME[extname(file)] || 'application/octet-stream' })
  } catch (e) {
    const headers = e.code === 'AUTH_FAILED' || e.status === 401 ? { 'set-cookie': clearCookie() } : {}
    fail(res, e.status || 500, e.message || String(e), e.code, headers)
  }
})

await mkdir(STUDIO, { recursive: true })
account = await loadAdminAccount(ACCOUNT_FILE)
server.listen(PORT, '127.0.0.1', () => {
  console.log(JSON.stringify({ ok: true, listen: 'http://127.0.0.1:' + PORT, studio: STUDIO_ORIGIN, username: account.username }))
})
