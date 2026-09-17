import assert from 'node:assert/strict'
import test from 'node:test'
import { detectKind, normalizeAssets, h3ImagePlan, subjectLines } from './media-assets.mjs'
import { planPrompts } from './prompt-plan.mjs'
import { DEFAULT_SETTINGS } from './runtime-settings.mjs'
import { summarizeComfyError } from './remote-error.mjs'

test('detects image audio video and rejects unknown', () => {
  assert.equal(detectKind('image/png', 'a.png'), 'image')
  assert.equal(detectKind('audio/wav', 'room.wav'), 'audio')
  assert.equal(detectKind('video/mp4', 'clip.mp4'), 'video')
  assert.throws(() => detectKind('application/pdf', 'x.pdf'), /不支持的素材类型/)
})

test('comfy html 404 does not leak into operator copy', () => {
  const html = 'ComfyUI non-json 404: <!DOCTYPE html>\n<html><h1>404 Not Found</h1></html>'
  assert.equal(summarizeComfyError(new Error(html)), 'Comfy 未连接')
})

test('multiple presenters are ordered before items and extras stay out of H3', () => {
  const planned = h3ImagePlan([
    { kind: 'image', role: 'item', name: 'staff.png', label: 'staff' },
    { kind: 'image', role: 'presenter', name: 'bust.jpg', label: 'bust' },
    { kind: 'image', role: 'presenter', name: 'face.jpg', label: 'face' },
    { kind: 'audio', role: 'audio', name: 'room.wav' },
    { kind: 'video', role: 'video', name: 'ref.mp4' },
  ])
  assert.deepEqual(planned.images.map((row) => row.name), ['bust.jpg', 'face.jpg', 'staff.png'])
  assert.equal(planned.heldOut.length, 2)
  assert.match(planned.note, /音频\/视频已入池/)
  assert.throws(() => h3ImagePlan([{ kind: 'video', name: 'only.mp4' }]), /至少 1 张图片/)
})

test('plan mentions every still as its own picture', () => {
  const plan = planPrompts({
    brief: '第一句。\n第二句。',
    assets: [
      { kind: 'image', role: 'presenter', name: 'a.jpg', label: 'the male presenter' },
      { kind: 'image', role: 'presenter', name: 'b.jpg', label: 'the same presenter closer' },
      { kind: 'image', role: 'item', name: 'c.png', label: 'the staff', look: 'walnut shaft' },
    ],
    settings: DEFAULT_SETTINGS,
  })
  assert.equal(plan.prompts.length, 2)
  assert.match(plan.prompts[0], /<Picture 3>/)
  assert.match(plan.prompts[0], /the same presenter closer/)
})
