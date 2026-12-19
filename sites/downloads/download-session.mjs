// The tutorial page's own sign-in: a signed cookie that says which site, which
// account and until when. It never holds anything the account site issued, so
// nothing here can act on the customer's account.
export const SESSION_COOKIE = '__Secure-xm-download'
export const SESSION_SECONDS = 2 * 60 * 60
const SECRET_MIN_LENGTH = 32
const MAX_COOKIE_LENGTH = 1024

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

function base64url(bytes) {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64url(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null
  try {
    const text = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4))
    return Uint8Array.from(text, (char) => char.charCodeAt(0))
  } catch {
    return null
  }
}

export function sessionSecret(env) {
  const value = env?.DOWNLOAD_SESSION_SECRET
  return typeof value === 'string' && value.length >= SECRET_MIN_LENGTH && value.length <= 512 ? value : null
}

function hmacKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

function cookieAttributes(maxAge) {
  return `; Max-Age=${maxAge}; Path=/api/; HttpOnly; Secure; SameSite=Lax`
}

export async function issueSessionCookie(secret, { site, userId, username }, now = Date.now()) {
  const expires = Math.floor(now / 1000) + SESSION_SECONDS
  const payload = base64url(encoder.encode(JSON.stringify({ v: 1, s: site, u: userId, n: username, e: expires })))
  const signature = base64url(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(payload))))
  return { cookie: `${SESSION_COOKIE}=${payload}.${signature}${cookieAttributes(SESSION_SECONDS)}`, expiresAt: expires * 1000 }
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=${cookieAttributes(0)}`
}

function cookieValue(request) {
  const header = request.headers.get('Cookie')
  if (!header || header.length > 8192) return null
  let found = null
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at < 0 || part.slice(0, at).trim() !== SESSION_COOKIE) continue
    // Two cookies with the same name make the request ambiguous; refuse it.
    if (found !== null) return null
    found = part.slice(at + 1).trim()
  }
  return found
}

// Returns { site, userId, username, expiresAt } or null. A cookie from the other
// site, an expired one or one signed with another secret is the same as none.
export async function readSession(request, secret, site, now = Date.now()) {
  const value = cookieValue(request)
  if (!value || value.length > MAX_COOKIE_LENGTH) return null
  const [payload, signature, extra] = value.split('.')
  if (extra !== undefined || !payload || !signature) return null
  const signatureBytes = fromBase64url(signature)
  const payloadBytes = fromBase64url(payload)
  if (!signatureBytes || !payloadBytes) return null
  if (!(await crypto.subtle.verify('HMAC', await hmacKey(secret), signatureBytes, encoder.encode(payload)))) return null
  let data
  try {
    data = JSON.parse(decoder.decode(payloadBytes))
  } catch {
    return null
  }
  const seconds = Math.floor(now / 1000)
  if (
    !data ||
    data.v !== 1 ||
    data.s !== site ||
    typeof data.u !== 'string' ||
    !/^[1-9]\d{0,19}$/.test(data.u) ||
    typeof data.n !== 'string' ||
    !data.n ||
    data.n.length > 256 ||
    !Number.isSafeInteger(data.e) ||
    data.e <= seconds ||
    data.e > seconds + SESSION_SECONDS + 60
  )
    return null
  return { site: data.s, userId: data.u, username: data.n, expiresAt: data.e * 1000 }
}
