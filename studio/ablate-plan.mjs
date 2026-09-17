import { planPrompts } from './prompt-plan.mjs'

export const ABLATION_VERSION = 'h3-thought-ablation-v1'

export const VARIANTS = [
  { id: 'full', label: '完整结构', drop: [] },
  { id: 'no_subject', label: '去掉主体定义', drop: ['subject'] },
  { id: 'no_retention', label: '去掉保留分析', drop: ['retention'] },
  { id: 'no_camera', label: '去掉镜头路径', drop: ['camera'] },
  { id: 'no_join', label: '去掉段间接力', drop: ['join'] },
  { id: 'no_dialogue', label: '去掉口播约束', drop: ['dialogue'] },
]

function stripVariant(text, drop) {
  const lines = String(text).split(/\n/)
  let keepSubject = !drop.includes('subject')
  let keepRetention = !drop.includes('retention')
  const out = []
  let mode = 'body'
  for (const line of lines) {
    if (line.startsWith('subject_definitions:')) { mode = 'subject'; if (!keepSubject) continue }
    else if (line.startsWith('summary:')) mode = 'summary'
    else if (line.startsWith('retention_analysis:')) { mode = 'retention'; if (!keepRetention) continue }
    else if (line.startsWith('detailed_description:')) mode = 'detail'
    else if (line.startsWith('overall_soundscape:')) mode = 'sound'
    else if (line.startsWith('non_diegetic_music:')) mode = 'music'
    if (mode === 'subject' && !keepSubject) continue
    if (mode === 'retention' && !keepRetention) continue
    let next = line
    if (mode === 'detail') {
      if (drop.includes('camera')) {
        next = next.replace(/\[Shot 1\][\s\S]*?(?=He is already|The segment opens|His |He )/, '')
      }
      if (drop.includes('join')) {
        next = next.replace('He is already mid-thought looking down the lens, no preamble. ', '')
        next = next.replace('The segment opens on an exact replay of the previous ending and continues without reset. New speech and new gestures start only after 1.75 seconds. ', '')
      }
      if (drop.includes('dialogue')) {
        next = next.replace(' He speaks Mandarin with clear lip motion and exactly these words.', '')
        next = next.replace(/ <d>(?:\[Chinese\]\s*)?[\s\S]*?<\/d>\.?/, '')
      }
    }
    out.push(next)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}

export function ablatePlan(input = {}) {
  const base = planPrompts(input)
  const variants = VARIANTS.map((v) => ({
    id: v.id,
    label: v.label,
    drop: v.drop,
    prompts: base.prompts.map((text) => stripVariant(text, v.drop)),
  }))
  const fullChars = variants[0].prompts.reduce((n, p) => n + p.length, 0)
  const rows = variants.map((v) => {
    const chars = v.prompts.reduce((n, p) => n + p.length, 0)
    return {
      id: v.id,
      label: v.label,
      drop: v.drop,
      chars,
      deltaChars: chars - fullChars,
      hasSubject: v.prompts[0].includes('subject_definitions:'),
      hasRetention: v.prompts[0].includes('retention_analysis:'),
      hasCamera: v.prompts[0].includes('no cut, no pan'),
      hasJoin: v.prompts[1].includes('exact replay'),
      hasDialogue: /<d>/i.test(v.prompts[0]),
    }
  })
  return {
    ok: true,
    version: ABLATION_VERSION,
    beats: base.beats,
    seconds: base.seconds,
    variants,
    table: rows,
  }
}
