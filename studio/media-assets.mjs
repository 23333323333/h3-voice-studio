const IMAGE_ROLES = new Set(['presenter', 'item', 'reference'])
const KINDS = new Set(['image', 'audio', 'video'])

function fail(message, status = 400, code = 'ASSET_INVALID') {
  const err = new Error(message)
  err.status = status
  err.code = code
  throw err
}

export function detectKind(mime, name) {
  const m = String(mime || '').toLowerCase()
  const n = String(name || '').toLowerCase()
  if (m.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/.test(n)) return 'image'
  if (m.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|flac)$/.test(n)) return 'audio'
  if (m.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/.test(n)) return 'video'
  fail('不支持的素材类型: ' + (mime || name || 'unknown'), 400, 'ASSET_KIND_UNSUPPORTED')
}

function extFor(kind, name, mime) {
  const n = String(name || '')
  const fromName = n.match(/(\.[a-z0-9]+)$/i)
  if (fromName) return fromName[1].toLowerCase()
  if (kind === 'image') return mime && mime.includes('png') ? '.png' : '.jpg'
  if (kind === 'audio') return '.wav'
  return '.mp4'
}

export function normalizeAssets(raw) {
  if (raw == null) return []
  if (!Array.isArray(raw)) fail('assets must be an array')
  return raw.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail('asset ' + (index + 1) + ' must be an object')
    const name = String(row.name || '').trim() || ('asset-' + (index + 1))
    const mime = String(row.mime || '')
    const kind = row.kind ? String(row.kind) : detectKind(mime, name)
    if (!KINDS.has(kind)) fail('asset ' + name + ' kind is not image/audio/video')
    let role = String(row.role || '')
    if (kind === 'image') {
      if (!role) role = 'reference'
      if (!IMAGE_ROLES.has(role)) fail('图片角色只能是 人设/物品/参考')
    } else {
      role = kind
    }
    const dataUrl = row.dataUrl ? String(row.dataUrl) : ''
    if (dataUrl && !/^data:[^;]+;base64,/.test(dataUrl)) fail('asset ' + name + ' dataUrl must be a base64 data URL')
    return {
      id: String(row.id || ('asset_' + (index + 1))),
      kind,
      role,
      name,
      mime,
      label: String(row.label || '').trim(),
      look: String(row.look || '').trim(),
      ext: extFor(kind, name, mime),
      dataUrl,
    }
  })
}

export function h3ImagePlan(raw) {
  const assets = normalizeAssets(raw)
  const images = assets.filter((row) => row.kind === 'image')
  const heldOut = assets.filter((row) => row.kind !== 'image')
  if (!images.length) fail('H3 连续出片需要至少 1 张图片', 400, 'H3_IMAGE_REQUIRED')
  if (images.length > 9) fail('一张 H3 图最多 9 张静帧（1 张主参考 + 8 张附加）', 400, 'H3_IMAGE_LIMIT')
  const presenters = images.filter((row) => row.role === 'presenter')
  if (!presenters.length) fail('至少指定一张人设图', 400, 'H3_PRESENTER_REQUIRED')
  const ordered = [
    ...presenters,
    ...images.filter((row) => row.role === 'item'),
    ...images.filter((row) => row.role === 'reference'),
  ]
  return {
    assets,
    images: ordered,
    heldOut,
    note: heldOut.length
      ? ('H3 连续图只接收静帧；' + heldOut.length + ' 个音频/视频已入池，不送进 GPU')
      : ('H3 将使用 ' + ordered.length + ' 张静帧'),
  }
}

export function subjectLines(raw, fallback = {}) {
  const assets = normalizeAssets(raw)
  const images = assets.length
    ? h3ImagePlan(assets).images
    : null
  if (!images) {
    const presenter = String(fallback.presenter || '').trim() || 'the male presenter in Picture 1'
    const item = String(fallback.item || '').trim() || 'the handheld fictional prop in Picture 2'
    const look = String(fallback.itemLook || '').trim() || 'a physical handheld prop matching Picture 2'
    return {
      pictures: 2,
      lines: [
        '<Subject 1> is ' + presenter + '. Keep identity,wardrobe and indoor room from <Picture 1>. The still portrait pose is not retained.',
        '<Subject 2> is ' + item + ': ' + look + '. Preserve structure and colors from <Picture 2>.',
      ],
    }
  }
  const lines = images.map((row, i) => {
    const pic = '<Picture ' + (i + 1) + '>'
    const label = row.label || (row.role === 'item' ? 'the handheld fictional prop' : (row.role === 'presenter' ? 'the presenter' : 'the reference'))
    if (row.role === 'item') {
      const look = row.look || ('a physical handheld prop matching ' + pic)
      return '<Subject ' + (i + 1) + '> is ' + label + ' in ' + pic + ': ' + look + '. Preserve structure and colors from ' + pic + '.'
    }
    if (row.role === 'presenter') {
      return '<Subject ' + (i + 1) + '> is ' + label + ' in ' + pic + '. Keep identity,wardrobe and indoor room from ' + pic + '. The still portrait pose is not retained.'
    }
    return '<Subject ' + (i + 1) + '> is ' + label + ' in ' + pic + '. Preserve visible identity from ' + pic + '.'
  })
  return { pictures: images.length, lines }
}
