import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const FEATURE_SCHEMA_VERSION = 1

export const FEATURE_CATALOG = Object.freeze([
  { id: 'plan', title: '生成分段', group: 'prompt', description: '口播切段并生成提示词' },
  { id: 'dry_run', title: '结构预检', group: 'prompt', description: '只检查段数/秒数/尺寸，不提交 GPU' },
  { id: 'settings', title: '保存运行设置', group: 'prompt', description: '改规划与单卡队列上限' },
  { id: 'compose', title: '入队渲染', group: 'render', description: '把成片任务送进 H3 单卡队列' },
  { id: 'download', title: '下载成片', group: 'render', description: '拉取已完成的 MP4' },
  { id: 'power_on', title: '开机', group: 'instance', description: '打开 AutoDL 实例' },
  { id: 'power_off', title: '关机', group: 'instance', description: '关闭 AutoDL 实例' },
])

const ALLOWED = new Set(FEATURE_CATALOG.map((item) => item.id))

function invalid(detail) {
  const err = new Error(detail || '功能开关不完整或格式无效')
  err.code = 'FEATURE_SETTINGS_INVALID'
  err.status = 400
  throw err
}

export function defaultFeatures() {
  const features = {}
  for (const item of FEATURE_CATALOG) {
    features[item.id] = { id: item.id, title: item.title, group: item.group, enabled: 1 }
  }
  return Object.freeze(features)
}

export function validateFeatures(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('features must be an object')
  const extra = Object.keys(raw).filter((id) => !ALLOWED.has(id))
  if (extra.length) invalid('unknown feature: ' + extra.join(','))
  const features = {}
  for (const item of FEATURE_CATALOG) {
    const row = raw[item.id]
    if (!row || typeof row !== 'object' || Array.isArray(row)) invalid('missing feature: ' + item.id)
    const enabled = Number(row.enabled)
    if (enabled !== 0 && enabled !== 1) invalid(item.id + ' enabled must be 0 or 1')
    features[item.id] = Object.freeze({
      id: item.id,
      title: item.title,
      group: item.group,
      enabled,
    })
  }
  return Object.freeze(features)
}

export function snapshotOf(features) {
  return Object.freeze({
    schema_version: FEATURE_SCHEMA_VERSION,
    features: validateFeatures(features),
  })
}

export async function loadFeatures(file) {
  let raw
  try {
    raw = JSON.parse(await readFile(file, 'utf8'))
  } catch (err) {
    if (err && err.code === 'ENOENT') return snapshotOf(defaultFeatures())
    throw err
  }
  if (!raw || raw.schema_version !== FEATURE_SCHEMA_VERSION) invalid('feature schema_version must be ' + FEATURE_SCHEMA_VERSION)
  return snapshotOf(raw.features || raw)
}

export async function saveFeatures(file, rawFeatures) {
  const snapshot = snapshotOf(rawFeatures)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(snapshot, null, 2))
  return snapshot
}

export function assertFeature(features, id) {
  const row = features?.[id]
  if (!row || row.enabled !== 1) {
    const err = new Error((row?.title || id) + ' 已关闭')
    err.code = 'FEATURE_DISABLED'
    err.status = 403
    throw err
  }
}
