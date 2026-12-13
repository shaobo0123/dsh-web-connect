import http from 'node:http'
import os from 'node:os'
import { isIPv4 } from 'node:net'
import { timingSafeEqual } from 'node:crypto'

/** Marks a request that arrived through this forwarder, so local-only routes never treat it as loopback. */
export const FORWARD_MARK = 'x-web-connect-forwarded'

/** Show every assigned IPv4, but only allow private addresses for LAN listeners. */
export function lanInterfaces(adapters = os.networkInterfaces()) {
  const rows = Object.entries(adapters).flatMap(([name, rows]) => (rows || [])
    .filter(a => a.family === 'IPv4' && !a.internal && isIPv4(a.address) && !a.address.startsWith('127.'))
    .map(a => ({ ip: a.address, name,
      private: /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address) })))
    .sort((a, b) => a.ip.localeCompare(b.ip, 'en', { numeric: true }))
  return rows.filter((row, i) => rows.findIndex(other => other.ip === row.ip) === i)
}

/** Default to the first eligible IP, regardless of adapter name. */
export function pickInterface(list) {
  return list.find(a => a.private) || null
}

export function selectHosts(list, selection = 'auto') {
  if (selection === 'local') return []
  if (selection === 'auto') return [pickInterface(list)?.ip].filter(Boolean)
  const hosts = list.filter(a => a.private && (selection === 'all' || a.ip === selection)).map(a => a.ip)
  if (!hosts.length) throw Error('network')
  return hosts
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

export async function startListeners({ target, lanHosts = [], port, token, session }) {
  // Port 0 asks the OS for a free port; the bound value is reported back so the
  // panel can show the address that actually exists.
  const local = await startForward({ target, host: '127.0.0.1', port, token, session })
  const servers = [local]
  const close = () => Promise.all(servers.map(server => server.close()))
  try {
    for (const host of new Set(lanHosts)) servers.push(await startForward({ target, host, port: local.port, token, session }))
    return {
      port: local.port, proxyUrl: local.origin, lanUrl: servers[1] ? `${servers[1].origin}/` : '',
      bound: servers.map(server => server.host), close,
    }
  } catch (error) {
    await close()
    throw error
  }
}

/**
 * Forward one LAN port to the already running DSH listener.
 * Only transport is added: the upstream authenticates, renders, and issues cookies.
 * Host and Origin are rewritten to the upstream authority so its own source
 * policy applies, and redirects back to that authority are mapped to the LAN URL.
 */
export function startForward({ target, host, port, token, session }) {
  const upstream = new URL(target)
  if (upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1') throw Error('target')
  const sockets = new Set()
  let closed = false
  let lanOrigin = ''
  const matches = value => {
    if (!token || typeof value !== 'string' || value.length !== token.length) return false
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
    if (!authority || (host !== '127.0.0.1' && authority !== `${host}:${server.address().port}`)) return false
    if (!origin) return ['GET','HEAD'].includes(req.method) && !req.headers.upgrade
    return origin === `http://${authority}` || (host === '127.0.0.1' && origin === `https://${authority}`)
  }

  function outbound(req, upgrade) {
    const headers = {}
    for (const [key, value] of Object.entries(req.headers)) {
      if (key !== 'host' && key !== 'origin' && PASS.test(key)) headers[key] = value
    }
    headers.host = upstream.host
    const cookies = req.headers.cookie?.split(';').map(c => c.trim())
      .filter(c => /^dsh-(auth|remote)-[\w-]{43}=/.test(c)
        || c.startsWith(`${KEY_COOKIE}=`) || c.startsWith(`${DEVICE_COOKIE}=`))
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

  const server = http.createServer((req, res) => {
    if (closed) { res.writeHead(503).end(); return }
    if (!allowed(req)) { res.writeHead(403).end(); return }
    const url = new URL(req.url, 'http://forward.invalid')
    if (url.searchParams.has('key')) {
      if (!matches(url.searchParams.get('key'))) { res.writeHead(403).end(); return }
      url.searchParams.delete('key')
      const cookies = [`${KEY_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`]
      if (session) {
        const info = { userAgent: req.headers['user-agent'], ip: req.socket?.remoteAddress }
        const device = session.issue(deviceId(req), info)
        if (!device || !session.touch(device, info)) {
          res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8' })
          return res.end('Too many devices')
        }
        cookies.push(`${DEVICE_COOKIE}=${device}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`)
      }
      res.writeHead(303, {
        location: url.pathname + url.search,
        'set-cookie': cookies,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      })
      res.end()
      return
    }
    if (session) {
      const id = deviceId(req)
      if (id && !session.touch(id, {
        userAgent: req.headers['user-agent'],
        ip: req.socket?.remoteAddress,
      })) {
        const replaced = session.evictedId?.(id)
        res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end(replaced ? 'Signed out by another device' : 'Unknown device')
      }
    }
    const up = http.request({
      hostname: '127.0.0.1', port: upstream.port, path: req.url, method: req.method,
      headers: outbound(req, false), agent: false,
    }, reply => {
      const headers = { ...reply.headers }
      delete headers.connection
      if (headers.location) headers.location = rewrite(headers.location)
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
