// Asks the account site behind this tutorial site who a customer is and whether
// the account has money to spend. The site comes from the request's host only;
// docs-new answers for 星芒站 accounts and docs-sub for 历史站 accounts, never
// the other way round, and a preview hostname answers for neither.
//
// Nothing the account site returns is stored or passed on: credentials go out
// on one request, and only the account id, its display name and a yes/no on
// the balance come back.
export const ACCOUNT_SITES = Object.freeze({
  'docs-new.solov.cc': Object.freeze({ id: 'newapi', origin: 'https://xm.solov.cc' }),
  'docs-sub.solov.cc': Object.freeze({ id: 'sub2api', origin: 'https://api.solov.cc' })
})

const TIMEOUT_MS = 10000
const MAX_RESPONSE_BYTES = 64 * 1024
const TOKEN_PATTERN = /^[\x21-\x7e]{8,4096}$/
const USER_ID_PATTERN = /^[1-9]\d{0,19}$/

export class AccountError extends Error {
  constructor(code, extra = {}) {
    super(code)
    this.code = code
    Object.assign(this, extra)
  }
}

export function resolveAccountSite(request) {
  let host
  try {
    host = new URL(request.url).hostname
  } catch {
    return null
  }
  return Object.hasOwn(ACCOUNT_SITES, host) ? ACCOUNT_SITES[host] : null
}

function unavailable() {
  return new AccountError('account-unavailable')
}

async function readBounded(response) {
  const declared = response.headers.get('content-length')
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_RESPONSE_BYTES)) throw unavailable()
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {})
      throw unavailable()
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

// One request to the account site: fixed URL, 10 s, no redirects (Workers do
// not implement redirect:'error'; a 3xx is refused here instead), no headers
// beyond the ones given, body capped. Resolves { status, data } where data is
// the parsed JSON or undefined.
export async function accountRequest(fetchImpl, url, { method = 'GET', headers = {}, body } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    let response
    try {
      response = await fetchImpl(url, {
        method,
        redirect: 'manual',
        signal: controller.signal,
        headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
    } catch {
      throw unavailable()
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {})
      throw unavailable()
    }
    let text
    try {
      text = await readBounded(response)
    } catch {
      throw unavailable()
    }
    let data
    if (/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
      try {
        data = JSON.parse(text)
      } catch {
        data = undefined
      }
    }
    return { status: response.status, data }
  } finally {
    clearTimeout(timer)
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finite(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())) return Number(value)
  return null
}

function displayName(value) {
  if (typeof value !== 'string') return null
  const name = value.trim()
  return name && name.length <= 128 && !/[\u0000-\u001f\u007f]/.test(name) ? name : null
}

function wireUserId(value) {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof text === 'string' && USER_ID_PATTERN.test(text) ? text : null
}

// The same reading as the client's homeWalletEmpty: a positive wallet, or an
// active, unexpired subscription with something left (no cap counts).
export function newApiSubscriptionUsable(data, now = Date.now()) {
  if (!isObject(data) || data.billing_preference === 'wallet_only' || !Array.isArray(data.subscriptions)) return false
  return data.subscriptions.slice(0, 200).some((entry) => {
    const subscription = isObject(entry) ? entry.subscription : null
    if (!isObject(subscription) || subscription.status !== 'active') return false
    const ends = finite(subscription.end_time)
    if (ends === null || ends * 1000 <= now) return false
    const total = finite(subscription.amount_total) ?? 0
    return total <= 0 || total - (finite(subscription.amount_used) ?? 0) > 0
  })
}

export function sub2apiSubscriptionUsable(data, now = Date.now()) {
  if (!Array.isArray(data)) return false
  return data.slice(0, 200).some((entry) => {
    if (!isObject(entry) || entry.status !== 'active') return false
    const ends = typeof entry.expires_at === 'string' ? Date.parse(entry.expires_at) : NaN
    if (!Number.isFinite(ends) || ends <= now) return false
    const group = isObject(entry.group) ? entry.group : {}
    let remaining = null
    for (const period of ['daily', 'weekly', 'monthly']) {
      const limit = group[`${period}_limit_usd`]
      const used = entry[`${period}_usage_usd`]
      // Matches the client: a missing or zero limit means no cap for the window.
      if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) continue
      if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) continue
      const left = Math.max(0, limit - used)
      remaining = remaining === null ? left : Math.min(remaining, left)
    }
    return remaining === null || remaining > 0
  })
}

function failureFor(status) {
  if (status === 429) return new AccountError('rate-limited')
  if (status >= 500 || status === 0) return unavailable()
  return new AccountError('login-required')
}

// credentials: { token, userId } from the 星芒 client's own login (userId only
// for 星芒站). Resolves { userId, hasBalance } or throws AccountError.
export async function checkAccount(site, credentials, { fetchImpl = fetch, now = Date.now() } = {}) {
  const token = credentials?.token
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) throw new AccountError('login-required')
  if (site.id === 'newapi') {
    const userId = credentials.userId
    if (typeof userId !== 'string' || !USER_ID_PATTERN.test(userId)) throw new AccountError('login-required')
    const headers = { Authorization: `Bearer ${token}`, 'New-Api-User': userId }
    const self = await accountRequest(fetchImpl, `${site.origin}/api/user/self`, { headers })
    if (self.status !== 200) throw failureFor(self.status)
    if (!isObject(self.data)) throw unavailable()
    if (self.data.success !== true || !isObject(self.data.data)) throw new AccountError('login-required')
    if (wireUserId(self.data.data.id) !== userId) throw new AccountError('login-required')
    const quota = finite(self.data.data.quota)
    if (quota !== null && quota > 0) return { userId, hasBalance: true }
    // A site without subscriptions, or one that does not answer, counts as no subscription.
    let subscription
    try {
      subscription = await accountRequest(fetchImpl, `${site.origin}/api/subscription/self`, { headers })
    } catch {
      return { userId, hasBalance: false }
    }
    const usable =
      subscription.status === 200 && isObject(subscription.data) && subscription.data.success === true
        ? newApiSubscriptionUsable(subscription.data.data, now)
        : false
    return { userId, hasBalance: usable }
  }
  const headers = { Authorization: `Bearer ${token}` }
  const me = await accountRequest(fetchImpl, `${site.origin}/api/v1/auth/me`, { headers })
  if (me.status !== 200) throw failureFor(me.status)
  if (!isObject(me.data) || me.data.code !== 0 || !isObject(me.data.data)) throw unavailable()
  const user = me.data.data
  const userId = wireUserId(user.id)
  if (!userId || user.status !== 'active') throw new AccountError('login-required')
  const balance = finite(user.balance)
  if (balance !== null && balance > 0) return { userId, hasBalance: true }
  let subscriptions
  try {
    subscriptions = await accountRequest(fetchImpl, `${site.origin}/api/v1/subscriptions/active`, { headers })
  } catch {
    return { userId, hasBalance: false }
  }
  const usable =
    subscriptions.status === 200 && isObject(subscriptions.data) && subscriptions.data.code === 0
      ? sub2apiSubscriptionUsable(subscriptions.data.data, now)
      : false
  return { userId, hasBalance: usable }
}

function newApiLoginData(data) {
  if (!isObject(data) || typeof data.access_token !== 'string' || !TOKEN_PATTERN.test(data.access_token) || !isObject(data.user))
    throw unavailable()
  const userId = wireUserId(data.user.id)
  const username = displayName(data.user.username)
  if (!userId || !username) throw unavailable()
  return { userId, username, accessToken: data.access_token }
}

// rc.24 answers { require_2fa, flow_token }; later builds answer
// { require_verification, flow_token, methods }. Only the authenticator-code
// method can be finished on this page.
function newApiChallenge(data) {
  if (!isObject(data) || (data.require_2fa !== true && data.require_verification !== true)) return null
  if (
    data.require_2fa !== true &&
    Array.isArray(data.methods) &&
    !data.methods.some((entry) => isObject(entry) && entry.method === '2fa' && entry.available !== false)
  )
    throw unavailable()
  const flowToken = typeof data.flow_token === 'string' ? data.flow_token : ''
  if (!flowToken || flowToken.length > 512 || /[^\x21-\x7e]/.test(flowToken)) throw unavailable()
  return flowToken
}

function loginFailure(status) {
  // 429 is the login limit per address; 409 is the per-account session limit.
  if (status === 429 || status === 409) return new AccountError('rate-limited')
  if (status >= 500 || status === 0) return unavailable()
  return new AccountError('bad-credentials')
}

// Signs in on the account site to learn who the customer is, then signs that
// session straight out again (星芒站 keeps at most 50 live sessions per
// account). Never calls /api/user/token, which would replace the access token
// the 星芒 client is using. Resolves { userId, username } or throws AccountError
// with code bad-credentials | two-factor-required | rate-limited |
// account-unavailable.
export async function loginAccount(site, { username, password, code }, { fetchImpl = fetch, waitUntil = () => {} } = {}) {
  if (site.id === 'newapi') {
    const login = await accountRequest(fetchImpl, `${site.origin}/api/user/login`, { method: 'POST', body: { username, password } })
    if (login.status !== 200) throw loginFailure(login.status)
    if (!isObject(login.data)) throw unavailable()
    if (login.data.success !== true) throw new AccountError('bad-credentials')
    let result
    const flowToken = newApiChallenge(login.data.data)
    if (flowToken === null) result = newApiLoginData(login.data.data)
    else {
      if (!code) throw new AccountError('two-factor-required')
      const second = await accountRequest(fetchImpl, `${site.origin}/api/user/login/2fa`, {
        method: 'POST',
        body: { code, flow_token: flowToken }
      })
      if (second.status === 429) throw new AccountError('rate-limited')
      if (second.status !== 200) throw loginFailure(second.status)
      if (!isObject(second.data)) throw unavailable()
      if (second.data.success !== true) {
        const message = typeof second.data.message === 'string' ? second.data.message : ''
        if (/锁定|频繁|locked|too many/i.test(message)) throw new AccountError('rate-limited')
        if (/过期|重新登录|expired/i.test(message)) throw unavailable()
        // A wrong code leaves the flow usable; ask for the code again.
        throw new AccountError('two-factor-required', { retry: true })
      }
      result = newApiLoginData(second.data.data)
    }
    waitUntil(
      accountRequest(fetchImpl, `${site.origin}/api/user/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${result.accessToken}`, 'New-Api-User': result.userId }
      }).catch(() => {})
    )
    return { userId: result.userId, username: result.username }
  }
  // 历史站 signs in with an e-mail address; anything else cannot be an account.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username)) throw new AccountError('bad-credentials')
  const login = await accountRequest(fetchImpl, `${site.origin}/api/v1/auth/login`, { method: 'POST', body: { email: username, password } })
  if (login.status !== 200) throw loginFailure(login.status)
  if (!isObject(login.data) || login.data.code !== 0 || !isObject(login.data.data)) throw unavailable()
  // The 星芒 client cannot finish a 历史站 two-step sign-in either.
  if (login.data.data.requires_2fa === true) throw new AccountError('two-factor-unsupported')
  const user = login.data.data.user
  if (!isObject(user)) throw unavailable()
  const userId = wireUserId(user.id)
  const name = displayName(user.username) || displayName(user.email)
  if (!userId || !name) throw unavailable()
  if (user.status !== 'active') throw new AccountError('bad-credentials')
  return { userId, username: name }
}
