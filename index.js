import { join } from 'node:path'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { homedir } from 'node:os'
import { FORWARD_MARK, KEY_COOKIE, lanInterfaces, startListeners } from './forward.js'

export const inject = ['webServer', 'connection', 'connection.authentication', 'credentials']
export const name = 'web-connect'
export const path = '/_web_connect_control'

function writeAtomic(dir, file, value) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const temp = `${file}.${randomBytes(6).toString('hex')}`
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  renameSync(temp, file)
}

const validPort = value => Number.isInteger(value) && value >= 1024 && value <= 65535
const validMax = value => Number.isInteger(value) && value >= 1 && value <= 50
const validKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{6,128}$/.test(value)
const keyRecord = `${name}/fixed-key`
const generateKey = () => randomBytes(32).toString('base64url')

export function apply(ctx) {
  const base = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  return registerControl(ctx, join(base, 'DSH-WebConnect'))
}

export async function registerControl(ctx, dir) {
  const panelKey = randomBytes(32).toString('hex')
  const configFile = join(dir, 'config.json')

  let cfg = { port: 14040, autoStart: false, preferForward: false, maxKeyDevices: 1 }
  let legacyKey
  try {
    const stored = JSON.parse(readFileSync(configFile, 'utf8'))
    if (stored?.port === 0 || validPort(stored?.port)) cfg.port = stored.port
    if (typeof stored?.key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(stored.key)) legacyKey = stored.key
    if (validMax(stored?.maxKeyDevices)) cfg.maxKeyDevices = stored.maxKeyDevices
    // Widen an old address-specific bind only after an explicit start, as v2.3.3 requires.
    const legacyBind = typeof stored?.selection === 'string'
    cfg.autoStart = !legacyBind && stored?.autoStart === true
    cfg.preferForward = stored?.preferForward === true || cfg.autoStart || (legacyBind && stored?.autoStart === true)
  } catch {}

  const saveConfig = next => {
    const clean = { ...cfg, ...next }
    try {
      writeAtomic(dir, configFile, clean)
      cfg = clean
      return true
    } catch {
      return false
    }
  }

  // Migrate only after the credential store has durably accepted the old key.
  const record = await ctx.credentials.modifyRecord(keyRecord, async current =>
    current ? undefined : { kind: 'api-key', key: legacyKey ?? generateKey() })
  if (!validKey(record?.key)) throw Error('Invalid Web Connect credential')
  let fixedKey = record.key
  if (legacyKey && !saveConfig({})) throw Error('Cannot migrate Web Connect configuration')

  // Only devices that redeemed the shared key are counted. When a new device
  // signs in and the pool is full, the least recently active device is signed
  // out and its sockets are dropped, so the newest login always wins.
  const IDLE_MS = 60_000
  const keyDevices = new Map() // device id -> { name, ip, seenAt, sockets }
  const evicted = new Map()    // device id -> evicted at

  const sweep = () => {
    const now = Date.now()
    for (const [id, row] of keyDevices) {
      if (now - row.seenAt > IDLE_MS) {
        for (const socket of row.sockets) { try { socket.destroy() } catch {} }
        keyDevices.delete(id)
      }
    }
    for (const [id, at] of evicted) {
      if (now - at > IDLE_MS) evicted.delete(id)
    }
  }
  const sweepTimer = setInterval(sweep, 10_000)
  sweepTimer.unref?.()

  function deviceName(userAgent) {
    const ua = String(userAgent || '')
    if (/Android/i.test(ua)) return 'Android'
    if (/iPhone/i.test(ua)) return 'iPhone'
    if (/iPad/i.test(ua)) return 'iPad'
    if (/Windows/i.test(ua)) return 'Windows'
    if (/Macintosh/i.test(ua)) return 'macOS'
    if (/Linux/i.test(ua)) return 'Linux'
    return 'Unknown'
  }

  const session = {
    valid: () => true,
    issue(existing, info = {}) {
      if (existing && keyDevices.has(existing)) return existing
      const value = randomBytes(32).toString('base64url')
      const now = Date.now()
      if (keyDevices.size >= cfg.maxKeyDevices) {
        let oldest
        for (const [id, row] of keyDevices) {
          if (!oldest || row.seenAt < oldest.row.seenAt) oldest = { id, row }
        }
        if (oldest) {
          for (const socket of oldest.row.sockets) { try { socket.destroy() } catch {} }
          keyDevices.delete(oldest.id)
          evicted.set(oldest.id, now)
        }
      }
      keyDevices.set(value, {
        name: deviceName(info.userAgent), ip: info.ip || '', seenAt: now, sockets: new Set(),
      })
      return value
    },
    touch(id, info = {}) {
      if (!id) return false
      sweep()
      const now = Date.now()
      const row = keyDevices.get(id)
      // An unknown id is either a stale cookie or a device that a newer login
      // replaced; either way it must reopen the key link rather than steal a slot.
      if (!row) return false
      row.seenAt = now
      if (info.ip) row.ip = info.ip
      return true
    },
    attach(id, socket) {
      const row = keyDevices.get(id)
      if (!row) return false
      row.sockets.add(socket)
      return true
    },
    detach(id, socket) {
      keyDevices.get(id)?.sockets.delete(socket)
    },
    kick(id) {
      const row = keyDevices.get(id)
      if (!row) return false
      for (const socket of row.sockets) { try { socket.destroy() } catch {} }
      keyDevices.delete(id)
      evicted.set(id, Date.now())
      return true
    },
    kickAll() {
      for (const row of keyDevices.values()) {
        for (const socket of row.sockets) { try { socket.destroy() } catch {} }
      }
      keyDevices.clear()
    },
    count() { sweep(); return keyDevices.size },
    evictedId(id) { return evicted.has(id) },
    list() {
      sweep()
      return [...keyDevices.entries()].map(([id, row]) => ({ id, name: row.name, ip: row.ip }))
    },
    dispose() { clearInterval(sweepTimer) },
  }

  let active, busy = false, disposed = false, startup, startupError = '', peer

  const stop = async () => {
    const running = active
    active = undefined
    await running?.close()
  }

  const upstreamTarget = () => {
    const origin = new URL(ctx.webServer.getOrigin())
    if (origin.hostname !== '127.0.0.1') throw Error('loopback')
    return origin.origin
  }

  const start = async (port, persist = true) => {
    const server = await startListeners({ target: upstreamTarget(), port, token: fixedKey, session })
    if (disposed) {
      await server.close()
      return 'closed'
    }
    if (persist && !saveConfig({ port, autoStart: true, preferForward: true })) {
      await server.close()
      return 'storage'
    }
    // Keep the current listener until the replacement is bound and saved.
    const previous = active
    active = server
    await previous?.close()
    return ''
  }

  ctx.effect(() => {
    const off = ctx.webServer.register({
      kind: 'exact', path, auth: 'required',
      async handler(req, res, peer) {
        const origin = ctx.webServer.getOrigin()
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        const send = (error = '') => {
          const list = lanInterfaces()
          res.end(JSON.stringify({
            panelKey,
            autoStart: cfg.autoStart,
            preferForward: cfg.preferForward,
            startupError,
            port: active?.port ?? cfg.port,
            savedPort: cfg.port,
            nativePort: ctx.webServer.port,
            running: Boolean(active),
            bound: active?.bound || [],
            proxyUrl: active?.proxyUrl || ctx.webServer.getOrigin(),
            key: fixedKey,
            maxKeyDevices: cfg.maxKeyDevices,
            keyDeviceCount: session.count(),
            devices: session.list(),
            list,
            error,
          }))
        }
        const deny = reason => { res.writeHead(403); res.end(JSON.stringify({ reason })) }
        if (peer?.principal?.kind !== 'owner') return deny('owner')
        if (!['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return deny('local')
        if (req.headers[FORWARD_MARK]) return deny('forwarded')
        if (req.headers.host !== new URL(origin).host) return deny('host')
        if (req.headers['x-web-connect-panel'] !== '1') return deny('panel')
        if (req.method === 'GET') { await startup; return send() }
        if (req.method !== 'POST' || req.headers['x-web-connect-key'] !== panelKey
          || req.headers['content-type'] !== 'application/json') return deny('session')
        if (busy) return send('busy')
        busy = true
        try {
          const input = JSON.parse(await new Promise((resolve, reject) => {
            let bytes = 0
            const chunks = []
            req.on('data', chunk => {
              bytes += chunk.length
              if (bytes > 1024) reject(Error('body'))
              else chunks.push(chunk)
            })
            req.on('end', () => resolve(Buffer.concat(chunks).toString()))
            req.on('error', reject)
          }))
          if (input.action === 'config' && typeof input.autoStart === 'boolean') {
            if (!input.autoStart) {
              startupError = ''
              return send(saveConfig({ autoStart: false }) ? '' : 'storage')
            }
            const port = active?.port ?? (input.port === 0 || validPort(input.port) ? input.port : cfg.port)
            return send(saveConfig({ autoStart: true, preferForward: true, port }) ? '' : 'storage')
          }
          if (input.action === 'stop') {
            await stop()
            startupError = ''
            const preferForward = input.rememberMode === true && cfg.preferForward
            return send(saveConfig({ autoStart: false, preferForward }) ? '' : 'storage')
          }
          if (input.action === 'deviceLimit') {
            if (!validMax(input.value)) return send('input')
            return send(saveConfig({ maxKeyDevices: input.value }) ? '' : 'storage')
          }
          if (input.action === 'deviceKick') {
            if (!session.kick(input.id)) return send('input')
            return send()
          }
          if (input.action === 'deviceKickAll') {
            session.kickAll()
            return send()
          }
          if (input.action === 'key' || input.action === 'setKey') {
            const key = input.action === 'key' ? generateKey() : input.value
            if (!validKey(key)) return send('invalidKey')
            if (key === fixedKey) return send()
            try {
              await ctx.credentials.modifyRecord(keyRecord, async () => ({ kind: 'api-key', key }))
            } catch { return send('storage') }
            fixedKey = key
            session.kickAll()
            const current = active
            if (current) {
              await stop()
              return send(await start(current.port, false))
            }
            return send()
          }
          if (input.action === 'changePort') {
            if (!active || active.port !== input.currentPort) return send('stale')
            if (input.port !== 0 && !validPort(input.port)) return send('input')
            if (input.port === active.port) return send(saveConfig({ port: input.port }) ? '' : 'storage')
            return send(await start(input.port))
          }
          if (input.action !== 'start') return send('action')
          if (active) return send('busy')
          const port = input.port === 0 ? 0 : Number(input.port)
          if (!(port === 0 || validPort(port))) return send('input')
          startupError = ''
          return send(await start(port))
        } catch (error) {
          return send(error.code === 'EADDRINUSE' ? 'port'
            : /^E[A-Z0-9_]+$/.test(error.code || '') ? error.code : 'failed')
        } finally {
          busy = false
        }
      },
    })
    if (cfg.autoStart) {
      busy = true
      startup = (async () => {
        for (let i = 0; i < 20 && !disposed; i++) {
          try { upstreamTarget(); break } catch {
            await new Promise(resolve => setTimeout(resolve, 200))
          }
        }
        if (!disposed) startupError = await start(cfg.port)
      })().catch(error => {
        startupError = error.code === 'EADDRINUSE' ? 'port' : 'failed'
      }).finally(() => { busy = false })
    }
    return async () => {
      disposed = true
      off()
      await startup
      return stop()
    }
  })

  const releaseAuth = ctx.connection.authentication.register({
    authenticate(request) {
      const raw = request.headers instanceof Headers
        ? request.headers.get('cookie')
        : request.headers.cookie
      if (typeof raw !== 'string') return undefined
      let value
      for (const part of raw.split(';')) {
        const at = part.indexOf('=')
        if (at < 0 || part.slice(0, at).trim() !== KEY_COOKIE) continue
        if (value !== undefined) return undefined
        value = part.slice(at + 1).trim()
      }
      if (!value || Buffer.byteLength(value) !== fixedKey.length) return undefined
      if (!timingSafeEqual(Buffer.from(value), Buffer.from(fixedKey))) return undefined
      peer ??= ctx.connection.createPeer({ principal: { kind: 'owner' } })
      return peer
    },
  })

  return () => {
    disposed = true
    peer = undefined
    return releaseAuth?.()
  }
}
