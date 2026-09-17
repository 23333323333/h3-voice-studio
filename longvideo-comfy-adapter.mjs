import { randomUUID } from 'node:crypto'

const GRID = 17
const OFFSET = 5

// H3 Continuous samples at 24 fps; the source clip may be 30 fps, but using 30
// here would overstate the requested duration and produce the wrong target grid.
export function frameLength(seconds, fps = 24) {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('seconds must be positive')
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('fps must be positive')
  const requested = Math.ceil(seconds * fps)
  return Math.max(OFFSET, Math.ceil((requested - OFFSET) / GRID) * GRID + OFFSET)
}

/**
 * Build the API graph shipped by ComfyUI-H3-Continuous.  The canvas JSON in
 * workflows/h3_continuous.json is not an API prompt and must not be POSTed as-is.
 * H3 uses 24fps internally and each segment is limited to 15 seconds; the
 * chain_state link is the latent handoff (there is no VAE round trip here).
 */
export function buildH3ContinuousPrompt({
  session,
  prompts,
  seconds,
  reference,
  extraReferences = [],
  width = 480,
  height = 864,
  chainSeed = 8814402,
  handoffSeconds = 1.625,
  handoffMode = 'latent',
  driftArrest = 0,
  steps = 20,
  // The only installed MiniMax turbo LoRA is incompatible with the audited
  // pruned INT8 Ref2VA model (shape mismatch). Keep the fail-fast default on
  // the base model; callers must opt in only after a compatibility check.
  turbo = false,
  unet = 'MiniMax/minimax_h3_ref2va_pruned_int8_convrot.safetensors',
  clip = 'MiniMax/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
  videoVae = 'MiniMax/minimax_h3_video_vae_fp16.safetensors',
  audioVae = 'MiniMax/minimax_h3_audio_vae_fp32.safetensors',
  turboLora = 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors',
} = {}) {
  if (typeof session !== 'string' || !session.trim()) throw new Error('session is required')
  if (!Array.isArray(prompts) || !prompts.length || prompts.some(p => typeof p !== 'string' || !p.trim())) {
    throw new Error('prompts must be a non-empty string array')
  }
  if (!Array.isArray(seconds) || seconds.length !== prompts.length || seconds.some(s => !Number.isFinite(s) || s <= 0 || s > 15)) {
    throw new Error('seconds must match prompts and each be in (0, 15]')
  }
  if (typeof reference !== 'string' || !reference.trim()) throw new Error('reference is required')
  if (!Array.isArray(extraReferences) || extraReferences.some(r => typeof r !== 'string' || !r.trim())) {
    throw new Error('extraReferences must be an array of non-empty strings')
  }
  if (extraReferences.length > 8) throw new Error('extraReferences max is 8')
  if (!['latent', 'pixel'].includes(handoffMode)) throw new Error('handoffMode must be latent or pixel')
  if (!Number.isFinite(handoffSeconds) || handoffSeconds < 0 || handoffSeconds > 4) throw new Error('handoffSeconds must be in [0, 4]')
  if (!turbo && steps < 20) throw new Error('without turbo LoRA, steps must be >= 20; 4-step sigmas on the base model are under-sampled')
  if (turbo && (steps < 4 || steps > 8)) throw new Error('turbo LoRA requires steps in [4, 8] (studio default 8)')

  const graph = {
    unet: { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: clip, type: 'minimax', device: 'default' } },
    vae: { class_type: 'VAELoader', inputs: { vae_name: videoVae } },
    audioVae: { class_type: 'VAELoader', inputs: { vae_name: audioVae } },
    sampler: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'res_multistep' } },
    reference: { class_type: 'LoadImage', inputs: { image: reference } },
  }
  extraReferences.forEach((image, i) => {
    graph['reference' + (i + 1)] = { class_type: 'LoadImage', inputs: { image } }
  })
  let model = ['unet', 0]
  if (turbo) {
    graph.lora = { class_type: 'LoraLoaderModelOnly', inputs: { model, lora_name: turboLora, strength_model: 1.0 } }
    model = ['lora', 0]
  }
  graph.sigmas = { class_type: 'BasicScheduler', inputs: { model, scheduler: 'simple', steps, denoise: 1.0 } }
  graph.settings = {
    class_type: 'H3ChainSettings',
    inputs: {
      model, clip: ['clip', 0], vae: ['vae', 0], audio_vae: ['audioVae', 0],
      sampler: ['sampler', 0], sigmas: ['sigmas', 0], width, height,
      chain_seed: chainSeed, session_name: session, ref_image_size: 'match',
      handoff_mode: handoffMode, drift_arrest: driftArrest,
    },
  }
  let previous = null
  prompts.forEach((prompt, index) => {
    const id = `seg${index + 1}`
    const inputs = {
      settings: ['settings', 0], resume: true, prompt, seconds: seconds[index],
      handoff_seconds: index < prompts.length - 1 ? handoffSeconds : 0,
      seed_override: 0, unload_models_after: false, 'images.image_0': ['reference', 0],
    }
    extraReferences.forEach((_, i) => {
      inputs['images.image_' + (i + 1)] = ['reference' + (i + 1), 0]
    })
    if (Object.keys(inputs).some(k => k.startsWith('videos.'))) throw new Error('video sockets must not be present in this builder')
    if (previous) inputs.chain_state = [previous, 1]
    graph[id] = { class_type: 'H3RenderSegment', inputs }
    previous = id
  })
  graph.join = { class_type: 'H3ChainToVideo', inputs: { chain: [previous, 1], crf: 14.0, stabilize: 1 } }
  // H3ChainToVideo writes the joined MP4 itself, but SaveVideo makes the result
  // an explicit ComfyUI output as well, so the API history contains a retrievable
  // artifact instead of only a path string.
  graph.save = {
    class_type: 'SaveVideo',
    inputs: {
      video: ['join', 0],
      filename_prefix: `video/h3_continuous/${session}`,
      format: 'mp4',
      codec: 'h264',
    },
  }
  graph.out = { class_type: 'PreviewAny', inputs: { source: ['join', 1] } }
  return graph
}

/**
 * Inject the small set of generic inputs into an API graph.  A VicLock node is
 * optional. This helper is for single-segment native graphs; use the explicit
 * builder above for H3 Continuous, which declares no VicLock node.
 */
export function injectLongVideoInputs(template, { prompt, length, width, height, seed, license = '' }) {
  if (!template || typeof template !== 'object' || Array.isArray(template)) throw new Error('workflow template must be an object')
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('prompt is required')
  if (!Number.isInteger(length) || length < 5) throw new Error('length must be an integer >= 5')
  const graph = structuredClone(template)
  const nodes = Object.values(graph)
  const textNodes = nodes.filter(n => n?.class_type === 'CLIPTextEncode' || n?.class_type === 'DF_Text' || n?.class_type === 'CR Text')
  if (textNodes.length !== 1) throw new Error(`expected exactly one text node, found ${textNodes.length}`)
  textNodes[0].inputs.text = prompt
  const h3 = nodes.filter(n => ['MiniMaxH3ReferenceToVideo', 'MiniMaxH3ImageToVideo'].includes(n?.class_type))
  if (h3.length !== 1) throw new Error(`expected exactly one H3 video node, found ${h3.length}`)
  Object.assign(h3[0].inputs, { length, width, height })
  const noise = nodes.find(n => n?.class_type === 'RandomNoise')
  if (noise) noise.inputs.noise_seed = seed
  const auth = nodes.filter(n => n?.class_type === 'VicLockAuthNode')
  if (auth.length && (typeof license !== 'string' || license.trim().length < 12 || /[\r\n\0]/.test(license))) {
    throw new Error('A workflow containing VicLockAuthNode requires an explicit license candidate')
  }
  for (const node of auth) node.inputs.license_key = license.trim()
  return graph
}

export async function submitLongVideo(endpoint, workflow, { clientId = randomUUID(), fetchImpl = fetch } = {}) {
  if (!/^https?:\/\//.test(endpoint)) throw new Error('endpoint must be an HTTP(S) URL')
  const response = await fetchImpl(`${endpoint.replace(/\/+$/, '')}/prompt`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: workflow, client_id: clientId }),
    signal: AbortSignal.timeout(60000),
  })
  const payload = await response.json()
  if (!response.ok) throw new Error(`ComfyUI rejected prompt HTTP ${response.status}: ${JSON.stringify(payload)}`)
  if (typeof payload.prompt_id !== 'string' || !payload.prompt_id) throw new Error('ComfyUI response missing prompt_id')
  return { promptId: payload.prompt_id, number: payload.number ?? null }
}
