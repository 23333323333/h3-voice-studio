export function summarizeRemoteError(err) {
  const msg = String((err && err.message) || err || 'AutoDL 状态失败').replace(/\r/g, '')
  if (/www\.autodl\.art/.test(msg) && /timed? ?out|Timeout/i.test(msg)) {
    return 'AutoDL 控制面超时（www.autodl.art）'
  }
  if (/remote\.py timeout/i.test(msg)) return 'AutoDL 状态超时'
  const lines = msg.split('\n').map((line) => line.trim()).filter(Boolean)
  const useful = lines.filter((line) => {
    if (/^Traceback/.test(line)) return false
    if (/^File "/.test(line)) return false
    if (/^The above exception/.test(line)) return false
    if (/^During handling of/.test(line)) return false
    if (/^\^+$/.test(line)) return false
    if (/\.py", line \d+/.test(line)) return false
    return true
  })
  const last = useful.pop() || 'AutoDL 状态失败'
  return last.replace(/\s+\(exit \d+\)$/, '').slice(0, 180)
}

export function summarizeComfyError(err) {
  const msg = String((err && err.message) || err || 'Comfy 未连接').replace(/\r/g, '')
  if (/<!DOCTYPE|<html|404 Not Found|non-json\s+404/i.test(msg)) return 'Comfy 未连接'
  if (/timed? ?out|Timeout/i.test(msg)) return 'Comfy 超时'
  return msg.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Comfy 未连接'
}
