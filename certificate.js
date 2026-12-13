import { generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto'
import { isIPv4 } from 'node:net'

// Fixed X.509 v3 profile: one IPv4 SAN, P-256, ECDSA/SHA-256, server only.
function der(tag, ...parts) {
  const data = Buffer.concat(parts)
  const n = data.length
  if (n > 65535) throw Error('DER length')
  const size = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]
  return Buffer.concat([Buffer.from([tag, ...size]), data])
}
const seq = (...parts) => der(0x30, ...parts)
const oid = hex => der(6, Buffer.from(hex, 'hex'))
const bits = data => der(3, Buffer.of(0), data)
function time(ms) {
  const date = new Date(ms)
  const utc = date.getUTCFullYear() < 2050
  const digits = date.toISOString().replace(/[-:T]/g, '').slice(utc ? 2 : 0, 14)
  return der(utc ? 0x17 : 0x18, Buffer.from(digits + 'Z'))
}
const extension = (id, value, critical = false) => seq(oid(id), critical ? der(1, Buffer.of(255)) : Buffer.alloc(0), der(4, value))

export function certificate(ip) {
  if (!isIPv4(ip)) throw Error('invalid IPv4')
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const algorithm = seq(oid('2a8648ce3d040302'))
  const name = seq(der(0x31, seq(oid('550403'), der(12, Buffer.from(ip)))))
  const now = Date.now()
  const tbs = seq(
    der(0xa0, der(2, Buffer.of(2))), der(2, Buffer.of(1), randomBytes(16)),
    algorithm, name, seq(time(now - 300000), time(now + 7 * 86400000)), name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(
      extension('551d13', seq(), true), // CA:FALSE
      extension('551d0f', der(3, Buffer.of(7, 128)), true), // digitalSignature
      extension('551d25', seq(oid('2b06010505070301'))), // serverAuth
      extension('551d11', seq(der(0x87, Buffer.from(ip.split('.').map(Number)))))
    ))
  )
  const x509 = new X509Certificate(seq(tbs, algorithm, bits(sign('sha256', tbs, privateKey))))
  if (x509.ca || !x509.checkIP(ip) || !x509.verify(publicKey)) throw Error('invalid certificate')
  return { cert: x509.toString(), key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }
}
