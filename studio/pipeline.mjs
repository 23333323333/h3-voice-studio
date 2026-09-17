import { mkdir, writeFile, readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { buildH3ContinuousPrompt, submitLongVideo } from '../longvideo-comfy-adapter.mjs'
import { dryRunGraphShape } from './prompt-plan.mjs'

export const STAGES = [
  { id: 'story', label: '构思' },
  { id: 'assets', label: '素材' },
  { id: 'prompts', label: '提示词' },
  { id: 'ready', label: '就绪' },
  { id: 'render', label: '渲染' },
  { id: 'film', label: '成片' },
]

const pipelines = new Map()

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function listPipelines() {
  return [...pipelines.values()].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

export function getPipeline(id) {
  return pipelines.get(id) || null
}

const LIVE_STATUSES = new Set(['queued', 'uploading', 'submitting', 'running', 'stopping'])

export function isLivePipeline(p) {
  return Boolean(p) && LIVE_STATUSES.has(p.status)
}

function mediaUrl(session) {
  return '/media/' + session + '.mp4'
}

function mediaPath(jobsDir, session) {
  return join(jobsDir, session + '.mp4')
}

export async function attachLocalFilm(jobsDir, p) {
  if (!p || !p.session) return p
  const dest = mediaPath(jobsDir, p.session)
  let info
  try { info = await stat(dest) } catch { return p }
  if (!info || info.size < 10000) return p
  const probe = await probeMp4(dest)
  const video = (probe.streams || []).find((s) => s.codec_type === 'video') || {}
  const duration = Number(probe.format && probe.format.duration)
  if (!Number.isFinite(duration) || duration < 8) {
    throw new Error('local film ' + p.session + ' exists but duration is not a finished long take')
  }
  if (p.status === 'delivered' && p.url === mediaUrl(p.session) && p.size === info.size) {
    p.duration = p.duration || duration
    p.stopRequested = false
    p.error = null
    return p
  }
  const recovered = p.status !== 'delivered'
  patch(p, {
    status: 'delivered',
    stage: 'film',
    size: info.size,
    url: mediaUrl(p.session),
    duration,
    width: video.width || p.width || null,
    height: video.height || p.height || null,
    lastAction: recovered ? 'recovered-local-film' : (p.lastAction || 'delivered'),
    error: null,
    stopRequested: false,
    note: recovered
      ? ('recovered local film ' + info.size + ' duration=' + duration)
      : ('local film ' + info.size + ' duration=' + duration),
  })
  return p
}

export function canStopPipeline(p, queueStats = {}) {
  if (!p) return false
  if (p.id && (queueStats.activeId === p.id || (queueStats.pendingIds || []).includes(p.id))) return true
  return isLivePipeline(p)
}

function patch(p, fields) {
  Object.assign(p, fields, { updatedAt: new Date().toISOString() })
  p.log = p.log || []
  if (fields.note) p.log.push({ t: p.updatedAt, note: fields.note })
  return p
}

export async function persistPipeline(jobsDir, p) {
  await mkdir(jobsDir, { recursive: true })
  await writeFile(join(jobsDir, p.session + '.pipeline.json'), JSON.stringify(p, null, 2))
}

export async function restorePipelines(jobsDir) {
  let names = []
  try { names = await readdir(jobsDir) } catch { return }
  for (const name of names) {
    if (!name.endsWith('.pipeline.json')) continue
    const p = JSON.parse(await readFile(join(jobsDir, name), 'utf8'))
    if (!p || !p.id) continue
    await attachLocalFilm(jobsDir, p)
    if (p.status !== 'delivered' && LIVE_STATUSES.has(p.status)) {
      p.status = 'interrupted'
      p.error = p.error || 'Prompt/render task was interrupted by a server restart; enqueue it again explicitly'
      p.lastAction = 'interrupted'
      p.log = p.log || []
      p.log.push({ t: new Date().toISOString(), note: 'interrupted on restore' })
      await writeFile(join(jobsDir, name), JSON.stringify(p, null, 2))
    } else if (p.status === 'delivered' && p.url) {
      await writeFile(join(jobsDir, name), JSON.stringify(p, null, 2))
    }
    pipelines.set(p.id, p)
  }
}

export function createPipeline(fields) {
  const id = 'pipe_' + Date.now()
  const p = {
    id,
    session: fields.session,
    status: 'queued',
    stage: 'ready',
    promptId: null,
    error: null,
    size: null,
    url: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastAction: 'queued',
    settingsRevision: fields.settingsRevision || null,
    turbo: fields.turbo !== false,
    width: Number(fields.width || 480),
    height: Number(fields.height || 864),
    handoffSeconds: Number(fields.handoffSeconds || 1.625),
    chainSeed: Number(fields.chainSeed || 8814402),
    promptCount: Array.isArray(fields.prompts) ? fields.prompts.length : 0,
    log: [],
  }
  pipelines.set(id, p)
  return p
}

function probeMp4(file) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size', '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,nb_frames', '-of', 'json', file], { windowsHide: true })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code) reject(new Error((err || 'ffprobe failed').trim()))
      else resolve(JSON.parse(out))
    })
  })
}

export async function stopPipeline({ pipeline, persist }) {
  if (!pipeline) throw Object.assign(new Error('pipeline missing'), { status: 404, code: 'H3_JOB_NOT_FOUND' })
  if (!isLivePipeline(pipeline)) {
    throw Object.assign(new Error('任务已结束，不能停止'), { status: 409, code: 'H3_JOB_NOT_STOPPABLE' })
  }
  pipeline.stopRequested = true
  patch(pipeline, { status: 'stopping', lastAction: 'stop', note: 'stop requested' })
  await persist(pipeline)
  return pipeline
}

export async function waitUntilReady({ runRemote, parseStatus, comfyGet, timeoutMs = 300000, shouldStop, probeMs = 25000 }) {
  const started = Date.now()
  let last = null
  const nodeMs = Math.max(20000, Number(probeMs) || 25000)
  while (Date.now() - started < timeoutMs) {
    if (typeof shouldStop === 'function' && shouldStop()) throw new Error('stopped by operator')
    try {
      // Full /object_info is ~10MB+ and often aborts under 30s; probe the three H3 nodes in parallel.
      const [seg, settings, toVideo] = await Promise.all([
        comfyGet('/object_info/H3RenderSegment', nodeMs),
        comfyGet('/object_info/H3ChainSettings', nodeMs),
        comfyGet('/object_info/H3ChainToVideo', nodeMs),
      ])
      const have = {
        H3RenderSegment: Boolean(seg && seg.H3RenderSegment),
        H3ChainSettings: Boolean(settings && settings.H3ChainSettings),
        H3ChainToVideo: Boolean(toVideo && toVideo.H3ChainToVideo),
      }
      if (have.H3RenderSegment && have.H3ChainSettings && have.H3ChainToVideo) {
        const queue = await comfyGet('/queue', nodeMs)
        return { status: 'running', queue }
      }
      const missing = Object.entries(have).filter(([, ok]) => !ok).map(([k]) => k)
      last = 'running but H3 node keys missing: ' + missing.join(',')
    } catch (err) {
      const msg = err && err.message ? err.message : String(err)
      const name = err && err.name ? err.name : ''
      const aborted = name === 'AbortError' || /aborted|AbortError|timeout|Timeout/i.test(msg)
      last = aborted
        ? 'comfy=probe timeout/abort (' + msg + ')'
        : 'comfy=' + msg
    }
    try {
      const { out } = await runRemote([], 30000)
      const status = parseStatus(out)
      last = (last ? last + ' ; ' : '') + 'autodl=' + status.status
      // Power-on is handled by server ensureInstancePoweredForCompose (feature-gated).
    } catch (err) {
      last = (last ? last + ' ; ' : '') + 'autodl=' + (err.message || String(err))
    }
    await sleep(4000)
  }
  throw new Error('ComfyUI H3 nodes not ready, last=' + last)
}

export async function submitPipeline({ pipeline, prompts, seconds, imagePaths, presenterPath, itemPath, session, endpoint, turbo, width, height, handoffSeconds, chainSeed, runRemote, persist }) {
  dryRunGraphShape(prompts, { seconds, width, height, turbo, handoffSeconds })
  if (pipeline.stopRequested) throw new Error('stopped by operator')
  patch(pipeline, { status: 'uploading', stage: 'ready', lastAction: 'upload', note: 'uploading stills' })
  await persist(pipeline)
  const remoteDir = 'h3_studio/' + session
  const paths = Array.isArray(imagePaths) && imagePaths.length
    ? imagePaths
    : [presenterPath, itemPath].filter(Boolean)
  if (!paths.length) throw new Error('H3 连续出片需要至少 1 张图片')
  const remoteNames = []
  for (let i = 0; i < paths.length; i++) {
    const ext = (String(paths[i]).match(/\.[a-z0-9]+$/i) || ['.jpg'])[0]
    const name = 'image_' + String(i + 1).padStart(2, '0') + ext
    remoteNames.push(name)
    await runRemote(['--upload-file', paths[i], '--upload-dest', '/root/ComfyUI/input/' + remoteDir + '/' + name], 360000)
  }
  if (pipeline.stopRequested) throw new Error('stopped by operator')
  const graph = buildH3ContinuousPrompt({
    session, prompts, seconds,
    reference: remoteDir + '/' + remoteNames[0],
    extraReferences: remoteNames.slice(1).map((name) => remoteDir + '/' + name),
    width, height,
    chainSeed: Number(chainSeed || pipeline.chainSeed || 8814402),
    handoffSeconds: Number(handoffSeconds || pipeline.handoffSeconds || 1.625),
    handoffMode: 'latent',
    steps: turbo ? 8 : 20, turbo,
  })
  const serialized = JSON.stringify(graph)
  if (serialized.includes('LoadVideo') || serialized.includes('videos.video') || serialized.includes('<Video')) {
    throw new Error('graph still contains a video reference')
  }
  patch(pipeline, { status: 'submitting', stage: 'render', lastAction: 'submit', note: 'submitting H3 chain' })
  await persist(pipeline)
  const result = await submitLongVideo(endpoint, graph)
  patch(pipeline, { status: 'running', promptId: result.promptId, number: result.number, lastAction: 'queued', note: 'prompt ' + result.promptId })
  await persist(pipeline)
  return result
}

export async function pollUntilDone({ pipeline, promptId, comfyGet, persist, timeoutMs = 1500000 }) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const queue = await comfyGet('/queue')
    let hist = null
    try { hist = (await comfyGet('/history/' + promptId, 30000))[promptId] || null } catch {}
    const status = (hist && hist.status) || {}
    const completed = status.completed === true || status.status_str === 'success'
    const running = (queue.queue_running || []).map((row) => row[1])
    patch(pipeline, { lastAction: completed ? 'success' : (running.includes(promptId) ? 'rendering' : 'waiting'), note: status.status_str || 'poll' })
    await persist(pipeline)
    if (pipeline.stopRequested) throw new Error('stopped by operator')
    if (status.status_str === 'error') throw new Error('ComfyUI job error')
    if (completed) {
      patch(pipeline, { status: 'success', stage: 'film', lastAction: 'rendered' })
      await persist(pipeline)
      return true
    }
    await sleep(8000)
  }
  throw new Error('render timeout')
}

export async function downloadPipeline({ pipeline, session, jobsDir, runRemote, persist }) {
  const dest = join(jobsDir, session + '.mp4')
  const remote = '/root/ComfyUI/output/h3_continuous/' + session + '/' + session + '.mp4'
  patch(pipeline, { lastAction: 'download', note: 'fetching joined mp4' })
  await persist(pipeline)
  await runRemote(['--download-file', remote, '--download-dest', dest], 180000)
  const info = await stat(dest)
  if (info.size < 10000) throw new Error('downloaded mp4 too small')
  const probe = await probeMp4(dest)
  const video = (probe.streams || []).find((s) => s.codec_type === 'video') || {}
  const duration = Number(probe.format && probe.format.duration)
  if (!Number.isFinite(duration) || duration < 8) throw new Error('joined media duration is not a finished long take')
  patch(pipeline, { status: 'delivered', stage: 'film', size: info.size, url: '/media/' + session + '.mp4', duration, width: video.width || null, height: video.height || null, lastAction: 'delivered', note: 'downloaded ' + info.size + ' duration=' + duration })
  await persist(pipeline)
  return { size: info.size, url: pipeline.url, duration, probe }
}
