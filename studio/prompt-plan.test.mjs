import assert from 'node:assert/strict'
import test from 'node:test'
import {
  planPrompts,
  visualPerformanceForPrompt,
  bareDialogueForPrompt,
  formatH3DialogueTag,
  extractDialogueFromPrompt,
  assemblePerformanceProse,
  vocalDeliveryClause,
  inferEmotionDefault,
} from './prompt-plan.mjs'
import { DEFAULT_SETTINGS } from './runtime-settings.mjs'

test('visualPerformanceForPrompt keeps English and strips CJK-heavy notes', () => {
  const en = visualPerformanceForPrompt('He lifts the prop beside his right shoulder, then speaks.')
  assert.equal(en, 'He lifts the prop beside his right shoulder, then speaks.')
  // idempotent when already prefixed by caller
  assert.equal(visualPerformanceForPrompt(en), en)
  // CJK-heavy → English placeholder (win-sync behavior)
  const cjk = visualPerformanceForPrompt('目标是说服观众；他抬物入画，呼吸一提，视线锁镜再开口。')
  assert.match(cjk, /He performs the beat with clear, readable body action/)
  assert.doesNotMatch(cjk, /[\u3400-\u9FFF]/)
  // unwrap old Chinese paren wrapper then replace CJK
  const fromParen = visualPerformanceForPrompt('（视觉表演：已有包装）')
  assert.match(fromParen, /He performs the beat with clear, readable body action/)
})

test('planPrompts isolates English performance from spoken <d>[Chinese] with blank lines', () => {
  const plan = planPrompts({
    brief: '今天讲这根木杖。',
    settings: { ...DEFAULT_SETTINGS, timing_mode: 'fixed', seconds_per_segment: 8 },
    performanceBeats: [{
      title: '开场',
      dialogue: '今天讲这根木杖。',
      action: 'He looks down the lens and lifts the staff beside his right shoulder; breath lifts slightly before he speaks.',
    }],
  })
  assert.equal(plan.prompts.length, 1)
  const block = plan.prompts[0]
  assert.match(block, /Visual performance only \(never spoken\):/)
  assert.match(block, /tone: /)
  assert.match(block, /<d>\[Chinese\] 今天讲这根木杖。<\/d>/)
  assert.doesNotMatch(block, /<d>主播：/)
  assert.equal(extractDialogueFromPrompt(block), '今天讲这根木杖。')
  assert.equal(bareDialogueForPrompt(plan.beats[0].line), '今天讲这根木杖。')
  // blank line separation between performance and Vocal delivery / Speak / <d>
  assert.match(block, /Visual performance only \(never spoken\):.+\n\nVocal delivery \(never spoken aloud\):/)
  assert.match(block, /Vocal delivery \(never spoken aloud\):.+\nSpeak ONLY the exact Chinese characters/)
  assert.match(block, /the Chinese after \[Chinese\]/)
  const spoken = block.match(/<d>(?:\[Chinese\]\s*)?([\s\S]*?)<\/d>/i)[1]
  assert.equal(spoken.trim(), '今天讲这根木杖。')
  assert.doesNotMatch(spoken, /主播：|Visual performance|Vocal delivery|tone:/)
  assert.doesNotMatch(block, /语气带|（视觉表演/)
})

test('assembled prompt merges English tone into visual performance and <d>[Chinese]', () => {
  const plan = planPrompts({
    brief: '什么，这件比前一件还贵？',
    settings: { ...DEFAULT_SETTINGS, timing_mode: 'fixed', seconds_per_segment: 8 },
    performanceBeats: [{
      title: '反应',
      dialogue: '什么，这件比前一件还贵？',
      action: 'He keeps the prop in his right hand with a slight backward body check, then recenters to speak.',
      expression: 'brows tighten slightly',
      gaze: 'eyes lock on the lens',
      tone: 'surprised',
    }],
  })
  const block = plan.prompts[0]
  assert.match(block, /Visual performance only \(never spoken\):/)
  assert.match(block, /tone: surprised/)
  assert.match(block, /brows tighten slightly/)
  assert.match(block, /eyes lock on the lens/)
  assert.match(block, /He keeps the prop/)
  assert.match(block, /Vocal delivery \(never spoken aloud\): surprised but restrained Mandarin/)
  const spoken = block.match(/<d>(?:\[Chinese\]\s*)?([\s\S]*?)<\/d>/i)[1]
  assert.equal(spoken.trim(), '什么，这件比前一件还贵？')
  assert.doesNotMatch(spoken, /surprised|tone:|Vocal|主播：/)
  assert.equal(extractDialogueFromPrompt(block), '什么，这件比前一件还贵？')
  assert.equal(formatH3DialogueTag('什么，这件比前一件还贵？'), '<d>[Chinese] 什么，这件比前一件还贵？</d>')
  assert.equal(formatH3DialogueTag('主播：什么，这件比前一件还贵？'), '<d>[Chinese] 什么，这件比前一件还贵？</d>')
  assert.match(block, /Visual performance only \(never spoken\):.+\n\nVocal delivery/)
  assert.doesNotMatch(block, /语气带|（视觉表演/)
})

test('missing tone/expression infers English emotional default into performance', () => {
  const assembled = assemblePerformanceProse({
    action: 'He lifts the prop into frame, then speaks.',
    title: '反应',
    dialogue: '什么，这件还更贵？',
  })
  assert.match(assembled.prose, /tone: /)
  assert.match(assembled.prose, /surprised|curious|reactive/)
  assert.match(assembled.prose, /He lifts the prop into frame/)
  assert.doesNotMatch(assembled.prose, /语气带|神情/)
  const vocal = vocalDeliveryClause({ title: '反应', dialogue: '什么，这件还更贵？' })
  assert.match(vocal, /^Vocal delivery \(never spoken aloud\): /)
  assert.doesNotMatch(vocal, /<d>/)
  const emo = inferEmotionDefault({ title: '开场', dialogue: '大家好，今天讲茶具。' })
  assert.equal(emo.label, 'warm')
  assert.equal(emo.zh, 'warm')
})

test('default fallback performance is English with <d>[Chinese]', () => {
  const plan = planPrompts({
    brief: '你好。',
    settings: { ...DEFAULT_SETTINGS, timing_mode: 'fixed' },
  })
  assert.match(plan.prompts[0], /Visual performance only \(never spoken\):/)
  assert.match(plan.prompts[0], /tone: /)
  assert.match(plan.prompts[0], /Vocal delivery \(never spoken aloud\):/)
  assert.match(plan.prompts[0], /<d>\[Chinese\] 你好。<\/d>/)
  assert.doesNotMatch(plan.prompts[0], /<d>主播：/)
  assert.doesNotMatch(plan.prompts[0], /语气带|（视觉表演/)
})

test('legacy <d>主播：…</d> still extracts bare dialogue', () => {
  assert.equal(extractDialogueFromPrompt('x <d>主播：旧格式台词。</d> y'), '旧格式台词。')
  assert.equal(bareDialogueForPrompt('<d>[Chinese] 新格式。</d>'), '新格式。')
  assert.equal(bareDialogueForPrompt('<d>主播：旧格式。</d>'), '旧格式。')
})
