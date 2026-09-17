import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FEATURE_CATALOG, defaultFeatures, validateFeatures, saveFeatures, loadFeatures, assertFeature } from './features.mjs'
import { loadAdminAccount, login } from './admin-auth.mjs'

test('feature catalog is complete and unknown keys fail closed', () => {
  const defaults = defaultFeatures()
  assert.equal(Object.keys(defaults).length, FEATURE_CATALOG.length)
  assert.equal(defaults.compose.enabled, 1)
  assert.throws(() => validateFeatures({ ...defaults, extra: { enabled: 1 } }), /unknown feature/)
})

test('disabled feature fails with FEATURE_DISABLED', () => {
  const features = { ...defaultFeatures(), plan: { ...defaultFeatures().plan, enabled: 0 } }
  assert.throws(() => assertFeature(features, 'plan'), (err) => err.code === 'FEATURE_DISABLED' && err.status === 403)
})

test('feature snapshot roundtrip', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'h3-features-'))
  const file = join(dir, 'features.json')
  const saved = await saveFeatures(file, { ...defaultFeatures(), download: { ...defaultFeatures().download, enabled: 0 } })
  const loaded = await loadFeatures(file)
  assert.equal(loaded.schema_version, saved.schema_version)
  assert.equal(loaded.features.download.enabled, 0)
  assert.equal(loaded.features.compose.enabled, 1)
  await rm(dir, { recursive: true, force: true })
})

test('admin bootstrap stores hash only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'h3-admin-'))
  const file = join(dir, 'admin-account.json')
  process.env.H3_ADMIN_PASSWORD = 'unit-test-pass'
  const account = await loadAdminAccount(file)
  const raw = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(account.username, 'admin')
  assert.equal(raw.username, 'admin')
  assert.ok(raw.passwordHash)
  assert.equal(raw.password, undefined)
  assert.doesNotThrow(() => login(account, 'admin', 'unit-test-pass'))
  assert.throws(() => login(account, 'admin', 'wrong'), /账号或密码错误/)
  delete process.env.H3_ADMIN_PASSWORD
  await rm(dir, { recursive: true, force: true })
})
