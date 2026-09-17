import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { planPrompts as templatePlan, resolveBriefLines, inferSegmentCount, allocateSegmentSeconds, inferTargetDurationSec, estimateDialogueSeconds, bareDialogueForPrompt } from './prompt-plan.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

function fail(message, status = 502, code = 'GROK_CLI_PLAN_FAILED') {
  const err = new Error(message)
  err.status = status
  err.code = code
  throw err
}

function loadText(rel) {
  const p = join(HERE, rel)
  if (!existsSync(p)) return ''
  return readFileSync(p, 'utf8').trim()
}

function resolveGrokBin() {
  const fromEnv = String(process.env.GROK_CLI_PATH || '').trim()
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const home = process.env.USERPROFILE || process.env.HOME || ''
  const candidates = [
    home + '\\.grok\\bin\\grok.exe',
    home + '/.grok/bin/grok',
    home + '/.local/bin/grok',
    '/home/box/.local/bin/grok',
    '/usr/local/bin/grok',
  ]
  for (const c of candidates) {
    if (c && existsSync(c)) return c
  }
  return ''
}

function runGrokPrompt({ bin, model, prompt, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const args = [
      '-p', prompt,
      '-m', model,
      '--output-format', 'plain',
      '--no-plan',
      '--no-subagents',
      '--disable-web-search',
      '--permission-mode', 'bypassPermissions',
      '--max-turns', '16',
    ]
    const child = spawn(bin, args, { windowsHide: true, env: process.env })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      reject(new Error('Grok CLI timed out after ' + timeoutMs + 'ms'))
    }, timeoutMs || 240000)
    child.stdout.on('data', (d) => { stdout += String(d) })
    child.stderr.on('data', (d) => { stderr += String(d) })
    child.on('error', (err) => { clearTimeout(timer); reject(err) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        reject(new Error((stderr || stdout || ('exit ' + code)).toString().slice(0, 500)))
        return
      }
      const text = String(stdout || '').trim()
      if (!text) reject(new Error('Grok CLI returned empty output: ' + String(stderr).slice(0, 300)))
      else resolve(text)
    })
  })
}

function extractJsonObject(text) {
  const raw = String(text || '').trim()
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fence ? fence[1].trim() : raw
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) fail('Grok CLI 未返回 JSON 对象。前 240 字：' + raw.slice(0, 240))
  try { return JSON.parse(body.slice(start, end + 1)) }
  catch (err) { fail('Grok CLI JSON 解析失败: ' + String(err.message || err) + '；前 240 字：' + raw.slice(0, 240)) }
}

function requireStr(obj, key, label) {
  const v = String(obj?.[key] ?? '').trim()
  if (!v) fail('cot 缺 ' + (label || key))
  return v
}

function normalizeCot(cot, expected, sec) {
  if (!cot || typeof cot !== 'object') fail('缺 cot（A45 制作专员规划内层）')
  const generation_mode = requireStr(cot, 'generation_mode', 'generation_mode')
  const planning_method = requireStr(cot, 'planning_method', 'planning_method')
  const event_logic = requireStr(cot, 'event_logic', 'event_logic')
  const principles = String(cot.principles || cot.原理 || '').trim() || [
    '关系/认知变化、触发物、身体显现路径必须在 event_logic / perform_pass 中可见。',
  ].join('')
  const methodology = String(cot.methodology || '').trim() || [
    'MB-STATE 状态转换；MB-PERFORM 情绪进身体；固定镜头把变化交给画内表演。',
  ].join('')
  let shot_kernel = cot.shot_kernel
  if (typeof shot_kernel === 'string') shot_kernel = shot_kernel.split(/\n+/).map((s) => s.trim()).filter(Boolean)
  if (!Array.isArray(shot_kernel) || shot_kernel.length !== expected) {
    fail('cot.shot_kernel 需要恰好 ' + expected + ' 行')
  }
  const timing_pass = requireStr(cot, 'timing_pass', 'timing_pass')
  const perform_pass = requireStr(cot, 'perform_pass', 'perform_pass')
  const examples_check = requireStr(cot, 'examples_check', 'examples_check')
  let segment_boundaries = cot.segment_boundaries || cot.分段边界 || []
  if (typeof segment_boundaries === 'string') {
    segment_boundaries = segment_boundaries.split(/\n+/).map((x) => String(x).trim()).filter(Boolean)
  }
  if (!Array.isArray(segment_boundaries) || segment_boundaries.length !== expected) {
    fail('cot.segment_boundaries 需要恰好 ' + expected + ' 行（每行写清动作落点+语言气口切开理由）')
  }
  const gate = cot.finish_gate || cot.收束 || cot.checklist || []
  return {
    schema: 'a45-author-5.4-h3-kobro-cot-v1',
    authored_header_contract: 'Style & Char Ref + Shot N continuous prose (H3 segment prompts)',
    generation_mode,
    planning_method,
    event_logic,
    principles,
    methodology,
    shot_kernel,
    timing_pass,
    perform_pass,
    examples_check,
    segment_boundaries,
    finish_gate: Array.isArray(gate) ? gate : [String(gate)],
    expectedSegments: expected,
    secondsPerSegment: sec,
  }
}

function normalizeBeats(arr, expected) {
  if (!Array.isArray(arr) || arr.length !== expected) {
    fail('beats 长度是 ' + (Array.isArray(arr) ? arr.length : 0) + '，需要 ' + expected)
  }
  return arr.map((row, i) => {
    if (!row || typeof row !== 'object') fail('第 ' + (i + 1) + ' 段不是对象')
    const title = String(row.title || ('段' + (i + 1))).trim()
    let dialogue = bareDialogueForPrompt(String(row.dialogue || '').trim())
    const performance = String(row.performance || row.action || '').trim()
    if (!dialogue || !dialogue) fail('第 ' + (i + 1) + ' 段缺 dialogue')
    if (!performance) fail('第 ' + (i + 1) + ' 段缺 performance')
    let tone = String(row.tone || '').trim()
    if (!tone) fail('第 ' + (i + 1) + ' 段缺 tone（English emotion label, must enter performance prose）')
    // Ensure tone lands in performance prose for assemblers that merge fields.
    const performanceWithTone = /tone\s*:/i.test(performance) || performance.toLowerCase().includes(String(tone).toLowerCase())
      ? performance
      : ('tone: ' + tone + '; ' + performance)
    const secRaw = row.seconds ?? row.duration_sec ?? row.sec
    const seconds = secRaw != null && Number.isFinite(Number(secRaw)) ? Number(secRaw) : null
    return {
      title,
      dialogue,
      action: performanceWithTone,
      expression: String(row.expression || '').trim(),
      gaze: String(row.gaze || '').trim(),
      tone,
      performance: performanceWithTone,
      seconds,
    }
  })
}

export async function planPromptsWithGrokCli({ brief, presenter, item, itemLook, assets, settings, timeoutMs }) {
  const backend = String(settings?.planner_backend || '')
  if (backend !== 'grok-cli') {
    return templatePlan({ brief, presenter, item, itemLook, assets, settings })
  }
  const model = String(settings.planner_model || 'grok-4.6').trim() || 'grok-4.6'
  const seedLines = resolveBriefLines(brief, settings)
  const expected = seedLines.length
  const sec = Number(settings.seconds_per_segment || 8)
  const timingMode = String(settings.timing_mode || 'auto').trim() || 'auto'

  const mbPerform = ''
  const mbState = ''
  const cotGuide = [
    'CoT 必填: generation_mode, planning_method, event_logic, principles, methodology, shot_kernel[N], timing_pass, perform_pass, examples_check, segment_boundaries[N], finish_gate',
    '分段: 动作起止+语言气口; 禁止半动作/半句硬切; 尾帧=下一段开始',
    '对白: H3 标签 <d>[Chinese] 台词</d>（无说话人前缀）；禁止外层 <主播：台词> 尖括号包裹',
    '表演: MB-PERFORM English body/emotion chain (goal/obstacle→strategy→trigger→breath/gaze/posture→dialogue as result); tone 必填 English (surprised/earnest/…); 禁止中文语气带; 固定镜头少机械五官清单',
    '状态: MB-STATE 每镜写清开始状态→变化→终态',
    '时长: timing_mode 与 beats[].seconds; 每段 4–15 秒硬上限',
  ].join('\n')
  const ask = [
    '你是 A45 视频提示词制作专员（author / 5.4-shared-timing-table）改写的竖屏口播规划器。',
    '必须先完成 CoT 内层，再产出 beats。只返回一个 JSON 对象。',
    'JSON 结构：',
    '{',
    '  "cot": {',
    '    "generation_mode": "H3-continuous + presenter still; lip-sync from dialogue",',
    '    "planning_method": "...",',
    '    "event_logic": "开场状态→主动作链→硬终态；不变项/禁补造",',
    '    "principles": "原理题作答：关系/认知变化？触发？身体如何显现？必须被看见的是什么？",',
    '    "methodology": "点名 MB-STATE / MB-PERFORM / 固定镜头如何约束本场",',
    '    "shot_kernel": ["开始状态|唯一主动作|中近景+固定镜头|0-8s|尾帧…|连续要点", ...恰好' + expected + '行],',
    '    "timing_pass": "按内容量分配每段秒数与气口；写清总时长与各段 seconds 依据",',
    '    "perform_pass": "总述表演链；对齐 MB-PERFORM",',
    '    "examples_check": "自检：无字段表、无情绪词派运镜、无机械五官清单",',
    '    "segment_boundaries": ["镜1切开理由：动作落点+气口", "...恰好' + expected + '行"],',
    '    "finish_gate": ["每段一个主动作", "尾帧接下一镜", "固定镜头", "对白写入<d>[Chinese] 台词</d>", "无半句/半动作硬切"]',
    '  },',
    '  "beats": [ { "title", "performance", "dialogue", "seconds", "tone" } ...恰好' + expected + '个 ]',
    '}',
    'beats.performance：连续英文表演句（goal/obstacle→body strategy→trigger→breath/gaze/posture→speak），且必须显式带 English tone（tone: surprised 等）；组装器写入 Visual performance only (never spoken): … 并与 Vocal delivery / <d> 空行隔离；禁止中文语气带/视觉表演；不要自己加括号，也不要写进口语字段。',
    'beats.dialogue：逐字中文台词（裸台词），组装器写入 <d>[Chinese] …</d>（无说话人前缀）；禁止 <角色：台词> 尖括号包裹；禁止夹杂旁白/音效/字幕说明；是动作链结果。分段强制：只在动作自然起止与语言气口处切开；禁止主动作中途或半句话腰斩；每段台词必须能在该段动作落点之后说完（同气口）；shot_kernel/timing_pass/segment_boundaries 写明切开理由；尾帧=下一段开始；连续接力约1.6秒会重放段尾，关键句勿贴段末，段尾留气口并闭嘴静持约1秒防叠声。',
    '时长模式 timing_mode=' + timingMode + '：fixed=每段固定 ' + sec + ' 秒（预先规划）；auto=按内容量自动分配（每段硬上限 15 秒，H3 限制）。',
    '建议约 ' + expected + ' 镜；厨房科普口播；固定镜头。',
    'beats[].seconds：该段秒数（可小数到 0.5）；必须与台词字数和动作量匹配；禁止全部写同一个秒数除非内容几乎等长。',
    'JSON beats 形如 { "title","performance","dialogue","seconds","tone" }；tone 必填 English（如 surprised/earnest/resigned/curious），且必须落入 performance 英文表演散文。',
    '',
    '—— 规划要点 ——',
    cotGuide,
    '',
    '—— brief ——',
    String(brief || '').trim(),
  ].join('\n')

  const bin = resolveGrokBin()
  if (!bin) {
    fail('grok-cli binary not found on this box (checked GROK_CLI_PATH, ~/.grok/bin/grok, ~/.local/bin/grok). Install grok or set GROK_CLI_PATH. Settings may still save planner_backend=grok-cli.', 503, 'GROK_CLI_BIN_MISSING')
  }
  const text = await runGrokPrompt({
    bin,
    model,
    prompt: ask,
    timeoutMs: Math.min(Number(timeoutMs || settings.request_timeout_ms || 360000), 600000),
  })
  const parsed = extractJsonObject(text)
  const cot = normalizeCot(parsed.cot, expected, sec)
  const beats = normalizeBeats(parsed.beats, expected)

  const plannedBrief = beats.map((b) => b.dialogue).join('\n')
  const targetDuration = inferTargetDurationSec(brief, settings)
  const allocSettings = { ...settings, target_duration_sec: targetDuration || settings.target_duration_sec }
  const fromModel = beats.map((b) => b.seconds)
  const autoSecs = allocateSegmentSeconds(beats.map((b) => b.dialogue), allocSettings)
  const mergedSecs = timingMode === 'fixed'
    ? Array.from({ length: beats.length }, () => sec)
    : autoSecs.map((s, i) => {
    const m = fromModel[i]
    if (m != null && Number.isFinite(m) && m >= 4 && m <= 15) {
      return Math.min(15, Math.max(4, Math.round(((Number(m) + s) / 2) * 2) / 2))
    }
    return s
  })
  const draft = templatePlan({
    brief: plannedBrief,
    presenter,
    item,
    itemLook,
    assets,
    settings: { ...settings, planner_backend: 'template-v2', planner_model: '', target_duration_sec: targetDuration || settings.target_duration_sec },
    performanceBeats: beats,
  })
  return {
    ...draft,
    seconds: mergedSecs,
    timing_mode: timingMode,
    backend: 'grok-cli',
    model,
    cot,
    performance: beats,
    grokCli: {
      bin,
      model,
      mode: 'a45-author-cot-v1',
      inferred: inferSegmentCount(brief, settings),
      methodologyFiles: ['methodology/H3-KOBRO-COT.md', 'methodology/MB-PERFORM.md', 'methodology/MB-STATE.md'],
    },
  }
}