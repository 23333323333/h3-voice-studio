import { planPromptsWithGrokCli } from './grok-cli-plan.mjs'
import { planPrompts as templatePlan } from './prompt-plan.mjs'
import { loadRelay, relayCredential } from './relay-settings.mjs'

function fail(message, status = 502, code = 'RELAY_PLAN_FAILED') {
  const err = new Error(message)
  err.status = status
  err.code = code
  throw err
}

function extractText(payload) {
  const choice = payload?.choices?.[0]?.message?.content
  if (typeof choice === 'string' && choice.trim()) return choice
  const parts = payload?.candidates?.[0]?.content?.parts
  if (Array.isArray(parts)) {
    const text = parts.map((part) => part?.text || '').join('\n').trim()
    if (text) return text
  }
  fail('中转站未返回规划文本')
}

function parsePrompts(text, expected) {
  const chunks = String(text).split(/\n\s*---\s*\n/).map((item) => item.trim()).filter(Boolean)
  if (chunks.length === expected) return chunks
  const numbered = String(text).split(/\n(?=第\s*\d+\s*段|Shot\s*\d+|SEG\s*\d+)/i).map((item) => item.trim()).filter(Boolean)
  if (numbered.length === expected) return numbered
  fail('中转站返回的分段数是 ' + chunks.length + '，口播需要 ' + expected + ' 段')
}

export async function planPromptsWithRelay({ brief, presenter, item, itemLook, assets, settings, relayFile, relaySecretFile, timeoutMs }) {
  const backend = String(settings?.planner_backend || 'template-v2')
  if (backend === 'grok-cli') return planPromptsWithGrokCli({ brief, presenter, item, itemLook, assets, settings, timeoutMs })
  if (backend !== 'openai-relay') return templatePlan({ brief, presenter, item, itemLook, assets, settings })
  const loaded = await loadRelay(relayFile, relaySecretFile)
  const cred = relayCredential(loaded.record, loaded.secret)
  const model = String(settings.planner_model || loaded.record.selected_model || '').trim()
  if (!model) fail('openai-relay requires planner_model', 409, 'RELAY_MODEL_MISSING')
  const draft = templatePlan({ brief, presenter, item, itemLook, assets, settings: { ...settings, planner_backend: 'template-v2', planner_model: '' } })
  const system = [
    'You rewrite H3 Continuous storyboard prompts.',
    'Return exactly ' + draft.prompts.length + ' prompt blocks separated by a line containing only ---.',
    'Rewrite and enrich the English line starting with "Visual performance only (never spoken):" — fuller MB-PERFORM emotion in English (goal/obstacle → body strategy → breath/gaze/posture → speak).',
    'Each Visual performance line MUST include explicit English tone/emotion words (e.g. tone: surprised, earnest, resigned, curious, reactive); body action alone is not enough. Never write Chinese stage notes (no 语气带 / 视觉表演).',
    'Preserve or strengthen the English line "Vocal delivery (never spoken aloud): …" immediately before Speak ONLY / <d>; never put tone words inside <d>.',
    'Keep Visual performance / Vocal delivery / Speak / <d> separated by blank lines.',
    'Preserve Chinese dialogue inside <d>[Chinese] …</d> exactly (no speaker prefix like 主播：); do not move performance notes into the spoken tag; do not speak English stage/vocal notes.',
    'Do not invent game stats. Keep presenter identity from Picture 1 and item identity from Picture 2.',
  ].join(' ')
  const user = draft.prompts.map((prompt, index) => 'SEG ' + (index + 1) + '\n' + prompt).join('\n\n')
  const url = cred.provider === 'gemini'
    ? cred.base_url.replace(/\/v1$/, '') + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent'
    : cred.base_url.replace(/\/v1$/, '') + '/v1/chat/completions'
  const headers = { 'content-type': 'application/json' }
  const target = new URL(url)
  let body
  if (cred.provider === 'gemini') {
    target.searchParams.set('key', cred.api_key)
    body = { contents: [{ role: 'user', parts: [{ text: system + '\n\n' + user }] }], generationConfig: { temperature: Number(settings.planner_temperature || 0.4) } }
  } else {
    headers.authorization = 'Bearer ' + cred.api_key
    body = { model, temperature: Number(settings.planner_temperature || 0.4), messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }
  }
  let res
  try {
    res = await fetch(target, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs || 300000) })
  } catch (err) {
    fail(String(err.message || err).replace(/Bearer\s+\S+/g, 'Bearer [redacted]'))
  }
  const text = await res.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    const title = (text.match(/<title>([^<]*)<\/title>/i) || [])[1] || ''
    const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 180)
    fail(
      '中转站返回了非 JSON（HTTP ' + res.status + (title ? ' · ' + title.trim() : '') + '）：' + snippet,
      res.status >= 400 ? res.status : 502,
      'RELAY_NON_JSON',
    )
  }
  if (!res.ok) fail((payload?.error?.message || payload?.error || ('HTTP ' + res.status)).toString().slice(0, 300), res.status)
  const prompts = parsePrompts(extractText(payload), draft.prompts.length)
  return { ...draft, backend: 'openai-relay', model, prompts, relay: { provider: cred.provider, base_url: cred.base_url } }
}
