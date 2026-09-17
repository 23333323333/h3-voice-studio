const el = (id) => document.getElementById(id)

const state = {
  assets: [],
  session: null,
  pipelineId: null,
  stages: [],
  timer: null,
  current: 'story',
  settings: null,
  revision: '',
  features: {},
  playerUrl: '',
  planSeconds: null,
  busy: Object.create(null),
}

const STAGE_TARGETS = {
  story: 'story',
  assets: 'assets',
  prompts: 'prompts',
  ready: 'queue',
  render: 'queue',
  film: 'queue',
}

const TIMEOUTS = {
  plan: 120000,
  planAi: 30000,
  planJobPoll: 20000,
  planJobCapMs: 600000,
  status: 30000,
  defaults: 20000,
  pipelines: 20000,
  dryRun: 30000,
  compose: 60000,
  download: 60000,
  stop: 30000,
  default: 30000,
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function logBox(node, msg) {
  if (!node) return
  node.textContent = typeof msg === 'string' ? msg : JSON.stringify(msg, null, 2)
}

function setFlash(id, msg, kind) {
  const node = el(id)
  if (!node) return
  if (!msg) {
    node.hidden = true
    node.textContent = ''
    node.className = id === 'statusNote' ? 'flash' : 'muted'
    return
  }
  node.hidden = false
  node.textContent = msg
  const base = id === 'statusNote' ? 'flash' : 'muted'
  node.className = base + (kind ? ' ' + kind : '')
}

async function api(path, opts = {}) {
  const timeoutMs = opts.timeoutMs != null ? opts.timeoutMs : TIMEOUTS.default
  const { timeoutMs: _t, ...fetchOpts } = opts
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(path, { ...fetchOpts, signal: ctrl.signal })
    const raw = await res.text()
    let data
    try {
      data = raw ? JSON.parse(raw) : {}
    } catch {
      const head = String(raw || '').trim().slice(0, 500)
      if (res.status === 524 || /^<!DOCTYPE/i.test(head) || /Error code 524|cloudflare/i.test(head)) {
        throw new Error('网关超时（524）：AI 规划请走异步；若仍出现说明旧前端未刷新')
      }
      throw new Error('接口返回非 JSON（' + res.status + '）：' + raw.slice(0, 160))
    }
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || res.statusText || ('HTTP ' + res.status))
    }
    return data
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('请求超时（' + Math.round(timeoutMs / 1000) + 's）：' + path)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('read file failed'))
    reader.readAsDataURL(file)
  })
}

function boolFrom(value) {
  return value === true || value === 1 || value === '1'
}

function detectKind(file) {
  const t = String(file.type || '')
  const n = String(file.name || '').toLowerCase()
  if (t.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/.test(n)) return 'image'
  if (t.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|flac)$/.test(n)) return 'audio'
  if (t.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/.test(n)) return 'video'
  throw new Error('不支持的素材类型: ' + (file.name || file.type || 'unknown'))
}

function defaultRole(kind) {
  if (kind !== 'image') return kind
  if (!state.assets.some((row) => row.role === 'presenter')) return 'presenter'
  if (!state.assets.some((row) => row.role === 'item')) return 'item'
  return 'reference'
}

function assetsForApi() {
  return state.assets.map((row) => ({
    id: row.id,
    kind: row.kind,
    role: row.role,
    name: row.name,
    mime: row.mime,
    label: row.kind === 'image' && row.role === 'presenter'
      ? el('presenterDesc').value
      : (row.kind === 'image' && row.role === 'item' ? el('itemDesc').value : row.label),
    look: row.role === 'item' ? el('itemLook').value : '',
    dataUrl: row.dataUrl,
  }))
}

function updateAssetDropHint() {
  const hint = el('assetDropHint')
  if (!hint) return
  const n = state.assets.length
  hint.textContent = n
    ? ('已选 ' + n + ' 个素材 · 点击或拖入继续添加')
    : '点击或拖入图片/音频/视频'
}

function renderAssets() {
  const box = el('assetList')
  updateAssetDropHint()
  if (!state.assets.length) {
    box.innerHTML = '<p class="muted">还没有素材</p>'
    return
  }
  box.innerHTML = state.assets.map((row) => {
    const role = row.kind === 'image'
      ? '<select data-role="' + row.id + '"><option value="presenter"' + (row.role === 'presenter' ? ' selected' : '') + '>人设</option><option value="item"' + (row.role === 'item' ? ' selected' : '') + '>物品</option><option value="reference"' + (row.role === 'reference' ? ' selected' : '') + '>参考图</option></select>'
      : '<span class="chip">' + (row.kind === 'audio' ? '音频' : '视频') + '</span>'
    const preview = row.kind === 'image'
      ? '<img src="' + row.dataUrl + '" alt="">'
      : (row.kind === 'audio'
        ? '<audio controls src="' + row.dataUrl + '"></audio>'
        : '<video controls src="' + row.dataUrl + '"></video>')
    return '<article class="asset-card" data-id="' + row.id + '">' + preview + '<div><strong>' + row.name + '</strong><div class="asset-card-actions">' + role + '<button type="button" data-action="remove-asset" data-id="' + row.id + '">移除</button></div></div></article>'
  }).join('')
}

function featureOn(id) {
  const row = state.features && state.features[id]
  return !row || row.enabled === 1
}

function oneClickEnabled() {
  return featureOn('plan') && featureOn('compose') && featureOn('dry_run')
}

function applyFeatureGates() {
  const map = {
    btnPlan: 'plan',
    btnPlanAi: 'plan',
    btnDryRun: 'dry_run',
    btnCompose: 'compose',
    btnDownload: 'download',
  }
  Object.entries(map).forEach(([id, feature]) => {
    const node = el(id)
    if (!node) return
    if (state.busy[id]) return
    node.disabled = !featureOn(feature)
  })
  const one = el('btnOneClick')
  if (one && !state.busy.btnOneClick) {
    one.disabled = !oneClickEnabled()
  }
}

function applyLocks() {
  const settings = state.settings || {}
  const p = el('presenterDesc')
  const i = el('itemDesc')
  const look = el('itemLook')
  if (p) p.readOnly = boolFrom(settings.lock_presenter)
  if (i) i.readOnly = boolFrom(settings.lock_item)
  if (look) look.readOnly = boolFrom(settings.lock_item)
  document.querySelectorAll('textarea[data-seg]').forEach((node) => {
    node.readOnly = boolFrom(settings.lock_prompts)
  })
}

function fillSettings(settings, revision) {
  state.settings = settings
  state.revision = revision || ''
  applyLocks()
  const chip = el('revisionChip')
  if (chip) chip.innerHTML = '<i class="ph ph-hash"></i> ' + (revision || '').slice(0, 12)
}

function renderRail() {
  const icons = {
    story: 'ph-pencil-simple-line',
    assets: 'ph-images',
    prompts: 'ph-queue',
    ready: 'ph-cpu',
    render: 'ph-play-circle',
    film: 'ph-film-strip',
  }
  const rail = el('rail')
  if (!rail) return
  const order = state.stages.map((s) => s.id)
  const idx = Math.max(0, order.indexOf(state.current))
  rail.innerHTML = state.stages.map((s, i) => {
    const cls = i < idx ? 'done' : (i === idx ? 'on' : '')
    return '<li class="' + cls + '"><button type="button" data-action="jump" data-jump="' + s.id + '"><i class="ph ' + (icons[s.id] || 'ph-circle') + '"></i>' + s.label + '</button></li>'
  }).join('')
}

function jumpStage(id) {
  const targetId = STAGE_TARGETS[id] || id
  const node = el(targetId)
  if (node) node.scrollIntoView({ behavior: 'smooth', block: 'start' })
  document.querySelectorAll('.nav-link').forEach((link) => {
    const href = link.getAttribute('href')
    link.classList.toggle('on', href === '#' + targetId || (targetId === 'story' && href === '#story'))
  })
}

function renderPrompts(prompts) {
  const grid = el('promptGrid')
  if (!grid) return
  grid.innerHTML = ''
  ;(prompts || []).forEach((text, i) => {
    const wrap = document.createElement('label')
    wrap.append(document.createTextNode('第 ' + (i + 1) + ' 段'))
    const ta = document.createElement('textarea')
    ta.dataset.seg = String(i + 1)
    ta.value = text
    wrap.appendChild(ta)
    grid.appendChild(wrap)
  })
  applyLocks()
}

function promptsFromUi() {
  return [...document.querySelectorAll('textarea[data-seg]')].map((node) => node.value)
}

function renderQueueChip(queue) {
  const active = queue && queue.active != null ? queue.active : 0
  const pending = queue && queue.queued != null ? queue.queued : 0
  const chip = el('queueChip')
  if (!chip) return
  chip.innerHTML = '<i class="ph ph-queue"></i> 队列 ' + active + '/1 · 待 ' + pending
  chip.className = 'chip ' + (active ? 'ok' : '')
}

function setPlayer(url, note) {
  const player = el('player')
  if (!player) return
  if (url) {
    const next = url + (url.includes('?') ? '&' : '?') + 't=' + Date.now()
    player.src = next
    state.playerUrl = url
    setFlash('playerNote', note || '已加载成片', 'ok')
  } else {
    player.removeAttribute('src')
    state.playerUrl = ''
    setFlash('playerNote', note || '还没有成片')
  }
}

function shortChip(text,