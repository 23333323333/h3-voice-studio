#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pack = join(root, 'studio', '_pack')
const partsDir = join(pack, 'server.mjs.gz.b64.parts')
const WANT = '728ec057bc2b03ddb164dc5d487fa0631799979bedaf271f03e2b4e85c92bb6e'
if (existsSync(partsDir)) {
  const names = readdirSync(partsDir).filter((n) => /^p\d+$/.test(n)).sort()
  const assembled = names.map((n) => readFileSync(join(partsDir, n))).join('')
  const sha = createHash('sha256').update(assembled).digest('hex')
  if (sha !== WANT) throw new Error(`server pack sha256 mismatch: ${sha}`)
  writeFileSync(join(pack, 'server.mjs.gz.b64'), assembled)
  console.log('assembled server.mjs.gz.b64 from', names.length, 'parts')
}
const outs = [
  ['app.js.gz.b64', 'studio/public/app.js'],
  ['prompt-plan.mjs.gz.b64', 'studio/prompt-plan.mjs'],
  ['server.mjs.gz.b64', 'studio/server.mjs'],
]
for (const [src, dest] of outs) {
  const b64 = readFileSync(join(pack, src), 'utf8').trim()
  const buf = gunzipSync(Buffer.from(b64, 'base64'))
  const path = join(root, dest)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, buf)
  console.log('wrote', dest, buf.length)
}
