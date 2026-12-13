// The /api/* Functions with every network call mocked: no request reaches an
// account site or the bucket.
import test from 'node:test'
import assert from 'node:assert/strict'
import { COS_ROOT, INDEX_ROUTES } from './catalog.mjs'
import { CLIENT_KEY_PREFIXES, isBucketKey, signBucketGetUrl, signerCredentials } from './bucket-sign.mjs'
import { SESSION_COOKIE, clearSessionCookie, issueSessionCookie, readSession } from './download-session.mjs'
import { AccountError, checkAccount, loginAccount, newApiSubscriptionUsable, sub2apiSubscriptionUsable } from './account-check.mjs'
import {
  createBucketTicketHandler,
  createDownloadLinkHandler,
  createDownloadLoginHandler,
  createDownloadLogoutHandler,
  createDownloadSessionHandler
} from './gate-handlers.mjs'

const NOW = Date.UTC(2026, 11, 13, 8, 0, 0)
const NEW = 'https://docs-new.solov.cc'
const SUB = 'https://docs-sub.solov.cc'
const XM = 'https://xm.solov.cc'
const API = 'https://api.solov.cc'
const ENV = Object.freeze({
  COS_SIGNER_SECRET_ID: 'AKIDexampleSecretId0123456789',
  COS_SIGNER_SECRET_KEY: 'exampleSecretKey0123456789abcdef',
  DOWNLOAD_SESSION_SECRET: 'x'.repeat(44)
})
const SITE_NEW = { id: 'newapi', origin: XM }
const SITE_SUB = { id: 'sub2api', origin: API }
const CODEX_KEY = 'chatgpt/windows-x64/26.930.2377.0/ChatGPT-x64.msix'
const CLAUDE_KEY = 'xingmang/offline/claude/windows-x64/sha256-abc/Claude.msix'

function reply(body, status = 200, headers = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  })
}

// routes: { 'GET https://…': (init) => Response }. Anything else fails the test.
function upstream(routes) {
  const calls = []
  async function fetchImpl(url, init = {}) {
    const method = init.method || 'GET'
    calls.push({ url: String(url), method, init })
    const route = routes[method + ' ' + url]
    if (!route) throw Error('Unmocked request: ' + method + ' ' + url)
    return route(init)
  }
  return { fetchImpl, calls }
}

function newApiSelf(quota, id = 7) {
  return reply({ success: true, message: '', data: { id, username: 'alice', quota, used_quota: 0 } })
}

function subscriptionSelf(subscriptions, preference = 'subscription_first') {
  return reply({ success: true, data: { billing_preference: preference, subscriptions, all_subscriptions: subscriptions } })
}

function plan(overrides = {}) {
  return {
    subscription: { id: 1, plan_id: 2, status: 'active', amount_total: 100, amount_used: 10, end_time: NOW / 1000 + 86400, ...overrides }
  }
}

// ---- bucket signing ----

test('signatures match the official COS SDK for a bare GET signed on host only', async () => {
  // Reference values from cos-nodejs-sdk-v5 3.0.0 getAuthorization({ Method: 'get', Key,
  // Headers: { host }, Query: {}, KeyTime: '1765000000;1765021600' }) with these test keys.
  const credentials = { secretId: ENV.COS_SIGNER_SECRET_ID, secretKey: ENV.COS_SIGNER_SECRET_KEY }
  const expected = {
    [CODEX_KEY]: '18475fc88fd535f2e31e83ab942e9b9d6abbcec3',
    [CLAUDE_KEY]: 'd618325fc712606be1a7b5b47717a087599a8b37'
  }
  for (const [key, signature] of Object.entries(expected)) {
    const signed = await signBucketGetUrl(credentials, key, { now: 1765000000 * 1000, seconds: 21600 })
    assert.equal(
      signed.url,
      `${COS_ROOT}/${key}?q-sign-algorithm=sha1&q-ak=${ENV.COS_SIGNER_SECRET_ID}&q-sign-time=1765000000;1765021600` +
        `&q-key-time=1765000000;1765021600&q-header-list=host&q-url-param-list=&q-signature=${signature}`
    )
    assert.equal(signed.expiresAt, new Date(1765021600 * 1000).toISOString())
  }
  await assert.rejects(signBucketGetUrl(credentials, CODEX_KEY, { now: NOW, seconds: 0 }))
  await assert.rejects(signBucketGetUrl(credentials, CODEX_KEY, { now: NOW, seconds: 13 * 3600 }))
})

test('only plain keys under the allowed prefixes can be signed', () => {
  for (const key of [CODEX_KEY, CLAUDE_KEY, 'xingmang/offline/antigravity-desktop/windows-x64/sha256-a/Antigravity-x64.exe'])
    assert.equal(isBucketKey(key, CLIENT_KEY_PREFIXES), true, key)
  for (const key of [
    'xingmang/releases/0.2.26/XingMang-AI-Manager-0.2.26-Setup.exe',
    'xingmang/api/latest.json',
    '/chatgpt/a.msix',
    'chatgpt//a.msix',
    'chatgpt/../xingmang/releases/a.exe',
    'chatgpt/./a.msix',
    'chatgpt/a..msix',
    'chatgpt/',
    'chatgpt/a b.msix',
    'chatgpt/a%2Fb.msix',
    'chatgpt/a?b=c',
    'chatgpt/' + 'a'.repeat(512),
    'CHATGPT/a.msix',
    42,
    null
  ])
    assert.equal(isBucketKey(key, CLIENT_KEY_PREFIXES), false, String(key))
})

test('signing needs both secrets to be present and plausible', () => {
  assert.deepEqual(signerCredentials(ENV), { secretId: ENV.COS_SIGNER_SECRET_ID, secretKey: ENV.COS_SIGNER_SECRET_KEY })
  for (const env of [
    undefined,
    {},
    { ...ENV, COS_SIGNER_SECRET_ID: '' },
    { ...ENV, COS_SIGNER_SECRET_KEY: 'short' },
    { ...ENV, COS_SIGNER_SECRET_KEY: 'has space inside it' }
  ])
    assert.equal(signerCredentials(env), null)
})

// ---- tutorial sign-in cookie ----

function withCookie(url, cookie, init = {}) {
  const value = cookie.split(';')[0]
  return new Request(url, { ...init, headers: { ...(init.headers || {}), Cookie: value } })
}

test('the sign-in cookie is HttpOnly, Secure, scoped to /api/ and lasts two hours', async () => {
  const { cookie, expiresAt } = await issueSessionCookie(
    ENV.DOWNLOAD_SESSION_SECRET,
    { site: 'newapi', userId: '7', username: '小明' },
    NOW
  )
  assert.match(
    cookie,
    new RegExp('^' + SESSION_COOKIE + '=[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+; Max-Age=7200; Path=/api/; HttpOnly; Secure; SameSite=Lax$')
  )
  assert.equal(expiresAt, NOW + 7200000)
  const session = await readSession(withCookie(NEW + '/api/download-session', cookie), ENV.DOWNLOAD_SESSION_SECRET, 'newapi', NOW + 1000)
  assert.deepEqual(session, { site: 'newapi', userId: '7', username: '小明', expiresAt: NOW + 7200000 })
  assert.match(clearSessionCookie(), /Max-Age=0; Path=\/api\/; HttpOnly; Secure; SameSite=Lax$/)
})

test('an expired, tampered, foreign-site, re-keyed or duplicated cookie is no session', async () => {
  const secret = ENV.DOWNLOAD_SESSION_SECRET
  const { cookie } = await issueSessionCookie(secret, { site: 'newapi', userId: '7', username: 'alice' }, NOW)
  const url = NEW + '/api/download-session'
  assert.equal(await readSession(withCookie(url, cookie), secret, 'newapi', NOW + 7200000), null)
  assert.equal(await readSession(withCookie(url, cookie), secret, 'sub2api', NOW), null)
  assert.equal(await readSession(withCookie(url, cookie), 'y'.repeat(44), 'newapi', NOW), null)
  const [name, value] = cookie.split(';')[0].split('=')
  const [payload, signature] = value.split('.')
  const forged = Buffer.from(JSON.stringify({ v: 1, s: 'newapi', u: '8', n: 'mallory', e: NOW / 1000 + 3600 })).toString('base64url')
  for (const bad of [`${forged}.${signature}`, `${payload}.${signature}x`, `${payload}`, `${payload}.${signature}.x`, '', '!!.!!'])
    assert.equal(await readSession(new Request(url, { headers: { Cookie: `${name}=${bad}` } }), secret, 'newapi', NOW), null, bad)
  assert.equal(
    await readSession(new Request(url, { headers: { Cookie: `${name}=${value}; ${name}=${value}` } }), secret, 'newapi', NOW),
    null
  )
  assert.equal(await readSession(new Request(url), secret, 'newapi', NOW), null)
  // A cookie claiming to last longer than a sign-in can is refused as well.
  const { cookie: future } = await issueSessionCookie(secret, { site: 'newapi', userId: '7', username: 'alice' }, NOW + 3600000)
  assert.equal(await readSession(withCookie(url, future), secret, 'newapi', NOW), null)
})

// ---- account checks ----

test('a 星芒站 wallet with money is enough, asked once with exactly the two account headers', async () => {
  const { fetchImpl, calls } = upstream({ [`GET ${XM}/api/user/self`]: () => newApiSelf(500000) })
  assert.deepEqual(await checkAccount(SITE_NEW, { token: 'access-token-1', userId: '7' }, { fetchImpl, now: NOW }), {
    userId: '7',
    hasBalance: true
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.redirect, 'manual')
  assert.deepEqual(calls[0].init.headers, { Accept: 'application/json', Authorization: 'Bearer access-token-1', 'New-Api-User': '7' })
})

test('a 星芒站 wallet at $0 falls back to a usable subscription, read the way the client reads it', async () => {
  const cases = [
    [[plan()], 'subscription_first', true],
    [[plan({ amount_total: 0 })], 'subscription_first', true],
    [[plan({ amount_used: 100 })], 'subscription_first', false],
    [[plan({ end_time: NOW / 1000 - 1 })], 'subscription_first', false],
    [[plan({ status: 'expired' })], 'subscription_first', false],
    [[plan()], 'wallet_only', false],
    [[plan()], 'subscription_only', true],
    [[], 'subscription_first', false]
  ]
  for (const [subscriptions, preference, expected] of cases) {
    const { fetchImpl } = upstream({
      [`GET ${XM}/api/user/self`]: () => newApiSelf(0),
      [`GET ${XM}/api/subscription/self`]: () => subscriptionSelf(subscriptions, preference)
    })
    const result = await checkAccount(SITE_NEW, { token: 'access-token-1', userId: '7' }, { fetchImpl, now: NOW })
    assert.equal(result.hasBalance, expected, JSON.stringify([subscriptions, preference]))
  }
  for (const answer of [() => reply({ success: false }, 404), () => reply(undefined, 502)]) {
    const { fetchImpl } = upstream({ [`GET ${XM}/api/user/self`]: () => newApiSelf(0), [`GET ${XM}/api/subscription/self`]: answer })
    assert.equal((await checkAccount(SITE_NEW, { token: 'access-token-1', userId: '7' }, { fetchImpl, now: NOW })).hasBalance, false)
  }
  assert.equal(newApiSubscriptionUsable(null, NOW), false)
})

test('星芒站 answers map to fixed failures without trusting another account', async () => {
  const cases = [
    [() => reply({ success: false, message: 'Unauthorized' }, 401), 'login-required'],
    [() => reply({ success: false }, 200), 'login-required'],
    [() => newApiSelf(500000, 8), 'login-required'],
    [() => reply(undefined, 429), 'rate-limited'],
    [() => reply(undefined, 502), 'account-unavailable'],
    [() => new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }), 'account-unavailable'],
    [() => new Response(null, { status: 302, headers: { Location: 'https://example.invalid/' } }), 'account-unavailable'],
    [() => reply({ success: true, data: { id: 7, quota: 1, padding: 'x'.repeat(70 * 1024) } }), 'account-unavailable'],
    [
      () => {
        throw TypeError('network down')
      },
      'account-unavailable'
    ]
  ]
  for (const [answer, code] of cases) {
    const { fetchImpl } = upstream({ [`GET ${XM}/api/user/self`]: answer })
    await assert.rejects(checkAccount(SITE_NEW, { token: 'access-token-1', userId: '7' }, { fetchImpl, now: NOW }), (error) => {
      assert.ok(error instanceof AccountError)
      assert.equal(error.code, code)
      return true
    })
  }
  const { fetchImpl, calls } = upstream({})
  for (const credentials of [{ token: 'access-token-1' }, { token: 'short', userId: '7' }, { token: 'access-token-1', userId: '07' }, {}])
    await assert.rejects(checkAccount(SITE_NEW, credentials, { fetchImpl, now: NOW }), { code: 'login-required' })
  assert.equal(calls.length, 0)
})

test('a 历史站 account counts its balance, then an active subscription with room left in every capped window', async () => {
  const me = (balance, status = 'active') =>
    reply({ code: 0, message: 'success', data: { id: 9, email: 'a@b.cc', username: '', balance, status } })
  const rich = upstream({ [`GET ${API}/api/v1/auth/me`]: () => me(3.5) })
  assert.deepEqual(await checkAccount(SITE_SUB, { token: 'jwt-token-123' }, { fetchImpl: rich.fetchImpl, now: NOW }), {
    userId: '9',
    hasBalance: true
  })
  assert.deepEqual(rich.calls[0].init.headers, { Accept: 'application/json', Authorization: 'Bearer jwt-token-123' })
  const future = new Date(NOW + 86400000).toISOString()
  const sub = (overrides = {}, group = {}) => ({
    status: 'active',
    expires_at: future,
    group: { daily_limit_usd: 10, weekly_limit_usd: null, monthly_limit_usd: 0, ...group },
    daily_usage_usd: 2,
    ...overrides
  })
  const cases = [
    [[sub()], true],
    [[sub({ daily_usage_usd: 10 })], false],
    [[sub({}, { daily_limit_usd: null })], true],
    [[sub({ status: 'expired' })], false],
    [[sub({ expires_at: new Date(NOW - 1).toISOString() })], false],
    [[sub({ expires_at: undefined })], false],
    [[], false]
  ]
  for (const [subscriptions, expected] of cases) {
    const { fetchImpl } = upstream({
      [`GET ${API}/api/v1/auth/me`]: () => me(0),
      [`GET ${API}/api/v1/subscriptions/active`]: () => reply({ code: 0, data: subscriptions })
    })
    assert.equal(
      (await checkAccount(SITE_SUB, { token: 'jwt-token-123' }, { fetchImpl, now: NOW })).hasBalance,
      expected,
      JSON.stringify(subscriptions)
    )
  }
  assert.equal(sub2apiSubscriptionUsable({ items: [] }, NOW), false)
  for (const [answer, code] of [
    [() => reply({ code: 'UNAUTHORIZED' }, 401), 'login-required'],
    [() => me(5, 'disabled'), 'login-required'],
    [() => reply({ code: 1, message: 'x' }), 'account-unavailable'],
    [() => reply(undefined, 503), 'account-unavailable']
  ]) {
    const { fetchImpl } = upstream({ [`GET ${API}/api/v1/auth/me`]: answer })
    await assert.rejects(checkAccount(SITE_SUB, { token: 'jwt-token-123' }, { fetchImpl, now: NOW }), { code })
  }
})

// ---- account sign-in for the tutorial page ----

function newApiLogin(data) {
  return () => reply({ success: true, message: '', data })
}
const LOGGED_IN = { access_token: 'fresh-access-token', access_expires_at: NOW / 1000 + 900, user: { id: 7, username: 'alice' } }

test('a 星芒站 sign-in learns who the customer is, then ends that session and never touches the client token', async () => {
  const waits = []
  const { fetchImpl, calls } = upstream({
    [`POST ${XM}/api/user/login`]: newApiLogin(LOGGED_IN),
    [`POST ${XM}/api/user/auth/logout`]: () => reply({ success: true })
  })
  const result = await loginAccount(
    SITE_NEW,
    { username: 'alice@example.com', password: 'pw' },
    { fetchImpl, waitUntil: (p) => waits.push(p) }
  )
  assert.deepEqual(result, { userId: '7', username: 'alice' })
  assert.equal(waits.length, 1)
  await Promise.all(waits)
  assert.deepEqual(
    calls.map((call) => call.method + ' ' + call.url),
    [`POST ${XM}/api/user/login`, `POST ${XM}/api/user/auth/logout`]
  )
  assert.deepEqual(JSON.parse(calls[0].init.body), { username: 'alice@example.com', password: 'pw' })
  assert.equal(calls[0].init.headers.Authorization, undefined)
  assert.deepEqual(calls[1].init.headers, { Accept: 'application/json', Authorization: 'Bearer fresh-access-token', 'New-Api-User': '7' })
  assert.equal(
    calls.some((call) => call.url.includes('/api/user/token')),
    false
  )
})

test('a 星芒站 two-step account needs the code, a wrong code asks again, and a right one signs in', async () => {
  const challenge = newApiLogin({ require_2fa: true, flow_token: 'flow-123', expires_at: NOW / 1000 + 300 })
  const noCode = upstream({ [`POST ${XM}/api/user/login`]: challenge })
  await assert.rejects(loginAccount(SITE_NEW, { username: 'a', password: 'pw' }, { fetchImpl: noCode.fetchImpl }), (error) => {
    assert.equal(error.code, 'two-factor-required')
    assert.equal(error.retry, undefined)
    return true
  })
  assert.equal(noCode.calls.length, 1)
  const wrong = upstream({
    [`POST ${XM}/api/user/login`]: challenge,
    [`POST ${XM}/api/user/login/2fa`]: () => reply({ success: false, message: '验证码错误' })
  })
  await assert.rejects(loginAccount(SITE_NEW, { username: 'a', password: 'pw', code: '000000' }, { fetchImpl: wrong.fetchImpl }), {
    code: 'two-factor-required',
    retry: true
  })
  assert.deepEqual(JSON.parse(wrong.calls[1].init.body), { code: '000000', flow_token: 'flow-123' })
  for (const [message, code] of [
    ['尝试次数过多，账号已锁定', 'rate-limited'],
    ['会话已过期，请重新登录', 'account-unavailable']
  ]) {
    const { fetchImpl } = upstream({
      [`POST ${XM}/api/user/login`]: challenge,
      [`POST ${XM}/api/user/login/2fa`]: () => reply({ success: false, message })
    })
    await assert.rejects(loginAccount(SITE_NEW, { username: 'a', password: 'pw', code: '000000' }, { fetchImpl }), { code })
  }
  const right = upstream({
    [`POST ${XM}/api/user/login`]: newApiLogin({
      require_verification: true,
      flow_token: 'flow-9',
      methods: [{ method: '2fa', available: true }]
    }),
    [`POST ${XM}/api/user/login/2fa`]: newApiLogin(LOGGED_IN),
    [`POST ${XM}/api/user/auth/logout`]: () => reply({ success: true })
  })
  const waits = []
  assert.deepEqual(
    await loginAccount(
      SITE_NEW,
      { username: 'a', password: 'pw', code: '123456' },
      { fetchImpl: right.fetchImpl, waitUntil: (p) => waits.push(p) }
    ),
    { userId: '7', username: 'alice' }
  )
  await Promise.all(waits)
  assert.equal(right.calls.at(-1).url, `${XM}/api/user/auth/logout`)
  const passkeyOnly = upstream({
    [`POST ${XM}/api/user/login`]: newApiLogin({
      require_verification: true,
      flow_token: 'f',
      methods: [{ method: 'passkey', available: true }]
    })
  })
  await assert.rejects(loginAccount(SITE_NEW, { username: 'a', password: 'pw', code: '1234' }, { fetchImpl: passkeyOnly.fetchImpl }), {
    code: 'account-unavailable'
  })
})

test('星芒站 sign-in failures map to the page wording codes', async () => {
  for (const [answer, code] of [
    [() => reply({ success: false, message: 'Invalid username or password' }), 'bad-credentials'],
    [() => reply(undefined, 429), 'rate-limited'],
    [() => reply({ code: 'AUTH_SESSION_LIMIT' }, 409), 'rate-limited'],
    [() => reply(undefined, 500), 'account-unavailable'],
    [() => reply({ success: true, data: { access_token: 'x', user: {} } }), 'account-unavailable']
  ]) {
    const { fetchImpl } = upstream({ [`POST ${XM}/api/user/login`]: answer })
    await assert.rejects(loginAccount(SITE_NEW, { username: 'a', password: 'pw' }, { fetchImpl }), { code })
  }
})

test('a 历史站 sign-in uses the e-mail address and reports a two-step account as unsupported', async () => {
  const user = { id: 9, email: 'a@b.cc', username: '', balance: 0, status: 'active' }
  const ok = upstream({
    [`POST ${API}/api/v1/auth/login`]: () => reply({ code: 0, data: { access_token: 'jwt', token_type: 'Bearer', user } })
  })
  assert.deepEqual(await loginAccount(SITE_SUB, { username: 'a@b.cc', password: 'pw' }, { fetchImpl: ok.fetchImpl }), {
    userId: '9',
    username: 'a@b.cc'
  })
  assert.deepEqual(JSON.parse(ok.calls[0].init.body), { email: 'a@b.cc', password: 'pw' })
  assert.equal(ok.calls.length, 1)
  const none = upstream({})
  await assert.rejects(loginAccount(SITE_SUB, { username: 'alice', password: 'pw' }, { fetchImpl: none.fetchImpl }), {
    code: 'bad-credentials'
  })
  assert.equal(none.calls.length, 0)
  for (const [answer, code] of [
    [() => reply({ code: 'INVALID_CREDENTIALS' }, 401), 'bad-credentials'],
    [() => reply({ code: 0, data: { requires_2fa: true } }), 'two-factor-unsupported'],
    [() => reply({ code: 0, data: { user: { ...user, status: 'disabled' } } }), 'bad-credentials'],
    [() => reply(undefined, 429), 'rate-limited'],
    [() => reply(undefined, 502), 'account-unavailable']
  ]) {
    const { fetchImpl } = upstream({ [`POST ${API}/api/v1/auth/login`]: answer })
    await assert.rejects(loginAccount(SITE_SUB, { username: 'a@b.cc', password: 'pw' }, { fetchImpl }), { code })
  }
})

// ---- /api/bucket-ticket ----

function ticketRequest(origin, body, headers = {}) {
  return new Request(origin + '/api/bucket-ticket', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer access-token-1', 'New-Api-User': '7', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
}

test('bucket-ticket signs six-hour addresses for a 星芒站 account with money', async () => {
  const { fetchImpl, calls } = upstream({ [`GET ${XM}/api/user/self`]: () => newApiSelf(1) })
  const handle = createBucketTicketHandler({ fetchImpl, now: () => NOW })
  const response = await handle({ request: ticketRequest(NEW, { keys: [CODEX_KEY, CLAUDE_KEY, CODEX_KEY] }), env: ENV })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  const body = await response.json()
  assert.equal(body.expiresAt, new Date(NOW + 6 * 3600 * 1000).toISOString())
  assert.deepEqual(Object.keys(body.urls), [CODEX_KEY, CLAUDE_KEY])
  for (const [key, url] of Object.entries(body.urls)) {
    const parsed = new URL(url)
    assert.equal(parsed.origin + parsed.pathname, `${COS_ROOT}/${key}`)
    assert.equal(parsed.searchParams.get('q-header-list'), 'host')
    assert.equal(parsed.searchParams.get('q-url-param-list'), '')
    assert.equal(parsed.searchParams.get('q-key-time'), `${NOW / 1000};${NOW / 1000 + 21600}`)
    assert.equal(url.includes(ENV.COS_SIGNER_SECRET_KEY), false)
  }
  assert.equal(calls.length, 1)
})

test('bucket-ticket answers 402 for an empty account and maps account failures', async () => {
  const empty = upstream({
    [`GET ${XM}/api/user/self`]: () => newApiSelf(0),
    [`GET ${XM}/api/subscription/self`]: () => subscriptionSelf([])
  })
  let response = await createBucketTicketHandler({ fetchImpl: empty.fetchImpl, now: () => NOW })({
    request: ticketRequest(NEW, { keys: [CODEX_KEY] }),
    env: ENV
  })
  assert.equal(response.status, 402)
  assert.deepEqual(await response.json(), { code: 'balance-empty' })
  for (const [answer, status, code] of [
    [() => reply({ success: false }, 401), 401, 'login-required'],
    [() => reply(undefined, 429), 429, 'rate-limited'],
    [() => reply({ message: 'upstream secret detail' }, 500), 503, 'account-unavailable']
  ]) {
    const { fetchImpl } = upstream({ [`GET ${XM}/api/user/self`]: answer })
    response = await createBucketTicketHandler({ fetchImpl, now: () => NOW })({
      request: ticketRequest(NEW, { keys: [CODEX_KEY] }),
      env: ENV
    })
    assert.equal(response.status, status)
    assert.deepEqual(await response.json(), { code })
  }
})

test('bucket-ticket on docs-sub asks only the 历史站 account site', async () => {
  const { fetchImpl, calls } = upstream({
    [`GET ${API}/api/v1/auth/me`]: () => reply({ code: 0, data: { id: 9, email: 'a@b.cc', balance: 1, status: 'active' } })
  })
  const response = await createBucketTicketHandler({ fetchImpl, now: () => NOW })({
    request: ticketRequest(SUB, { keys: [CLAUDE_KEY] }, { 'New-Api-User': '' }),
    env: ENV
  })
  assert.equal(response.status, 200)
  assert.deepEqual(
    calls.map((call) => call.url),
    [`${API}/api/v1/auth/me`]
  )
})

test('bucket-ticket refuses bad requests before asking any account site', async () => {
  const { fetchImpl, calls } = upstream({})
  const handle = createBucketTicketHandler({ fetchImpl, now: () => NOW })
  const keys = (count) => Array.from({ length: count }, (_, index) => `chatgpt/windows-x64/${index}/a.msix`)
  const cases = [
    [ticketRequest('https://docs-new-atb.pages.dev', { keys: [CODEX_KEY] }), 404],
    [ticketRequest('https://bucket-probe.docs-new-atb.pages.dev', { keys: [CODEX_KEY] }), 404],
    [new Request(NEW + '/api/bucket-ticket'), 405],
    [ticketRequest(NEW, { keys: [] }), 400],
    [ticketRequest(NEW, { keys: keys(9) }), 400],
    [ticketRequest(NEW, { keys: ['xingmang/releases/0.2.26/XingMang-AI-Manager-0.2.26-Setup.exe'] }), 400],
    [ticketRequest(NEW, { keys: [CODEX_KEY, '../etc/passwd'] }), 400],
    [ticketRequest(NEW, { keys: CODEX_KEY }), 400],
    [ticketRequest(NEW, '[1,2'), 400],
    [ticketRequest(NEW, { keys: [CODEX_KEY], pad: 'x'.repeat(9000) }), 400],
    [ticketRequest(NEW, { keys: [CODEX_KEY] }, { 'Content-Type': 'text/plain' }), 400],
    [ticketRequest(NEW, { keys: [CODEX_KEY] }, { Authorization: '' }), 401],
    [ticketRequest(NEW, { keys: [CODEX_KEY] }, { Authorization: 'Basic abcdefgh' }), 401]
  ]
  for (const [request, status] of cases) {
    const response = await handle({ request, env: ENV })
    assert.equal(response.status, status, request.url + ' ' + status)
  }
  const missing = await handle({
    request: ticketRequest(NEW, { keys: [CODEX_KEY] }),
    env: { DOWNLOAD_SESSION_SECRET: ENV.DOWNLOAD_SESSION_SECRET }
  })
  assert.equal(missing.status, 503)
  assert.equal((await handle({ request: new Request(NEW + '/api/bucket-ticket'), env: ENV })).headers.get('Allow'), 'POST')
  assert.equal(calls.length, 0)
})

// ---- tutorial sign-in endpoints ----

function loginRequest(origin, body, headers = {}) {
  return new Request(origin + '/api/download-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, ...headers },
    body: JSON.stringify(body)
  })
}

test('signing in on the page sets the site cookie and the session endpoint reads it back', async () => {
  const { fetchImpl } = upstream({
    [`POST ${XM}/api/user/login`]: newApiLogin(LOGGED_IN),
    [`POST ${XM}/api/user/auth/logout`]: () => reply({ success: true })
  })
  const waits = []
  const response = await createDownloadLoginHandler({ fetchImpl, now: () => NOW })({
    request: loginRequest(NEW, { username: ' alice ', password: 'pw' }),
    env: ENV,
    waitUntil: (promise) => waits.push(promise)
  })
  await Promise.all(waits)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, username: 'alice', expiresAt: new Date(NOW + 7200000).toISOString() })
  const cookie = response.headers.get('Set-Cookie')
  assert.match(cookie, /^__Secure-xm-download=.+; Path=\/api\/; HttpOnly; Secure; SameSite=Lax$/)
  const session = createDownloadSessionHandler({ now: () => NOW + 60000 })
  let answer = await session({ request: withCookie(NEW + '/api/download-session', cookie), env: ENV })
  assert.deepEqual(await answer.json(), { signedIn: true, username: 'alice', expiresAt: new Date(NOW + 7200000).toISOString() })
  answer = await session({ request: withCookie(SUB + '/api/download-session', cookie), env: ENV })
  assert.deepEqual(await answer.json(), { signedIn: false })
  answer = await session({ request: new Request(NEW + '/api/download-session'), env: ENV })
  assert.deepEqual(await answer.json(), { signedIn: false })
  answer = await session({ request: withCookie(NEW + '/api/download-session', cookie), env: {} })
  assert.deepEqual(await answer.json(), { signedIn: false })
  const logout = await createDownloadLogoutHandler()({
    request: new Request(NEW + '/api/download-logout', { method: 'POST', headers: { Origin: NEW } })
  })
  assert.match(logout.headers.get('Set-Cookie'), /^__Secure-xm-download=; Max-Age=0;/)
})

test('page sign-in answers use fixed codes and never repeat the account site', async () => {
  const cases = [
    [() => reply({ success: false, message: 'upstream detail' }), 200, { code: 'bad-credentials' }],
    [newApiLogin({ require_2fa: true, flow_token: 'flow' }), 200, { code: 'two-factor-required' }],
    [() => reply(undefined, 429), 429, { code: 'rate-limited' }],
    [() => reply({ message: 'upstream detail' }, 502), 503, { code: 'account-unavailable' }]
  ]
  for (const [answer, status, body] of cases) {
    const { fetchImpl } = upstream({ [`POST ${XM}/api/user/login`]: answer })
    const response = await createDownloadLoginHandler({ fetchImpl, now: () => NOW })({
      request: loginRequest(NEW, { username: 'a', password: 'pw' }),
      env: ENV
    })
    assert.equal(response.status, status)
    assert.deepEqual(await response.json(), body)
    assert.equal(response.headers.get('Set-Cookie'), null)
  }
  const twoStep = upstream({ [`POST ${API}/api/v1/auth/login`]: () => reply({ code: 0, data: { requires_2fa: true } }) })
  const response = await createDownloadLoginHandler({ fetchImpl: twoStep.fetchImpl })({
    request: loginRequest(SUB, { username: 'a@b.cc', password: 'pw' }),
    env: ENV
  })
  assert.deepEqual(await response.json(), { code: 'two-factor-unsupported' })
})

test('page sign-in refuses other origins, malformed input, preview hosts and a missing secret without asking anyone', async () => {
  const { fetchImpl, calls } = upstream({})
  const handle = createDownloadLoginHandler({ fetchImpl, now: () => NOW })
  const cases = [
    [loginRequest(NEW, { username: 'a', password: 'pw' }, { Origin: 'https://evil.example' }), ENV, 400],
    [loginRequest(NEW, { username: 'a', password: 'pw' }, { Origin: SUB }), ENV, 400],
    [loginRequest('https://docs-new-atb.pages.dev', { username: 'a', password: 'pw' }), ENV, 404],
    [loginRequest(NEW, { username: '', password: 'pw' }), ENV, 400],
    [loginRequest(NEW, { username: 'a', password: '' }), ENV, 400],
    [loginRequest(NEW, { username: 'a\nb', password: 'pw' }), ENV, 400],
    [loginRequest(NEW, { username: 'a', password: 'pw', code: '12 34' }), ENV, 400],
    [loginRequest(NEW, { username: 'a', password: 'pw' }), { ...ENV, DOWNLOAD_SESSION_SECRET: 'short' }, 503],
    [new Request(NEW + '/api/download-login'), ENV, 405]
  ]
  for (const [request, env, status] of cases) assert.equal((await handle({ request, env })).status, status)
  const logout = await createDownloadLogoutHandler()({
    request: new Request(NEW + '/api/download-logout', { method: 'POST', headers: { Origin: 'https://evil.example' } })
  })
  assert.equal(logout.status, 400)
  assert.equal(calls.length, 0)
})

// ---- /api/download-link ----

const HASH = 'a'.repeat(64)
function managerIndex(prefix, version) {
  const fileName = `XingMang-AI-Manager-${version}-Setup.exe`
  const key = `${prefix}/${version}/${fileName}`
  return {
    schemaVersion: 1,
    product: 'xingmang-ai-manager',
    version,
    files: [
      {
        fileName,
        version,
        platform: 'windows',
        architecture: 'x64',
        kind: 'installer',
        key,
        url: `${COS_ROOT}/${key}`,
        size: 10,
        sha256: HASH,
        type: 'application/vnd.microsoft.portable-executable'
      }
    ]
  }
}
function chatgptIndex() {
  const version = '26.930.2377.0'
  const artifact = (fileName, contentType, verification) => {
    const key = `chatgpt/windows-x64/${version}/${fileName}`
    return { key, url: `${COS_ROOT}/${key}`, bytes: 10, sha256: HASH, verification, contentType }
  }
  return {
    schemaVersion: 1,
    product: 'chatgpt',
    windows: { schemaVersion: 1, buildVersion: version, packageIdentity: 'OpenAI.Codex', storeProductId: '9PLM9XGG6VKS' },
    platforms: {
      'windows-x64': {
        platform: 'windows',
        architecture: 'x64',
        format: 'msix',
        packageVersion: version,
        artifact: artifact('ChatGPT-x64.msix', 'application/vnd.ms-appx', 'windows-authenticode'),
        license: artifact('ChatGPT-License.xml', 'application/xml', 'official-https-sha256-and-product-identity')
      }
    }
  }
}
function assets(indexes) {
  const requested = []
  return {
    requested,
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname
        requested.push(path)
        const product = Object.keys(INDEX_ROUTES).find((name) => INDEX_ROUTES[name] === path)
        return product && indexes[product] ? reply(indexes[product]) : new Response('not found', { status: 404 })
      }
    }
  }
}
async function signedInCookie(site) {
  return (await issueSessionCookie(ENV.DOWNLOAD_SESSION_SECRET, { site, userId: '7', username: 'alice' }, NOW)).cookie
}
function linkRequest(origin, key, cookie, accept = 'application/json') {
  const headers = { Accept: accept, ...(cookie ? { Cookie: cookie.split(';')[0] } : {}) }
  return new Request(origin + '/api/download-link?key=' + encodeURIComponent(key), { headers })
}

test('a signed-in reader is sent to a 30-minute address for a file the page offers', async () => {
  const store = assets({ manager: managerIndex('xingmang/releases', '0.2.26'), chatgpt: chatgptIndex() })
  const handle = createDownloadLinkHandler({ now: () => NOW })
  const env = { ...ENV, ASSETS: store.ASSETS }
  const cookie = await signedInCookie('newapi')
  for (const key of [
    'xingmang/releases/0.2.26/XingMang-AI-Manager-0.2.26-Setup.exe',
    'chatgpt/windows-x64/26.930.2377.0/ChatGPT-x64.msix',
    'chatgpt/windows-x64/26.930.2377.0/ChatGPT-License.xml'
  ]) {
    const response = await handle({ request: linkRequest(NEW, key, cookie), env })
    assert.equal(response.status, 302, key)
    const location = new URL(response.headers.get('Location'))
    assert.equal(location.origin + location.pathname, `${COS_ROOT}/${key}`)
    assert.equal(location.searchParams.get('q-key-time'), `${NOW / 1000};${NOW / 1000 + 1800}`)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
  }
  for (const key of [
    'xingmang/releases/0.2.25/XingMang-AI-Manager-0.2.25-Setup.exe',
    'xingmang/api/releases/0.2.27/XingMang-AI-Manager-0.2.27-Setup.exe',
    'xingmang/offline/opencode/a.zip'
  ])
    assert.ok([400, 404].includes((await handle({ request: linkRequest(NEW, key, cookie), env })).status), key)
})

test('docs-sub hands out its own set, and the older 星芒站 builds only while its index still lists them', async () => {
  const handle = createDownloadLinkHandler({ now: () => NOW })
  const cookie = await signedInCookie('sub2api')
  const own = { ...ENV, ...assets({ manager: managerIndex('xingmang/api/releases', '0.2.27') }) }
  assert.equal(
    (await handle({ request: linkRequest(SUB, 'xingmang/api/releases/0.2.27/XingMang-AI-Manager-0.2.27-Setup.exe', cookie), env: own }))
      .status,
    302
  )
  const before = { ...ENV, ...assets({ manager: managerIndex('xingmang/releases', '0.2.26') }) }
  assert.equal(
    (await handle({ request: linkRequest(SUB, 'xingmang/releases/0.2.26/XingMang-AI-Manager-0.2.26-Setup.exe', cookie), env: before }))
      .status,
    302
  )
  // docs-new never hands out the 历史站 set, whatever its index says.
  const newCookie = await signedInCookie('newapi')
  assert.equal(
    (await handle({ request: linkRequest(NEW, 'xingmang/api/releases/0.2.27/XingMang-AI-Manager-0.2.27-Setup.exe', newCookie), env: own }))
      .status,
    400
  )
})

test('without a sign-in a page visit goes back to the download area and a script gets 401', async () => {
  const handle = createDownloadLinkHandler({ now: () => NOW })
  const store = assets({ manager: managerIndex('xingmang/releases', '0.2.26') })
  const env = { ...ENV, ASSETS: store.ASSETS }
  const key = 'xingmang/releases/0.2.26/XingMang-AI-Manager-0.2.26-Setup.exe'
  const page = await handle({ request: linkRequest(NEW, key, null, 'text/html,application/xhtml+xml'), env })
  assert.equal(page.status, 302)
  assert.equal(page.headers.get('Location'), '/guide/manager#download-installers')
  const script = await handle({ request: linkRequest(NEW, key, null), env })
  assert.equal(script.status, 401)
  assert.deepEqual(await script.json(), { code: 'login-required' })
  const foreign = await handle({ request: linkRequest(NEW, key, await signedInCookie('sub2api')), env })
  assert.equal(foreign.status, 401)
  const expired = createDownloadLinkHandler({ now: () => NOW + 7200000 })
  assert.equal((await expired({ request: linkRequest(NEW, key, await signedInCookie('newapi')), env })).status, 401)
  assert.equal(store.requested.length, 0)
})

test('download-link refuses odd queries, preview hosts and missing secrets', async () => {
  const handle = createDownloadLinkHandler({ now: () => NOW })
  const cookie = await signedInCookie('newapi')
  const env = { ...ENV, ...assets({}) }
  const key = 'xingmang/releases/0.2.26/XingMang-AI-Manager-0.2.26-Setup.exe'
  const base = NEW + '/api/download-link'
  for (const [url, status] of [
    [base, 400],
    [base + '?key=' + encodeURIComponent(key) + '&x=1', 400],
    [base + '?key=' + encodeURIComponent(key) + '&key=' + encodeURIComponent(key), 400],
    [base + '?key=' + encodeURIComponent('/' + key), 400],
    [base + '?key=' + encodeURIComponent('xingmang/releases/../latest.json'), 400],
    ['https://docs-new-atb.pages.dev/api/download-link?key=' + encodeURIComponent(key), 404]
  ])
    assert.equal((await handle({ request: new Request(url, { headers: { Cookie: cookie.split(';')[0] } }), env })).status, status, url)
  assert.equal(
    (await handle({ request: linkRequest(NEW, key, cookie), env: { DOWNLOAD_SESSION_SECRET: ENV.DOWNLOAD_SESSION_SECRET } })).status,
    503
  )
  assert.equal((await handle({ request: new Request(base + '?key=' + key, { method: 'POST' }), env })).status, 405)
})
