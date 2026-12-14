import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { FORWARD_MARK, lanInterfaces, pickInterface, selectHosts, startForward, startListeners } from './forward.js'
import { registerControl, path as CONTROL } from './index.js'
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const TOKEN = 'A'.repeat(43)
const COOKIE = `dsh-auth-${'b'.repeat(43)}=session-1`
const seen = []

const upstream = http.createServer((req, res) => {
  seen.push({ url: req.url, host: req.headers.host, origin: req.headers.origin, mark: req.headers[FORWARD_MARK] })
  if (req.url === '/move') return res.writeHead(302, { location: `${target}/chat` }).end()
  if (req.url === `/?token=${TOKEN}`) {
    return res.writeHead(303, { location: './', 'set-cookie': `${COOKIE}; Path=/; HttpOnly` }).end()
  }
  if (req.headers.cookie === COOKIE && req.url === '/') return res.end('app')
  if (req.url === '/pairing/request' && req.method === 'POST') {
    return res.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ id: 'r1', code: '3JVRJL2J', pollIntervalMs: 2000 }))
  }
  if (req.url === CONTROL) return res.writeHead(401).end('unauthorized')
  res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' })
    .end('<!doctype html><form id="token-form"></form><dsh-device-pairing></dsh-device-pairing>')
})
upstream.on('upgrade', (req, socket) => {
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
  socket.once('data', chunk => socket.write(chunk))
})
upstream.listen(0, '127.0.0.1')
await once(upstream, 'listening')
const target = `http://127.0.0.1:${upstream.address().port}`

const send = (url, options = {}, body = '') => new Promise((resolve, reject) => {
  const reply = http.request(url, { agent: false, ...options }, res => {
    const chunks = []
    res.on('data', chunk => chunks.push(chunk))
    res.on('end', () => resolve({
      status: res.statusCode,
      headers: res.headers,
      body: Buffer.concat(chunks).toString(),
    }))
  })
  reply.on('error', reject)
  reply.end(body)
})

let forward
try {
  // 0. Sort and deduplicate by IP, independent of adapter name.
  const ipv4 = address => ({ family: 'IPv4', address })
  const list = lanInterfaces({ VMware: [ipv4('192.168.177.1')], WLAN: [ipv4('192.168.1.54'),ipv4('192.168.1.54')], Meta: [ipv4('198.18.0.1')] })
  assert.equal(list.length, 3)
  assert.deepEqual(selectHosts(list), ['192.168.1.54'])
  assert.deepEqual(selectHosts(list, 'all'), ['192.168.1.54','192.168.177.1','198.18.0.1'])
  assert.deepEqual(selectHosts(list, '192.168.177.1'), ['192.168.177.1'])
  assert.deepEqual(selectHosts(list, 'local'), [])
  assert.deepEqual(selectHosts(list, '198.18.0.1'), ['198.18.0.1'])
  const vpn = lanInterfaces({ utun4: [ipv4('100.118.0.1')], lo: [ipv4('127.0.0.1')] })
  assert.deepEqual(selectHosts(vpn), ['100.118.0.1'])
  assert.deepEqual(selectHosts([...list, ...vpn], '100.118.0.1'), ['100.118.0.1'])
  assert.throws(() => selectHosts(list, '203.0.113.99'), /network/)
  assert.equal(pickInterface(list)?.ip, '192.168.1.54')
  assert.equal(pickInterface(lanInterfaces({ VMware: [ipv4('10.0.0.2')] }))?.ip, '10.0.0.2')
  assert.deepEqual(list.map(a => a.ip), ['192.168.1.54', '192.168.177.1', '198.18.0.1'])
  for (const item of lanInterfaces()) assert.ok(net.isIPv4(item.ip))

  // 1. Only loopback upstreams are accepted
  await assert.rejects(async () => startForward({ target: 'http://example.com:80', host: '127.0.0.1', port: 0 }), { message: 'target' })

  // A loopback copy owns the origin; every LAN copy reuses its bound port.
  const probe = net.createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const shared = probe.address().port
  await new Promise(resolve => probe.close(resolve))

  forward = await startListeners({ target, lanHosts: ['127.0.0.2','127.0.0.3'], port: shared })
  assert.equal(forward.port, shared)
  assert.equal(forward.proxyUrl, `http://127.0.0.1:${shared}`)
  assert.equal((await send(`http://127.0.0.3:${forward.port}/`)).status, 401)
  const base = forward.lanUrl.replace(/\/$/, '')
  assert.equal(forward.lanUrl, `http://127.0.0.2:${shared}/`)
  assert.equal((await send(forward.lanUrl)).status, 401)
  // The forwarder only serves its own authority; a foreign Host or a mismatched
  // Origin is refused instead of being rewritten for the native listener.
  assert.equal((await send(`${base}/move`, { headers: { host: 'example.test', origin: 'https://example.test' } })).status, 403)
  assert.equal((await send(`${base}/`, { headers: { host: 'example.test' } })).status, 403)
  assert.equal((await send(`${base}/move`)).headers.location, '/chat')

  // 2. The official anonymous page passes through untouched
  const anonymous = await send(`${base}/`)
  assert.equal(anonymous.status, 401)
  assert.ok(anonymous.body.includes('id="token-form"'))
  assert.ok(anonymous.body.includes('<dsh-device-pairing'))

  // 3. Host and Origin are rewritten to the upstream authority; the marker survives
  assert.equal(seen.at(-1).host, new URL(target).host)
  assert.equal(seen.at(-1).mark, '1')
  await send(`${base}/`, { method: 'POST', headers: { origin: base, 'content-type': 'text/plain' } }, 'x')
  assert.equal(seen.at(-1).origin, target)
  assert.equal(seen.at(-1).host, new URL(target).host)

  // 4. The official token exchange and its cookie work through the forwarder
  const login = await send(`${base}/?token=${TOKEN}`)
  assert.equal(login.status, 303)
  assert.equal(login.headers.location, './')
  assert.ok(login.headers['set-cookie'][0].startsWith(`dsh-auth-`))
  assert.equal((await send(`${base}/`, { headers: { cookie: COOKIE } })).body, 'app')

  // 6. The plugin adds no login route of its own: legacy queries reach the official server unchanged
  assert.equal((await send(`${base}/?pwd=old`)).status, 401)
  assert.equal(seen.at(-1).url, '/?pwd=old')
  assert.equal((await send(`${base}/_lan_login`, { method: 'POST', headers: { origin: base } }, 'password=old')).status, 401)

  // 7. The control endpoint is not reachable as a phone session
  assert.equal((await send(`${base}${CONTROL}`)).status, 401)

  // 7a. A phone's pairing request reaches the official Host with rewritten authority
  const pairing = await send(`${base}/pairing/request`, {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json' },
  }, '{"id":"r1","secret":"x"}')
  assert.equal(pairing.status, 200)
  assert.match(pairing.body, /3JVRJL2J/)
  assert.equal(seen.at(-1).host, new URL(target).host)
  assert.equal(seen.at(-1).origin, target)

  // 7b. A fixed key exchanges for a cookie and never reaches the upstream as a query
  const key = randomBytes(32).toString('base64url')
  const keyed = await startListeners({ target, lanHosts: ['127.0.0.2'], port: 0, token: key })
  const denied = await send(`${keyed.lanUrl}?key=wrong`, { redirect: 'manual' })
  assert.equal(denied.status, 403)
  const exchanged = await send(`${keyed.lanUrl}?key=${key}`, { redirect: 'manual' })
  assert.equal(exchanged.status, 303)
  assert.equal(exchanged.headers.location, '/')
  assert.match(exchanged.headers['set-cookie'][0], /^dsh_web_connect_key=/)
  assert.ok(!exchanged.headers.location.includes('key'))
  await keyed.close()

  // 7c. Only key-based devices are capped; a newer login signs the oldest out.
  const devices = new Map()
  const evicted = new Set()
  let max = 1
  const session = {
    valid: () => true,
    issue(existing, info = {}) {
      if (existing && devices.has(existing)) return existing
      const value = randomBytes(32).toString('base64url')
      if (devices.size >= max) {
        let oldest
        for (const [id, row] of devices) if (!oldest || row.seenAt < oldest.row.seenAt) oldest = { id, row }
        if (oldest) { devices.delete(oldest.id); evicted.add(oldest.id) }
      }
      devices.set(value, { seenAt: Date.now(), sockets: new Set() })
      return value
    },
    touch(id) {
      const row = devices.get(id)
      if (!row) return false
      row.seenAt = Date.now()
      return true
    },
    attach(id, socket) { devices.get(id)?.sockets.add(socket); return true },
    detach(id, socket) { devices.get(id)?.sockets.delete(socket) },
    evictedId: id => evicted.has(id),
    kick: id => devices.delete(id),
    kickAll: () => devices.clear(),
    count: () => devices.size,
    setMax: value => { max = value },
  }
  const capped = await startListeners({ target, lanHosts: ['127.0.0.2'], port: 0, token: key, session })
  const capBase = capped.lanUrl.replace(/\/$/, '')
  const first = await send(`${capBase}/?key=${key}`, { headers: { origin: capBase }, redirect: 'manual' })
  assert.equal(first.status, 303)
  assert.equal(session.count(), 1)
  assert.match(first.headers['set-cookie'][1], /^dsh_web_connect_device=/)
  const secondDevice = await send(`${capBase}/?key=${key}`, { headers: { origin: capBase }, redirect: 'manual' })
  assert.equal(secondDevice.status, 303, 'a newer login takes the slot instead of being refused')
  assert.equal(session.count(), 1, 'still one device')
  // The older device is signed out on its next request.
  const staleCookie = first.headers['set-cookie'][1].split(';')[0]
  const stale = await send(`${capBase}/`, { headers: { origin: capBase, cookie: staleCookie }, redirect: 'manual' })
  assert.equal(stale.status, 429)
  assert.match(stale.body, /Signed out by another device/)
  // The new device works.
  const freshCookie = secondDevice.headers['set-cookie'][1].split(';')[0]
  assert.notEqual((await send(`${capBase}/`, { headers: { origin: capBase, cookie: freshCookie }, redirect: 'manual' })).status, 429)
  // Official-token sessions are never limited.
  assert.notEqual((await send(`${capBase}/`, { headers: { origin: capBase, cookie: COOKIE }, redirect: 'manual' })).status, 429)
  await capped.close()

  // 8. WebSocket upgrades are forwarded end to end
  const socket = net.connect(forward.port, '127.0.0.2', () => {
    socket.write([
      'GET /ws HTTP/1.1', `Host: 127.0.0.2:${forward.port}`, 'Upgrade: websocket',
      'Connection: Upgrade', `Origin: ${base}`, '', '',
    ].join('\r\n'))
  })
  const head = await new Promise((resolve, reject) => {
    let buffer = ''
    socket.on('data', chunk => {
      buffer += chunk.toString()
      if (buffer.includes('\r\n\r\n')) {
        socket.write('ping')
        socket.once('data', echo => { socket.end(); resolve({ head: buffer, echo: echo.toString() }) })
      }
    })
    socket.on('error', reject)
  })
  assert.match(head.head, /^HTTP\/1\.1 101/)
  assert.equal(head.echo, 'ping')

  // 9. Closing releases the port
  const second = forward.lanUrl
  await forward.close()
  forward = null
  await assert.rejects(send(second), { code: 'ECONNREFUSED' })
  await assert.rejects(send(`http://127.0.0.3:${shared}/`), { code: 'ECONNREFUSED' })
  const blocker = net.createServer().listen(shared, '127.0.0.2')
  await once(blocker, 'listening')
  try {
    await assert.rejects(startListeners({ target, lanHosts: ['127.0.0.3','127.0.0.2'], port: shared }), { code: 'EADDRINUSE' })
    await assert.rejects(send(`http://127.0.0.3:${shared}/`), { code: 'ECONNREFUSED' })
    forward = await startListeners({ target, port: 0 })
    assert.equal(forward.lanUrl, '')
    // With no LAN host the loopback copy still binds, so a random port is chosen.
    assert.ok(forward.port >= 1024 && forward.port !== shared)
    assert.deepEqual(forward.bound, ['127.0.0.1'])
  } finally { blocker.close() }
} finally {
  await forward?.close()
  upstream.close()
  upstream.closeAllConnections()
}

// 10. Host-side control route guards, without binding a LAN port
let handler
let cleanup
const providers = []
const dir = mkdtempSync(join(tmpdir(), 'web-connect-check-'))
const mount = () => registerControl({
  webServer: {
    getOrigin: () => target,
    port: 14040,
    register: row => { handler = row.handler; return () => { handler = null } },
  },
  connection: {
    authentication: { register: provider => { providers.push(provider); return () => providers.pop() } },
    createPeer: () => ({ principal: { kind: 'owner' }, dispose() {} }),
  },
  effect: fn => { cleanup = fn() },
}, dir)
mount()
function callControl({ peer = { principal: { kind: 'owner' } }, remote = '127.0.0.1', headers = {}, method = 'GET', body } = {}) {
  return new Promise(resolve => {
    let status = 200
    let payload = ''
    const events = {}
    const req = {
      method, socket: { remoteAddress: remote }, headers,
      on(event, run) { events[event] = run },
    }
    const res = {
      setHeader() {},
      writeHead(code) { status = code },
      end(value = '') { payload = value; resolve({ status, json: payload ? JSON.parse(payload) : null }) },
    }
    handler(req, res, peer)
    queueMicrotask(() => {
      if (body) events.data?.(Buffer.from(body))
      events.end?.()
    })
  })
}

const host = new URL(target).host
const panel = { host, 'x-web-connect-panel': '1' }
assert.equal((await callControl({ peer: { principal: { kind: 'guest' } }, headers: panel })).status, 403)
assert.equal((await callControl({ remote: '192.168.1.54', headers: panel })).status, 403)
assert.equal((await callControl({ headers: { ...panel, [FORWARD_MARK]: '1' } })).status, 403)
assert.equal((await callControl({ headers: { 'x-web-connect-panel': '1', host: 'evil.test' } })).status, 403)
assert.equal((await callControl({ headers: { host } })).status, 403)

const status = await callControl({ headers: panel })
assert.equal(status.status, 200)
assert.equal(status.json.running, false)
assert.equal(status.json.port, 14040)
assert.equal(status.json.savedPort, 14040)
assert.equal(typeof status.json.panelKey, 'string')
assert.equal(status.json.maxKeyDevices, 1)
assert.equal(status.json.keyDeviceCount, 0)
assert.deepEqual(status.json.devices, [])
assert.equal((await callControl({ method: 'POST', headers: { ...panel, 'content-type': 'application/json' }, body: '{}' })).status, 403)
assert.equal(status.json.autoStart, false)
const invalid = await callControl({
  method: 'POST',
  headers: { ...panel, 'content-type': 'application/json', 'x-web-connect-key': status.json.panelKey },
  body: JSON.stringify({ action: 'start', port: 0, selection: '192.0.2.99' }),
})
assert.equal(invalid.json.error, 'network')
const post = async (state, data) => (await callControl({ method: 'POST', headers: {
  ...panel, 'content-type': 'application/json', 'x-web-connect-key': state.panelKey,
}, body: JSON.stringify(data) })).json

// A bad port is refused, and 0 means "let the OS choose a free port".
assert.equal((await post(status.json, { action: 'start', port: 80, selection: 'local' })).error, 'input')
assert.equal((await post(status.json, { action: 'start', port: 70000, selection: 'local' })).error, 'input')
const random = await post(status.json, { action: 'start', port: 0, selection: 'local' })
assert.equal(random.running, true)
assert.equal(random.error, '')
assert.ok(Number.isInteger(random.port) && random.port >= 1024)
assert.deepEqual(random.bound, ['127.0.0.1'])
assert.equal(random.savedPort, 0)
const fixedPort = random.port
assert.equal((await post(random, { action: 'stop' })).running, false)

// A chosen port is remembered and reused, so a restart keeps the same address.
const chosen = await post(random, { action: 'start', port: fixedPort, selection: 'local' })
assert.equal(chosen.running, true)
assert.equal(chosen.port, fixedPort)
assert.equal(chosen.savedPort, fixedPort)
assert.match(chosen.key, /^[A-Za-z0-9_-]{43}$/)
const keyBefore = chosen.key
const replaced = await post(chosen, { action: 'key' })
assert.match(replaced.key, /^[A-Za-z0-9_-]{43}$/)
assert.notEqual(replaced.key, keyBefore)
assert.equal(replaced.running, true)
assert.equal(replaced.port, fixedPort)
// The key device limit is validated, persisted and defaults to one.
assert.equal((await post(replaced, { action: 'deviceLimit', value: 0 })).error, 'input')
assert.equal((await post(replaced, { action: 'deviceLimit', value: 99 })).error, 'input')
const limited = await post(replaced, { action: 'deviceLimit', value: 3 })
assert.equal(limited.maxKeyDevices, 3)
assert.equal(limited.error, '')
assert.equal((await post(limited, { action: 'deviceKick', id: 'bogus' })).error, 'input')
assert.equal((await post(limited, { action: 'deviceKickAll' })).keyDeviceCount, 0)
const next = await post(chosen, { action: 'config', autoStart: true, port: fixedPort, selection: 'local' })
// Turning on auto-start records the choice without interrupting the running server.
assert.equal(next.running, true)
assert.equal(next.autoStart, true)
assert.equal(next.savedPort, fixedPort)
await cleanup()
mount()
const resumed = (await callControl({ headers: panel })).json
assert.equal(resumed.running, true)
assert.deepEqual(resumed.bound, ['127.0.0.1'])
assert.equal(resumed.port, fixedPort)
assert.equal((await post(resumed, {action:'config', autoStart:false})).running, true)
await cleanup()
mount()
assert.equal((await callControl({ headers: panel })).json.running, false)
await cleanup?.()
assert.equal(handler, null)
unlinkSync(join(dir, 'config.json'))
rmdirSync(dir)

console.log('Forwarding, native auth passthrough, WS and control guards PASS')
