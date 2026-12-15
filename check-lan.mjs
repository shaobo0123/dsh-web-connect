import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { FORWARD_MARK, lanInterfaces, validAuthority, startForward, startListeners } from './forward.js'
import { registerControl, path as CONTROL } from './index.js'
import { mkdtempSync, unlinkSync, rmdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const TOKEN = 'A'.repeat(43)
const COOKIE = `dsh-auth-${'b'.repeat(43)}=session-1`
const seen = []

const LOGIN_PAGE_HTML = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<form id="token-form" action="./" method="get"><label for="token">输入登录令牌或链接</label><p class="hint">在已登录设备的「设置 → 远程连接」中复制链接，粘贴到此处</p></form>
<dsh-device-pairing></dsh-device-pairing><script>
(function () {
  const locales = {"zh":{"tokenLabel":"输入登录令牌或链接","tokenHint":"在已登录设备的「设置 → 远程连接」中复制链接，粘贴到此处","tokenInvalid":"此登录令牌无效或已过期，请粘贴新的令牌后重试"},"en":{"tokenLabel":"Enter a login token or link","tokenHint":"On a signed-in device, copy the link from Settings → Remote connection and paste it here.","tokenInvalid":"This login token is invalid or expired. Paste a current token and try again."}};
  const form = document.getElementById("token-form");
  const input = document.getElementById("token");
  const pending = undefined;
  const t = locales.zh;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (pending !== void 0) return;
    let token = input.value.trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) try {
      const values = new URL(token).searchParams.getAll("token");
      token = values.length === 1 ? values.join("") : "";
    } catch (_invalidUrl) {
      token = "";
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      error.textContent = t.tokenInvalid;
      return;
    }
    const target = new URL(form.action);
    target.searchParams.set("token", token);
    fetch(target.href).then(response => {
      if (response.status === 200) location.replace("./");
    });
  });
  function exchangeQr(token) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return;
  }
})();
</script></html>`

const upstream = http.createServer((req, res) => {
  seen.push({ url: req.url, host: req.headers.host, origin: req.headers.origin, encoding: req.headers['accept-encoding'], mark: req.headers[FORWARD_MARK] })
  if (req.url === '/move') return res.writeHead(302, { location: `${target}/chat` }).end()
  if (req.url === `/?token=${TOKEN}`) {
    return res.writeHead(303, { location: './', 'set-cookie': `${COOKIE}; Path=/; HttpOnly` }).end()
  }
  if (req.url.startsWith('/?token=')) return res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' }).end('invalid token')
  if (req.headers.cookie === COOKIE && req.url === '/') return res.end('app')
  if (req.url === '/pairing/request' && req.method === 'POST') {
    return res.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ id: 'r1', code: '3JVRJL2J', pollIntervalMs: 2000 }))
  }
  if (req.url === CONTROL) return res.writeHead(401).end('unauthorized')
  res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' })
    .end(LOGIN_PAGE_HTML)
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
  // 0. Enumerate assigned non-loopback IPv4 addresses, including VPN interfaces.
  const ipv4 = address => ({ family: 'IPv4', address })
  const list = lanInterfaces({ VMware: [ipv4('192.168.177.1')], WLAN: [ipv4('192.168.1.54'),ipv4('192.168.1.54')], Meta: [ipv4('198.18.0.1')] })
  assert.equal(list.length, 3)
  assert.equal(validAuthority('100.118.0.1', 14040, '100.118.0.1:14040'), true)
  assert.equal(validAuthority('100.118.0.1', 14040, 'example.test'), false)
  assert.equal(validAuthority('100.118.0.1', 14040, '100.118.0.1:80'), false)
  assert.equal(validAuthority('127.0.0.1', 14040, 'example.test'), true)
  assert.deepEqual(list.map(a => a.ip), ['192.168.1.54', '192.168.177.1', '198.18.0.1'])
  for (const item of lanInterfaces()) assert.ok(net.isIPv4(item.ip))

  // 1. Only loopback upstreams are accepted
  await assert.rejects(async () => startForward({ target: 'http://example.com:80', host: '127.0.0.1', port: 0 }), { message: 'target' })

  // One wildcard socket handles every IPv4 address.
  const probe = net.createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const shared = probe.address().port
  await new Promise(resolve => probe.close(resolve))

  forward = await startListeners({ target, port: shared })
  assert.equal(forward.port, shared)
  assert.equal(forward.proxyUrl, `http://127.0.0.1:${shared}`)
  assert.deepEqual(forward.bound, ['0.0.0.0'])
  const base = forward.proxyUrl
  assert.equal((await send(`${base}/move`, { headers: { origin: 'https://example.test' } })).status, 403)
  assert.equal((await send(`${base}/`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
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
  const keyed = await startListeners({ target, port: 0, token: key })
  const denied = await send(`${keyed.proxyUrl}/?key=wrong`, { redirect: 'manual' })
  assert.equal(denied.status, 403)
  const exchanged = await send(`${keyed.proxyUrl}/?key=${key}`, { redirect: 'manual' })
  assert.equal(exchanged.status, 303)
  assert.equal(exchanged.headers.location, '/')
  assert.match(exchanged.headers['set-cookie'][0], /^dsh_web_connect_key=/)
  assert.ok(!exchanged.headers.location.includes('key'))
  await keyed.close()

  // 7b2. A plain address opens our login page; official login is passed through unchanged.
  const portal = await startListeners({ target, port: 0, token: key })
  const portalBase = portal.proxyUrl
  const seenBeforePortal = seen.length
  const portalPage = await send(`${portalBase}/`)
  assert.equal(portalPage.status, 200)
  assert.match(portalPage.body, /name="key"/)
  assert.match(portalPage.body, /官方登录 \/ 申请设备配对/)
  assert.equal(seen.length, seenBeforePortal + 1, 'the official listener first checks whether this visitor is signed in')
  assert.equal(seen.at(-1).url, '/')
  assert.equal(portalPage.headers['cache-control'], 'no-store')
  assert.match(portalPage.headers['content-security-policy'], /form-action 'self'/)
  const official = await send(`${portalBase}/?web-connect=official`, { headers: { 'accept-encoding': 'gzip' }, redirect: 'manual' })
  assert.equal(official.status, 401)
  assert.equal(official.body, LOGIN_PAGE_HTML, 'the official login page is passed through without changes')
  assert.equal(seen.at(-1).url, '/', 'the plugin-only query is removed before reaching DSH')
  assert.equal(seen.at(-1).encoding, 'gzip', 'the official page remains compressed normally')
  const formHeaders = { origin: portalBase, 'content-type': 'application/x-www-form-urlencoded' }
  const malformed = await send(`${portalBase}/?web-connect=login`, { redirect: 'manual' })
  assert.equal(malformed.status, 400)
  const rejectedForm = await send(`${portalBase}/?web-connect=login`, { method: 'POST', headers: formHeaders, redirect: 'manual' }, 'key=wrong')
  assert.equal(rejectedForm.status, 403)
  assert.match(rejectedForm.body, /密钥不正确或已失效/)
  assert.equal(rejectedForm.headers['set-cookie'], undefined)
  const wrongQuery = await send(`${portalBase}/?key=wrong`, { redirect: 'manual' })
  assert.equal(wrongQuery.status, 403)
  assert.match(wrongQuery.body, /name="key"/)
  const loginForm = await send(`${portalBase}/?web-connect=login`, {
    method: 'POST', headers: formHeaders, redirect: 'manual',
  }, `key=${encodeURIComponent(key)}`)
  assert.equal(loginForm.status, 303)
  assert.equal(loginForm.headers.location, './')
  assert.match(loginForm.headers['set-cookie'][0], /^dsh_web_connect_key=/)
  const shortPortal = await startListeners({ target, port: 0, token: '654321' })
  try {
    const shortForm = await send(`${shortPortal.proxyUrl}/?web-connect=login`, {
      method: 'POST', headers: { ...formHeaders, origin: shortPortal.proxyUrl }, redirect: 'manual',
    }, 'key=654321')
    assert.equal(shortForm.status, 303)
    assert.match(shortForm.headers['set-cookie'][0], /^dsh_web_connect_key=654321;/)
  } finally { await shortPortal.close() }
  for (let i = 0; i < 8; i++) {
    assert.equal((await send(`${portalBase}/?web-connect=login`, {
      method: 'POST', headers: formHeaders, redirect: 'manual',
    }, 'key=wrong')).status, 403)
  }
  const throttled = await send(`${portalBase}/?web-connect=login`, {
    method: 'POST', headers: formHeaders, redirect: 'manual',
  }, `key=${encodeURIComponent(key)}`)
  assert.equal(throttled.status, 429)
  assert.ok(Number(throttled.headers['retry-after']) > 0)
  assert.match(throttled.body, /尝试次数过多/)
  await portal.close()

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
  const capped = await startListeners({ target, port: 0, token: key, session })
  const capBase = capped.proxyUrl
  const first = await send(`${capBase}/?key=${key}`, { headers: { origin: capBase }, redirect: 'manual' })
  assert.equal(first.status, 303)
  assert.equal(session.count(), 1)
  assert.match(first.headers['set-cookie'][1], /^dsh_web_connect_device=/)
  const secondDevice = await send(`${capBase}/?web-connect=login`, {
    method: 'POST', headers: { origin: capBase, 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'manual',
  }, `key=${encodeURIComponent(key)}`)
  assert.equal(secondDevice.status, 303, 'a newer login takes the slot instead of being refused')
  assert.equal(secondDevice.headers.location, './')
  assert.match(secondDevice.headers['set-cookie'][0], /^dsh_web_connect_key=/)
  assert.match(secondDevice.headers['set-cookie'][1], /^dsh_web_connect_device=/)
  assert.equal(session.count(), 1, 'still one device')
  // The older device is signed out on its next request.
  const staleCookie = first.headers['set-cookie'][1].split(';')[0]
  const freshCookie = secondDevice.headers['set-cookie'][1].split(';')[0]
  const stale = await send(`${capBase}/`, { headers: { origin: capBase, cookie: staleCookie }, redirect: 'manual' })
  assert.equal(stale.status, 429)
  assert.match(stale.body, /Signed out by another device/)
  const staleBrowser = await send(`${capBase}/`, {
    headers: { origin: capBase, cookie: staleCookie, accept: 'text/html' }, redirect: 'manual',
  })
  assert.equal(staleBrowser.status, 401)
  assert.match(staleBrowser.body, /name="key"/)
  assert.match(staleBrowser.body, /此设备已断开，请重新登录/)
  assert.ok(staleBrowser.headers['set-cookie'].some(value => value.startsWith('dsh_web_connect_device=;')))
  assert.ok(staleBrowser.headers['set-cookie'].some(value => value.startsWith('dsh_web_connect_key=;')))
  const officialFromStale = await send(`${capBase}/?web-connect=official`, {
    headers: { origin: capBase, cookie: staleCookie, accept: 'text/html' }, redirect: 'manual',
  })
  assert.equal(officialFromStale.status, 401)
  assert.equal(officialFromStale.body, LOGIN_PAGE_HTML)
  assert.ok(officialFromStale.headers['set-cookie'].some(value => value.startsWith('dsh_web_connect_device=;')))
  assert.ok(officialFromStale.headers['set-cookie'].some(value => value.startsWith('dsh_web_connect_key=;')))
  assert.equal(session.count(), 1, 'choosing official login does not touch the key device count')
  const officialFromMixed = await send(`${capBase}/?web-connect=official`, {
    headers: { origin: capBase, cookie: `${COOKIE}; ${freshCookie}`, accept: 'text/html' }, redirect: 'manual',
  })
  assert.equal(officialFromMixed.status, 200)
  assert.equal(officialFromMixed.body, 'app')
  assert.ok(officialFromMixed.headers['set-cookie'].some(value => value.startsWith('dsh_web_connect_device=;')))
  // The new device works.
  assert.notEqual((await send(`${capBase}/`, { headers: { origin: capBase, cookie: freshCookie }, redirect: 'manual' })).status, 429)
  // Official-token sessions are never limited.
  assert.notEqual((await send(`${capBase}/`, { headers: { origin: capBase, cookie: COOKIE }, redirect: 'manual' })).status, 429)
  const nativeRejectsPluginKey = await send(`${capBase}/?token=${key}`, { redirect: 'manual' })
  assert.equal(nativeRejectsPluginKey.status, 401)
  assert.equal(nativeRejectsPluginKey.body, 'invalid token', 'the official login flow is not modified')
  const nativeToken = await send(`${capBase}/?token=${TOKEN}`, { redirect: 'manual' })
  assert.equal(nativeToken.status, 303)
  assert.match(nativeToken.headers['set-cookie'][0], /^dsh-auth-/)
  assert.equal(session.count(), 1, 'native token sessions never use the key device slots')
  await capped.close()

  // 8. WebSocket upgrades are forwarded end to end
  const socket = net.connect(forward.port, '127.0.0.1', () => {
    socket.write([
      'GET /ws HTTP/1.1', `Host: 127.0.0.1:${forward.port}`, 'Upgrade: websocket',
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
  const second = `${forward.proxyUrl}/`
  await forward.close()
  forward = null
  await assert.rejects(send(second), { code: 'ECONNREFUSED' })
  const blocker = net.createServer().listen(shared, '0.0.0.0')
  await once(blocker, 'listening')
  try {
    await assert.rejects(startListeners({ target, port: shared }), { code: 'EADDRINUSE' })
    forward = await startListeners({ target, port: 0 })
    assert.ok(forward.port >= 1024 && forward.port !== shared)
    assert.deepEqual(forward.bound, ['0.0.0.0'])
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
const legacy = randomBytes(32).toString('base64url')
writeFileSync(join(dir, 'config.json'), JSON.stringify({ key: legacy }))
let credential, failWrite = false
const mount = () => registerControl({
  credentials: {
    async modifyRecord(id, mutate) {
      assert.equal(id, 'web-connect/fixed-key')
      if (failWrite) throw Error('storage')
      credential = (await mutate(credential)) ?? credential
      return credential
    },
  },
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
await mount()
assert.equal(credential.key, legacy)
assert.ok(!readFileSync(join(dir, 'config.json'), 'utf8').includes(legacy))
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
assert.equal(status.json.preferForward, false)
assert.equal(status.json.port, 14040)
assert.equal(status.json.savedPort, 14040)
assert.equal(typeof status.json.panelKey, 'string')
assert.equal(status.json.maxKeyDevices, 1)
assert.equal(status.json.keyDeviceCount, 0)
assert.deepEqual(status.json.devices, [])
assert.equal((await callControl({ method: 'POST', headers: { ...panel, 'content-type': 'application/json' }, body: '{}' })).status, 403)
assert.equal(status.json.autoStart, false)
const post = async (state, data) => (await callControl({ method: 'POST', headers: {
  ...panel, 'content-type': 'application/json', 'x-web-connect-key': state.panelKey,
}, body: JSON.stringify(data) })).json

// A bad port is refused, and 0 means "let the OS choose a free port".
assert.equal((await post(status.json, { action: 'start', port: 80 })).error, 'input')
assert.equal((await post(status.json, { action: 'start', port: 70000 })).error, 'input')
const random = await post(status.json, { action: 'start', port: 0 })
assert.equal(random.running, true)
assert.equal(random.error, '')
assert.ok(Number.isInteger(random.port) && random.port >= 1024)
assert.deepEqual(random.bound, ['0.0.0.0'])
assert.equal(random.savedPort, 0)
const fixedPort = random.port
assert.equal((await post(random, { action: 'stop' })).running, false)

// A chosen port is remembered and reused, so a restart keeps the same address.
const chosen = await post(random, { action: 'start', port: fixedPort })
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
const custom = '012345'
for (const value of [null, '', custom.slice(1), 'x'.repeat(129), custom + ';', custom + ' ', custom + '文']) {
  const bad = await post(replaced, { action: 'setKey', value })
  assert.equal(bad.error, 'invalidKey')
  assert.equal(bad.key, replaced.key)
}
failWrite = true
assert.equal((await post(replaced, { action: 'setKey', value: custom })).error, 'storage')
failWrite = false
const redeem = key => send(`http://127.0.0.1:${fixedPort}/?key=${encodeURIComponent(key)}`)
assert.equal((await redeem(replaced.key)).status, 303)
const updated = await post(replaced, { action: 'setKey', value: custom })
assert.equal(updated.key, custom)
assert.equal(updated.keyDeviceCount, 0)
assert.equal((await redeem(replaced.key)).status, 403)
assert.equal((await redeem('文'.repeat(custom.length))).status, 403)
assert.equal((await redeem(custom)).status, 303)
assert.equal((await post(updated, { action: 'setKey', value: custom })).keyDeviceCount, 1)
assert.ok(providers.at(-1).authenticate({ headers: { cookie: `dsh_web_connect_key=${custom}` } }))
// The key device limit is validated, persisted and defaults to one.
assert.equal((await post(replaced, { action: 'deviceLimit', value: 0 })).error, 'input')
assert.equal((await post(replaced, { action: 'deviceLimit', value: 99 })).error, 'input')
const limited = await post(replaced, { action: 'deviceLimit', value: 3 })
assert.equal(limited.maxKeyDevices, 3)
assert.equal(limited.error, '')
assert.equal((await post(limited, { action: 'deviceKick', id: 'bogus' })).error, 'input')
assert.equal((await post(limited, { action: 'deviceKickAll' })).keyDeviceCount, 0)
const next = await post(chosen, { action: 'config', autoStart: true, port: fixedPort })
// Turning on auto-start records the choice without interrupting the running server.
assert.equal(next.running, true)
assert.equal(next.autoStart, true)
assert.equal(next.savedPort, fixedPort)
await cleanup()
await mount()
const resumed = (await callControl({ headers: panel })).json
assert.equal(resumed.key, custom)
assert.ok(!readFileSync(join(dir, 'config.json'), 'utf8').includes(custom))
assert.equal(resumed.running, true)
assert.deepEqual(resumed.bound, ['0.0.0.0'])
assert.equal(resumed.port, fixedPort)
assert.equal(resumed.preferForward, true)
assert.equal((await post(resumed, {action:'config', autoStart:false})).running, true)
const off = await post(resumed, { action: 'stop', rememberMode: true })
assert.equal(off.running, false)
assert.equal(off.autoStart, false)
assert.equal(off.preferForward, true)
await cleanup()
await mount()
const remembered = (await callControl({ headers: panel })).json
assert.equal(remembered.running, false)
assert.equal(remembered.preferForward, true)
const restored = await post(remembered, { action: 'start', port: remembered.savedPort })
assert.equal(restored.running, true)
assert.equal(restored.port, fixedPort)
const changePort = (currentPort, port) => post(restored, { action: 'changePort', currentPort, port })
assert.equal((await changePort(fixedPort, 80)).error, 'input')
const occupied = net.createServer()
occupied.listen(0, '0.0.0.0')
await once(occupied, 'listening')
try {
  const conflict = await changePort(fixedPort, occupied.address().port)
  assert.equal(conflict.error, 'port')
  assert.equal(conflict.port, fixedPort)
  assert.equal(conflict.savedPort, fixedPort)
  assert.equal((await redeem(custom)).status, 303)
} finally {
  await new Promise(resolve => occupied.close(resolve))
}
const moved = await changePort(fixedPort, 0)
assert.equal(moved.error, '')
assert.notEqual(moved.port, fixedPort)
assert.equal(moved.savedPort, 0)
assert.equal((await send(`http://127.0.0.1:${moved.port}/?key=${custom}`)).status, 303)
assert.equal((await changePort(fixedPort, 0)).error, 'stale')
assert.equal((await changePort(moved.port, fixedPort)).port, fixedPort)
const localOnly = await post(restored, { action: 'stop' })
assert.equal(localOnly.running, false)
assert.equal(localOnly.preferForward, false)
await cleanup()
await mount()
assert.equal((await callControl({ headers: panel })).json.preferForward, false)
assert.equal((await callControl({ headers: panel })).json.running, false)
await cleanup()
// v2.3.3's wildcard bind requires an explicit opt-in for configs saved with an address selection.
writeFileSync(join(dir, 'config.json'), JSON.stringify({ port: fixedPort, autoStart: true, selection: '192.168.1.54', preferForward: true }))
await mount()
const legacyState = (await callControl({ headers: panel })).json
assert.equal(legacyState.running, false)
assert.equal(legacyState.autoStart, false)
assert.equal(legacyState.preferForward, true)
const optedIn = await post(legacyState, { action: 'start', port: legacyState.savedPort })
assert.equal(optedIn.running, true)
assert.deepEqual(optedIn.bound, ['0.0.0.0'])
const wildcardConfig = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))
assert.equal(wildcardConfig.selection, undefined)
assert.equal(wildcardConfig.autoStart, true)
await cleanup?.()
assert.equal(handler, null)
unlinkSync(join(dir, 'config.json'))
rmdirSync(dir)

console.log('Forwarding, native auth passthrough, WS and control guards PASS')
