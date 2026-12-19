// Signed, short-lived GET addresses for objects in the download bucket. Runs in
// Pages Functions (and Node for tests) with Web Crypto only: the SecretKey never
// leaves the function and nothing here reaches the network.
import { COS_ROOT } from './catalog.mjs'

const KEY_PATTERN = /^[A-Za-z0-9._/-]{1,512}$/
const SECRET_PATTERN = /^[\x21-\x7e]{8,256}$/

// Only these prefixes may ever be signed for the 星芒 client: its own installers
// (xingmang/releases/, xingmang/api/) go through the tutorial page or the
// update feed, never through this ticket.
export const CLIENT_KEY_PREFIXES = Object.freeze(['chatgpt/', 'xingmang/offline/'])
export const CLIENT_TICKET_SECONDS = 6 * 60 * 60
export const PAGE_LINK_SECONDS = 30 * 60

// Same rule on both sides of the ticket service: a plain relative object key.
export function isBucketKey(key, prefixes) {
  return (
    typeof key === 'string' &&
    KEY_PATTERN.test(key) &&
    !key.startsWith('/') &&
    !key.includes('//') &&
    !key.split('/').some((segment) => segment === '.' || segment === '..') &&
    !key.includes('..') &&
    !key.endsWith('/') &&
    prefixes.some((prefix) => key.startsWith(prefix))
  )
}

export function signerCredentials(env) {
  const secretId = env?.COS_SIGNER_SECRET_ID
  const secretKey = env?.COS_SIGNER_SECRET_KEY
  if (typeof secretId !== 'string' || typeof secretKey !== 'string' || !SECRET_PATTERN.test(secretId) || !SECRET_PATTERN.test(secretKey))
    return null
  return { secretId, secretKey }
}

const encoder = new TextEncoder()

function hex(buffer) {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function hmacSha1(key, message) {
  const imported = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', imported, encoder.encode(message)))
}

async function sha1(message) {
  return hex(await crypto.subtle.digest('SHA-1', encoder.encode(message)))
}

// Tencent COS request signature v5 (q-sign-algorithm=sha1) for a bare GET:
// only the host header is signed and no query parameter is, so a Range request
// or a resumed download keeps using the same address until it expires.
export async function signBucketGetUrl({ secretId, secretKey }, key, { now = Date.now(), seconds }) {
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 12 * 60 * 60) throw Error('签名有效期无效')
  const start = Math.floor(now / 1000)
  const keyTime = `${start};${start + seconds}`
  const host = new URL(COS_ROOT).host
  const signKey = await hmacSha1(secretKey, keyTime)
  const httpString = `get\n/${key}\n\nhost=${encodeURIComponent(host)}\n`
  const stringToSign = `sha1\n${keyTime}\n${await sha1(httpString)}\n`
  const signature = await hmacSha1(signKey, stringToSign)
  const query =
    'q-sign-algorithm=sha1' +
    `&q-ak=${encodeURIComponent(secretId)}` +
    `&q-sign-time=${keyTime}` +
    `&q-key-time=${keyTime}` +
    '&q-header-list=host' +
    '&q-url-param-list=' +
    `&q-signature=${signature}`
  return { url: `${COS_ROOT}/${key}?${query}`, expiresAt: new Date((start + seconds) * 1000).toISOString() }
}
