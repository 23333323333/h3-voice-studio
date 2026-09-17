import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const sessions = new Map()
const SESSION_TTL_MS = 12 * 60 * 60 * 1000

function fail(message, status = 401, code = 'AUTH_FAILED') {
  const err = new Error(message)
  err.status = status
  err.code = code
  throw err
}

function hashPassword(password, salt) {
  return scryptSync(String(password), salt, 32).toString('hex')
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

export async function loadAdminAccount(file) {
  let raw
  try {
    raw = JSON.parse(await readFile(file, 'utf8'))
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      const username = process.env.H3_ADMIN_USER || 'admin'
      const password = process.env.H3_ADMIN_PASSWORD || randomBytes(9).toString('base64url')
      const generated = !process.env.H3_ADMIN_PASSWORD
      const salt = randomBytes(16).toString('hex')
      const account = { username, salt, passwordHash: hashPassword(password, salt) }
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, JSON.stringify(account, null, 2))
      if (generated) {
        console.log(JSON.stringify({ event: 'h3-admin-bootstrap', username, password, note: 'plaintext printed once; only the hash is stored' }))
      }
      return account
    }
    throw err
  }
  if (!raw?.username || !raw?.salt || !raw?.passwordHash) fail('admin account file is incomplete', 503, 'ADMIN_ACCOUNT_INVALID')
  return raw
}

export function createSession(username) {
  const id = randomBytes(24).toString('hex')
  sessions.set(id, { username, createdAt: Date.now() })
  return id
}

export function readCookie(req, name) {
  const header = String(req.headers.cookie || '')
  const parts = header.split(';')
  for (const part of parts) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    const key = part.slice(0, idx).trim()
    if (key === name) return decodeURIComponent(part.slice(idx + 1).trim())
  }
  return ''
}

export function requireSession(req) {
  const id = readCookie(req, 'h3_admin_session')
  const session = sessions.get(id)
  if (!session) fail('未登录')
  if (Date.now() - session.createdAt > SESSION_TTL_MS) {
    sessions.delete(id)
    fail('登录已过期')
  }
  return session
}

export function login(account, username, password) {
  if (!safeEqual(account.username, username) || !safeEqual(account.passwordHash, hashPassword(password, account.salt))) {
    fail('账号或密码错误')
  }
  return createSession(account.username)
}

export function logout(req) {
  const id = readCookie(req, 'h3_admin_session')
  if (id) sessions.delete(id)
}

export function sessionCookie(id) {
  return 'h3_admin_session=' + encodeURIComponent(id) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200'
}

export function clearCookie() {
  return 'h3_admin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
}
