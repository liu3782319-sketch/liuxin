import { createServer } from 'node:http'
import { WebSocketServer, WebSocket } from 'ws'

const srv = createServer()
const wss = new WebSocketServer({ server: srv, path: '/ws' })
const clients = new Map()

wss.on('connection', (ws, req) => {
  console.log('[server] new connection')
  clients.set(ws, { type: 'unknown', deviceId: null })

  ws.on('message', (raw, isBinary) => {
    console.log(`[server] msg: type=${typeof raw}, isBuffer=${Buffer.isBuffer(raw)}, isBinary=${isBinary}`)

    if (isBinary) {
      console.log(`[server] binary: ${raw.length} bytes`)
      return
    }

    try {
      const msg = JSON.parse(raw.toString())
      console.log(`[server] json type=${msg.type}, deviceId=${msg.deviceId}`)

      if (msg.type === 'register') {
        clients.set(ws, { type: 'agent', deviceId: msg.deviceId })
        ws.send(JSON.stringify({ type: 'registered', deviceId: msg.deviceId }))
        console.log(`[server] registered: ${msg.deviceId}`)
      }
    } catch (e) {
      console.log(`[server] parse error: ${e.message}`)
    }
  })

  ws.on('close', () => {
    console.log('[server] client disconnected')
    clients.delete(ws)
  })
})

srv.listen(18080, () => {
  console.log('Test server on :18080')

  const c = new WebSocket('ws://127.0.0.1:18080/ws')
  c.on('open', () => {
    console.log('[client] connected')
    c.send(JSON.stringify({ type: 'register', deviceId: 'test_phone' }))
  })
  c.on('message', (raw, isBinary) => {
    console.log(`[client] received: ${raw}`)
  })
  c.on('close', () => {
    console.log('[client] disconnected')
    // Check signaling status
    const agents = []
    for (const [, info] of clients) {
      if (info.type === 'agent') agents.push(info.deviceId)
    }
    console.log(`[server] agents: ${JSON.stringify(agents)}, total: ${clients.size}`)
    srv.close()
    process.exit(0)
  })

  setTimeout(() => {
    c.close()
  }, 2000)
})
