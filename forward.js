import http from 'node:http'
import os from 'node:os'
import { isIPv4 } from 'node:net'
import { timingSafeEqual } from 'node:crypto'

/** Marks a request that arrived through this forwarder, so local-only routes never treat it as loopback. */
export const FORWARD_MARK = 'x-web-connect-forwarded'

/** Enumerate assigned non-loopback IPv4 addresses, including VPN interfaces. */
export function lanInterfaces(adapters = os.networkInterfaces()) {
  const rows = Object.entries(adapters).flatMap(([name, rows]) => (rows || [])
    .filter(a => a.family === 'IPv4' && !a.internal && isIPv4(a.address) && !a.address.startsWith('127.'))
    .map(a => ({ ip: a.address, name })))
    .sort((a, b) => a.ip.localeCompare(b.ip, 'en', { numeric: true }))
  return rows.filter((row, i) => rows.findIndex(other => other.ip === row.ip) === i)
}

const PASS = /^(?:accept(?:-.*)?|content-type|content-length|user-agent|if-.*|range|cache-control|x-requested-with|upgrade|sec-.*)$/i

/** Cookie the fixed key is exchanged for; the upstream verifies it like any credential. */
export const KEY_COOKIE = 'dsh_web_connect_key'

/** Per-device identity handed out when the shared key is redeemed. */
export const DEVICE_COOKIE = 'dsh_web_connect_device'

/** The device credential issued with the fixed key, or undefined. */
function deviceId(req) {
  const raw = req.headers.cookie
  if (typeof raw !== 'string') return undefined
  for (const part of raw.split(';')) {
    const at = part.indexOf('=')
    if (at < 0) continue
    if (part.slice(0, at).trim() === DEVICE_COOKIE) return part.slice(at + 1).trim() || undefined
  }
  return undefined
}

function loginPage(res, status = 200, message = '') {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  })
  res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>远程 Web 访问 · DSH</title>
<style>
:root{color-scheme:light dark;font:16px/1.55 system-ui,sans-serif}*{box-sizing:border-box}
body{margin:0;min-height:100svh;display:grid;place-items:center;padding:20px;background:light-dark(#f5f7fa,#16171a)}
main{width:min(100%,380px);padding:28px;border:1px solid #8883;border-radius:20px;background:Canvas}
small,a{color:light-dark(#245ac7,#91b6ff)}h1{font-size:23px;margin:6px 0 22px}label,a{font-size:14px}
input,button{display:block;width:100%;border-radius:10px;padding:12px;font:inherit}
input{margin:6px 0 14px;border:1px solid #8888}button{background:#235bd1;color:white;border:none;cursor:pointer}
a{display:block;text-align:center;margin-top:20px}p{font-size:14px;color:light-dark(#b02030,#ff9c9c)}
</style></head><body><main><small>DSH Web Connect</small><h1>远程 Web 访问</h1>
${message ? `<p role="alert">${message}</p>` : ''}
<form method="post" action="?web-connect=login"><label>固定密钥<input type="password" name="key" required minlength="6" maxlength="128" autocomplete="current-password" placeholder="请输入访问密钥"></label>
<button type="submit">登录</button></form><a href="?web-connect=official">官方登录 / 申请设备配对</a></main></body></html>`)
}

export async function startListeners({ target, port, token, session }) {
  const attempts = new Map()
  const server = await startForward({ target, host: '0.0.0.0', port, token, session, attempts })
  return { port: server.port, proxyUrl: `http://127.0.0.1:${server.port}`, bound: [server.host], close: server.close }
}

// Only a local reverse proxy may supply a custom authority.
export function validAuthority(address, port, authority) {
  return Boolean(authority) && (address === '127.0.0.1' || authority === `${address}:${port}`)
}

/**
 * Forward one wildcard IPv4 port to the already running DSH listener.
 * Native login and pairing remain upstream; fixed-key login is handled here.
 * Host and Origin are rewritten to the upstream authority so its own source
 * policy applies, and redirects back to that authority are mapped to the LAN URL.
 */
export function startForward({ target, host, port, token, session, attempts = new Map() }) {
  const upstream = new URL(target)
  if (upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1') throw Error('target')
  const sockets = new Set()
  let closed = false
  let lanOrigin = ''
  const matches = value => {
    if (!token || typeof value !== 'string' || Buffer.byteLength(value) !== Buffer.byteLength(token)) return false
    return timingSafeEqual(Buffer.from(value), Buffer.from(token))
  }

  function rewrite(value) {
    if (value === upstream.origin) return '/'
    if (!value.startsWith(upstream.origin + '/')) return value
    const path = value.slice(upstream.origin.length)
    return path.startsWith('//') ? '/' : path
  }

  function allowed(req) {
    if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) return false
    if (req.headers['sec-fetch-site'] === 'cross-site') return false
    const { host: authority, origin } = req.headers
    if (!validAuthority(req.socket.localAddress, req.socket.localPort, authority)) return false
    if (!origin) return ['GET','HEAD'].includes(req.method) && !req.headers.upgrade
    return origin === `http://${authority}` || (req.socket.localAddress === '127.0.0.1' && origin === `https://${authority}`)
  }

  function outbound(req, upgrade, includePluginCookies = true) {
    const headers = {}
    for (const [key, value] of Object.entries(req.headers)) {
      if (key !== 'host' && key !== 'origin' && PASS.test(key)) headers[key] = value
    }
    headers.host = upstream.host
    const cookies = req.headers.cookie?.split(';').map(c => c.trim())
      .filter(c => /^dsh-(auth|remote)-[\w-]{43}=/.test(c)
        || (includePluginCookies && (c.startsWith(`${KEY_COOKIE}=`) || c.startsWith(`${DEVICE_COOKIE}=`))))
    if (cookies?.length) headers.cookie = cookies.join('; ')
    headers[FORWARD_MARK] = '1'
    if (req.headers.origin) headers.origin = upstream.origin
    if (upgrade) {
      headers.connection = 'Upgrade'
      headers.upgrade = 'websocket'
    }
    return headers
  }

  const track = socket => {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => sockets.delete(socket))
  }

  const server = http.createServer(async (req, res) => {
    if (closed) { res.writeHead(503).end(); return }
    if (!allowed(req)) { res.writeHead(403).end(); return }
    const url = new URL(req.url, 'http://forward.invalid')
    const page = url.searchParams.get('web-connect')
    const form = token && page === 'login'
    const nativeLogin = Boolean(token && page === 'official')
    if (nativeLogin) url.searchParams.delete('web-connect')
    const grantKeyCookies = req => {
      const cookies = [`${KEY_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`]
      if (session) {
        const info = { userAgent: req.headers['user-agent'], ip: req.socket?.remoteAddress }
        const device = session.issue(deviceId(req), info)
        if (!device || !session.touch(device, info)) return null
        cookies.push(`${DEVICE_COOKIE}=${device}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`)
      }
      return cookies
    }
    if (!nativeLogin && (form || url.searchParams.has('key'))) {
      const ip = req.socket.remoteAddress
      const now = Date.now()
      const failures = attempts.get(ip)
      if (failures?.until > now && failures.count >= 8) {
        res.setHeader('retry-after', Math.ceil((failures.until - now) / 1000))
        return loginPage(res, 429, '尝试次数过多，请稍后再试。')
      }
      let value = url.searchParams.get('key')
      if (form) {
        if (req.method !== 'POST' || !req.headers.origin || url.pathname !== '/' ||
            req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return res.writeHead(400).end()
        let body = ''
        try {
          for await (const chunk of req) {
            if (body.length + chunk.length > 2048) return res.writeHead(413).end()
            body += chunk.toString('latin1')
          }
        } catch { return res.destroy() }
        if (closed) return res.writeHead(503).end()
        value = new URLSearchParams(body).get('key')
        url.search = ''
      }
      if (!matches(value)) {
        if (attempts.size >= 1024 && !attempts.has(ip)) attempts.delete(attempts.keys().next().value)
        const entry = attempts.get(ip)
        if (entry?.until > now) entry.count++
        else attempts.set(ip, { count: 1, until: now + 60000 })
        if (url.pathname === '/') return loginPage(res, 403, '密钥不正确或已失效，请重新输入。')
        res.writeHead(403).end()
        return
      }
      attempts.delete(ip)
      url.searchParams.delete('key')
      const cookies = grantKeyCookies(req)
      if (!cookies) {
        res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('Too many devices')
      }
      res.writeHead(303, {
        location: form ? './' : url.pathname + url.search,
        'set-cookie': cookies,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      })
      res.end()
      return
    }
    if (session && !nativeLogin) {
      const id = deviceId(req)
      if (id && !session.touch(id, {
        userAgent: req.headers['user-agent'],
        ip: req.socket?.remoteAddress,
      })) {
        const replaced = session.evictedId?.(id)
        if (token && req.method === 'GET' && url.pathname === '/' && req.headers.accept?.includes('text/html')) {
          res.setHeader('set-cookie', [KEY_COOKIE, DEVICE_COOKIE].map(name => `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`))
          return loginPage(res, 401, '此设备已断开，请重新登录。')
        }
        res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end(replaced ? 'Signed out by another device' : 'Unknown device')
      }
    }
    const upstreamPath = nativeLogin ? url.pathname + url.search : req.url
    const up = http.request({
      hostname: '127.0.0.1', port: upstream.port, path: upstreamPath, method: req.method,
      headers: outbound(req, false, !nativeLogin), agent: false,
    }, reply => {
      if (token && !nativeLogin && req.method === 'GET' && url.pathname === '/' && !url.search &&
          reply.statusCode === 401 && reply.headers['content-type']?.includes('text/html')) {
        reply.resume()
        return loginPage(res)
      }
      const headers = { ...reply.headers }
      delete headers.connection
      if (headers.location) headers.location = rewrite(headers.location)
      if (nativeLogin) {
        const clear = [KEY_COOKIE, DEVICE_COOKIE].map(name =>
          `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`)
        const previous = headers['set-cookie']
        headers['set-cookie'] = [...clear, ...(Array.isArray(previous) ? previous : previous ? [previous] : [])]
      }
      res.writeHead(reply.statusCode, headers)
      reply.on('error', () => res.destroy())
      reply.pipe(res)
    })
    up.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }); res.end() })
    res.on('close', () => up.destroy())
    req.pipe(up)
  })

  server.on('upgrade', (req, socket, head) => {
    if (closed || !allowed(req)) { socket.destroy(); return }
    track(socket)
    const id = deviceId(req)
    const info = { userAgent: req.headers['user-agent'], ip: req.socket?.remoteAddress }
    if (session && id && !session.touch(id, info)) {
      socket.destroy()
      return
    }
    if (session && id) {
      session.attach?.(id, socket)
      socket.on('close', () => session.detach?.(id, socket))
    }
    const up = http.request({
      hostname: '127.0.0.1', port: upstream.port, path: req.url, method: 'GET',
      headers: outbound(req, true), agent: false,
    })
    up.on('error', () => socket.destroy())
    up.on('response', reply => { reply.resume(); socket.destroy() })
    socket.on('close', () => up.destroy())
    up.on('upgrade', (reply, remote, extra) => {
      if (socket.destroyed) { remote.destroy(); return }
      track(remote)
      remote.on('error', () => socket.destroy())
      remote.on('close', () => socket.destroy())
      socket.on('close', () => remote.destroy())
      const lines = ['HTTP/1.1 101 Switching Protocols']
      for (const [key, value] of Object.entries(reply.headers)) {
        if (/^(upgrade|connection|sec-websocket-.*)$/i.test(key)) lines.push(`${key}: ${value}`)
      }
      socket.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (extra.length) socket.write(extra)
      if (head.length) remote.write(head)
      remote.pipe(socket)
      socket.pipe(remote)
    })
    up.end()
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.once('listening', () => {
      const bound = server.address().port
      lanOrigin = `http://${host}:${bound}`
      const close = () => {
        closed = true
        for (const socket of sockets) socket.destroy()
        sockets.clear()
        return new Promise(done => {
          server.close(() => done())
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
        })
      }
      resolve({ origin: lanOrigin, port: bound, host, close })
    })
    server.listen({ host, port, exclusive: true })
  })
}
