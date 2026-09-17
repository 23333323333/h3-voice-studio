#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pack = join(root, 'studio', '_pack')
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
