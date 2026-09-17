import { createServer } from 'node:http'

const PORT = Number(process.env.H3_MOCK_RELAY_PORT || 9908)
const REQUIRED_KEY = process.env.H3_MOCK_RELAY_KEY || 'sk-h3-mock-relay'
const calls = []

function send(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(payload)
}

function unauthorized(res) {
  send(res, 401, { error: { message: 'invalid api key', type: 'invalid_request_error' } })
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function promptsFromUser(text) {
  const blocks = String(text || '').split(/\n\s*\n/).filter((block) => /^SEG\s+\d+/i.test(block.trim()))
  if (blocks.length) return blocks.map((block) => block.replace(/^SEG\s+\d+\s*/i, '').trim())
  return []
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const auth = String(req.headers.authorization || '')
  if (auth !== 'Bearer ' + REQUIRED_KEY) return unauthorized(res)
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    calls.push({ path: url.pathname, method: req.method })
    return send(res, 200, {
      object: 'list',
      data: [
        { id: 'h3-mock-planner', object: 'model' },
        { id: 'gpt-4.1-mini', object: 'model' },
      ],
    })
  }
  if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
    const raw = await readBody(req)
    const body = raw ? JSON.parse(raw) : {}
    const user = (body.messages || []).find((row) => row.role === 'user')?.content || ''
    const source = promptsFromUser(user)
    const prompts = (source.length ? source : ['missing']).map((prompt, index) => prompt.replace('<Subject 1>', '<Subject 1> MOCK' + (index + 1)))
    calls.push({ path: url.pathname, method: req.method, model: body.model, segments: prompts.length })
    return send(res, 200, {
      id: 'chatcmpl-h3-mock',
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: prompts.join('\n---\n') } }],
    })
  }
  send(res, 404, { error: { message: 'unknown mock route' } })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(JSON.stringify({ ok: true, listen: 'http://127.0.0.1:' + PORT, models: '/v1/models' }))
})
