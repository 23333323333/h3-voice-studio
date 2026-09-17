# _pack

Core payloads are gzip+base64.

- `app.js.gz.b64`, `prompt-plan.mjs.gz.b64`: single files (OK size for git).
- `server.mjs.gz.b64`: rebuilt by `scripts/unpack-h3-core.mjs` from `server.mjs.gz.b64.parts/p00`..`p19` (do not rely on a monolithic upload; MCP/large-file pushes can corrupt ~12KB+ blobs).

Expected sha256 of assembled `server.mjs.gz.b64`:
`728ec057bc2b03ddb164dc5d487fa0631799979bedaf271f03e2b4e85c92bb6e`

Run: `node scripts/unpack-h3-core.mjs`
