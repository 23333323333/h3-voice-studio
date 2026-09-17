const el = (id) => document.getElementById(id)
function logBox(msg) { el('adminLog').textContent = typeof msg === 'string' ? msg : JSON.stringify(msg, null, 2) }

function setNote(nodeOrId, text, kind) {
  const node = typeof nodeOrId === 'string' ? el(nodeOrId) : nodeOrId
  if (!node) return
  node.textContent = text || ''
  node.className = 'muted' + (kind === 'ok' ? ' flash ok' : kind === 'bad' ? ' flash bad' : kind === 'busy' ? ' flash busy' : '')
}

async function api(path, opts = {}) {
  const res = await fetch(path, opts)
  const raw = await res.text()
  let data
  try {
    data = raw ? JSON.parse(raw) : {}
  } catch {
    const head = String(raw || '').trim().slice(0, 500)
    if (res.status === 524 || /^<!DOCTYPE/i.test(head) || /Error code 524|cloudflare/i.test(head)) {
      throw new Error('网关超时（524）：请稍后重试；若仍出现请硬刷新管理页')
    }
    throw new Error('接口返回非 JSON（' + res.status + '）：' + String(raw || '').slice(0, 160))
  }
  if (res.status === 401) {
    location.href = '/login.html'
    throw new Error(data.error || '未登录')
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || res.statusText || ('HTTP ' + res.status))
  }
  return data
}

function boolFrom(value) { return value === true || value === 1 || value === '1' }

function fillRelay(relay) {
  if (!relay || !el('relay_provider')) return
  el('relay_provider').value = relay.provider || 'openai'
  el('relay_base_url').value = relay.base_url || ''
  el('relay_api_key').value = ''
  el('relay_api_key').placeholder = relay.api_key_configured ? '已配置，留空保持不变' : '请输入 API Key'
  const models = relay.models || []
  const selected = relay.selected_model || ''
  el('relay_selected_model').innerHTML = (models.length ? models : (selected ? [selected] : [])).map((id) => '<option value="' + id + '"' + (id === selected ? ' selected' : '') + '>' + id + '</option>').join('') || '<option value="">先同步模型列表</option>'
  if (selected && el('relay_selected_model')) el('relay_selected_model').value = selected
  el('relayModelBody').innerHTML = models.length ? models.map((id) => '<tr><td>' + id + '</td></tr>').join('') : '<tr><td>还没有同步</td></tr>'
  setNote('relayNote', relay.api_key_configured ? ('已配置 · ' + (relay.last_sync_at ? '上次同步 ' + relay.last_sync_at : '尚未同步')) : '尚未配置 API Key')
}

function fillSettings(settings, revision, note) {
  const map = {
    planner_backend: settings.planner_backend,
    planner_model: settings.planner_model,
    planner_temperature: settings.planner_temperature,
    max_segments: settings.max_segments,
    seconds_per_segment: settings.seconds_per_segment,
    timing_mode: settings.timing_mode || 'auto',
    dialogue_speaker: settings.dialogue_speaker || '主播',
    handoff_seconds: settings.handoff_seconds,
    width: settings.width,
    height: settings.height,
    chain_seed: settings.chain_seed,
    h3_max_active_jobs: 1,
    h3_max_queued_jobs: settings.h3_max_queued_jobs,
    request_timeout_ms: settings.request_timeout_ms,
  }
  Object.entries(map).forEach(([id, value]) => { if (el(id)) el(id).value = value })
  el('turbo').checked = boolFrom(settings.turbo)
  el('lock_presenter').checked = boolFrom(settings.lock_presenter)
  el('lock_item').checked = boolFrom(settings.lock_item)
  el('lock_prompts').checked = boolFrom(settings.lock_prompts)
  if (el('chain_seed_random')) el('chain_seed_random').checked = boolFrom(settings.chain_seed_random)
  el('revisionValue').textContent = (revision || '').slice(0, 12)
  setNote('settingsNote', note || ('revision ' + (revision || '').slice(0, 12)))
  syncPlannerModelHint()
  syncTimingModeUi()
  syncChainSeedUi()
}

function readSettingsForm() {
  return {
    planner_backend: el('planner_backend').value,
    planner_model: el('planner_model').value,
    planner_temperature: Number(el('planner_temperature').value),
    max_segments: Number(el('max_segments').value),
    seconds_per_segment: Number(el('seconds_per_segment').value),
    timing_mode: el('timing_mode') ? el('timing_mode').value : 'auto',
    dialogue_speaker: el('dialogue_speaker') ? el('dialogue_speaker').value.trim() || '主播' : '主播',
    handoff_seconds: Number(el('handoff_seconds').value),
    width: Number(el('width').value),
    height: Number(el('height').value),
    turbo: el('turbo').checked ? 1 : 0,
    lock_presenter: el('lock_presenter').checked ? 1 : 0,
    lock_item: el('lock_item').checked ? 1 : 0,
    lock_prompts: el('lock_prompts').checked ? 1 : 0,
    request_timeout_ms: Number(el('request_timeout_ms').value),
    h3_max_active_jobs: 1,
    h3_max_queued_jobs: Number(el('h3_max_queued_jobs').value),
    chain_seed: Number(el('chain_seed').value),
    chain_seed_random: el('chain_seed_random') && el('chain_seed_random').checked ? 1 : 0,
  }
}

function precheckRuntimeSettings(settings) {
  const backend = String(settings.planner_backend || '')
  const model = String(settings.planner_model || '').trim()
  if (backend === 'openai-relay' && !model) {
    return 'openai-relay 必须填写规划模型（可从上方中转站选模型后保存中转配置）'
  }
  if (backend === 'template-v2' && model) {
    return 'template-v2 不接外部模型，请清空规划模型后再保存'
  }
  return ''
}

function maybeFillModelFromRelay() {
  const backend = el('planner_backend')?.value
  const model = el('planner_model')
  if (!model || backend !== 'openai-relay') return
  if (String(model.value || '').trim()) return
  const selected = el('relay_selected_model')?.value
  if (selected) {
    model.value = selected
    setNote('settingsNote', '已从中转站填入模型 ' + selected + '，请点保存', 'busy')
  }
}

function renderFeatures(features) {
  const rows = Object.values(features || {})
  el('featureBody').innerHTML = rows.map((row) => {
    const on = row.enabled === 1
    return '<tr><td>' + row.title + '</td><td>' + row.id + '</td><td>' + row.group + '</td><td><span class="badge ' + (on ? 'on' : 'off') + '">' + (on ? '开放' : '关闭') + '</span></td><td><button data-feature="' + row.id + '" data-enabled="' + (on ? 0 : 1) + '">' + (on ? '关闭' : '开放') + '</button></td></tr>'
  }).join('')
}

function renderJobs(rows, queue) {
  el('activeValue').textContent = String(queue?.active ?? 0)
  el('queuedValue').textContent = String(queue?.queued ?? 0)
  el('queueChip').innerHTML = '<i class="ph ph-queue"></i> 队列 ' + (queue?.active ?? 0) + '/1 · 待 ' + (queue?.queued ?? 0)
  if (!rows || !rows.length) { el('jobBody').innerHTML = '<tr><td colspan="6">还没有流水线</td></tr>'; return }
  el('jobBody').innerHTML = rows.map((p) => {
    const slot = p.queue && p.queue.slot ? p.queue.slot : ''
    const pos = p.queue && p.queue.position ? ('#' + p.queue.position) : slot
    const actions = []
    if (p.url) actions.push('<a href="' + p.url.replace(/^\/media/, 'http://127.0.0.1:9906/media') + '" target="_blank" rel="noreferrer">成片</a>')
    if (p.canStop) actions.push('<button data-stop="' + p.id + '">停止</button>')
    return '<tr><td>' + p.session + '</td><td>' + p.stage + '</td><td>' + p.status + '</td><td>' + pos + '</td><td>' + (p.lastAction || '') + '</td><td>' + (actions.join(' ') || '-') + '</td></tr>'
  }).join('')
}

async function refresh() {
  const data = await api('/api/overview')
  el('userChip').innerHTML = '<i class="ph ph-user"></i> ' + data.username
  el('studioOrigin').textContent = data.studio
  const status = data.status || {}
  el('instanceChip').innerHTML = '<i class="ri-server-line"></i> ' + (status.instance || 'studio') + ' · ' + (status.status || status.error || 'unknown')
  el('instanceChip').className = 'chip ' + (status.status === 'running' ? 'ok' : 'bad')
  fillSettings(data.settings.settings, data.settings.revision, data.settings.note)
  fillRelay(data.relay)
  renderFeatures(data.features.features)
  renderJobs(data.queue.jobs || [], data.queue)
  logBox({ status: status.status || status.error, queue: { active: data.queue.active, queued: data.queue.queued } })
}

el('relayForm').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const btn = el('btnSaveRelay')
  if (btn) btn.disabled = true
  setNote('relayNote', '保存中…', 'busy')
  try {
    const payload = {
      provider: el('relay_provider').value,
      base_url: el('relay_base_url').value,
      selected_model: el('relay_selected_model').value,
    }
    if (el('relay_api_key').value.trim()) payload.api_key = el('relay_api_key').value.trim()
    const saved = await api('/api/relay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
    fillRelay(saved)
    setNote('relayNote', '已保存中转配置' + (saved.selected_model ? (' · ' + saved.selected_model) : ''), 'ok')
    if (saved.selected_model) {
      const settings = readSettingsForm()
      settings.planner_backend = 'openai-relay'
      settings.planner_model = saved.selected_model
      const next = await api('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings }) })
      fillSettings(next.settings, next.revision, next.note)
      setNote('settingsNote', '已保存 · revision ' + String(next.revision || '').slice(0, 12), 'ok')
      setNote('relayNote', '已保存中转配置，并同步规划模型 ' + saved.selected_model, 'ok')
    }
    logBox('relay saved')
  } catch (e) {
    setNote('relayNote', e.message, 'bad')
    logBox(e.message)
  } finally {
    if (btn) btn.disabled = false
  }
})

el('btnSyncRelay').onclick = async () => {
  try {
    setNote('relayNote', '正在同步模型...', 'busy')
    const saved = await api('/api/relay/sync', { method: 'POST' })
    fillRelay(saved)
    setNote('relayNote', '已同步 ' + (saved.models?.length || 0) + ' 个模型', 'ok')
    logBox({ synced: saved.models?.length || 0, model: saved.selected_model })
  } catch (e) {
    setNote('relayNote', e.message, 'bad')
    logBox(e.message)
  }
}

el('runtimeForm').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const btn = el('btnSaveSettings') || el('runtimeForm').querySelector('button[type="submit"]')
  const settings = readSettingsForm()
  const pre = precheckRuntimeSettings(settings)
  if (pre) {
    setNote('settingsNote', pre, 'bad')
    logBox(pre)
    return
  }
  if (btn) btn.disabled = true
  setNote('settingsNote', '保存中…', 'busy')
  try {
    const data = await api('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings }) })
    fillSettings(data.settings, data.revision, data.note)
    setNote('settingsNote', '已保存 · revision ' + String(data.revision || '').slice(0, 12), 'ok')
    logBox('settings saved ' + String(data.revision || '').slice(0, 12))
  } catch (e) {
    setNote('settingsNote', e.message, 'bad')
    logBox(e.message)
  } finally {
    if (btn) btn.disabled = false
  }
})

el('featureBody').onclick = async (ev) => {
  const btn = ev.target.closest('[data-feature]')
  if (!btn) return
  btn.disabled = true
  setNote('featureNote', '保存中…', 'busy')
  try {
    const current = await api('/api/features')
    const features = current.features
    features[btn.getAttribute('data-feature')].enabled = Number(btn.getAttribute('data-enabled'))
    const saved = await api('/api/features', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ features }) })
    renderFeatures(saved.features)
    setNote('featureNote', '功能开关已更新', 'ok')
  } catch (e) {
    setNote('featureNote', e.message, 'bad')
    logBox(e.message)
  } finally {
    btn.disabled = false
  }
}

el('jobBody').onclick = async (ev) => {
  const btn = ev.target.closest('[data-stop]')
  if (!btn) return
  try {
    await api('/api/pipeline/' + encodeURIComponent(btn.getAttribute('data-stop')) + '/stop', { method: 'POST' })
    await refresh()
  } catch (e) { logBox(e.message) }
}

el('btnRefresh').onclick = () => refresh().catch((e) => logBox(e.message))
el('btnOn').onclick = () => api('/api/power-on', { method: 'POST' }).then(refresh).catch((e) => logBox(e.message))
el('btnOff').onclick = () => { if (!confirm('确认关闭 AutoDL 实例？')) return; api('/api/power-off', { method: 'POST' }).then(refresh).catch((e) => logBox(e.message)) }
el('btnLogout').onclick = () => api('/api/logout', { method: 'POST' }).then(() => { location.href = '/login.html' }).catch(() => { location.href = '/login.html' })

function syncTimingModeUi() {
  const mode = el('timing_mode')?.value || 'auto'
  const input = el('seconds_per_segment')
  const hint = el('seconds_per_segment_hint')
  const auto = mode === 'auto'
  if (input) {
    input.disabled = auto
    input.title = auto ? 'AI 自动模式下此项不生效，仅预先规划（fixed）使用' : '预先规划：每段固定秒数'
  }
  if (hint) hint.hidden = !auto
}

function syncChainSeedUi() {
  const randomOn = !!(el('chain_seed_random') && el('chain_seed_random').checked)
  const input = el('chain_seed')
  const hint = el('chain_seed_hint')
  if (input) {
    input.disabled = randomOn
    input.title = randomOn ? '每次入队随机生成' : '固定 chain seed'
  }
  if (hint) hint.hidden = !randomOn
}

function syncPlannerModelHint() {
  const backend = el('planner_backend')?.value
  const model = el('planner_model')
  if (!model) return
  if (backend === 'template-v2') model.placeholder = 'template-v2 必须留空'
  else if (backend === 'grok-cli') model.placeholder = '可选，默认 grok-4.6'
  else model.placeholder = 'openai-relay 必填模型 ID'
}

el('planner_backend')?.addEventListener('change', () => {
  syncPlannerModelHint()
  maybeFillModelFromRelay()
})
el('timing_mode')?.addEventListener('change', syncTimingModeUi)
el('chain_seed_random')?.addEventListener('change', syncChainSeedUi)

refresh().catch((e) => {
  logBox(e.message)
  if (String(e.message).includes('未登录')) location.href = '/login.html'
})
