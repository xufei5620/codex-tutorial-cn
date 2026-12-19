// Pages Functions behind /api/*: short-lived bucket addresses for the 星芒 client
// (bucket-ticket) and the tutorial page's sign-in for its download buttons.
// Contract: /mnt/project-files/存储桶上锁/临时地址服务约定.md in the project; the
// client side lives in xingmang-ai-manager. Every answer is JSON with a fixed
// code and never repeats what the account site said.
import { AccountError, checkAccount, loginAccount, resolveAccountSite } from './account-check.mjs'
import {
  CLIENT_KEY_PREFIXES,
  CLIENT_TICKET_SECONDS,
  PAGE_LINK_SECONDS,
  isBucketKey,
  signBucketGetUrl,
  signerCredentials
} from './bucket-sign.mjs'
import { INDEX_ROUTES, offeredObjectKeys } from './catalog.mjs'
import { clearSessionCookie, issueSessionCookie, readSession, sessionSecret } from './download-session.mjs'

const MAX_BODY_BYTES = 8 * 1024
const MAX_TICKET_KEYS = 8
const MAX_INDEX_BYTES = 256 * 1024
const STATUS = Object.freeze({
  'invalid-request': 400,
  'login-required': 401,
  'balance-empty': 402,
  'not-found': 404,
  'rate-limited': 429,
  'account-unavailable': 503
})
// Objects the tutorial page may hand out, by site. docs-sub keeps offering the
// 星芒站 builds older than 0.2.27 until the 历史站 set is first published (see
// SITE_MANAGER_RULES in catalog.mjs), so it needs xingmang/releases/ as well;
// the site's own published index decides which of those files exist.
const PAGE_KEY_RULES = Object.freeze({
  newapi: Object.freeze([
    Object.freeze({ prefix: 'xingmang/releases/', product: 'manager' }),
    Object.freeze({ prefix: 'chatgpt/', product: 'chatgpt' }),
    Object.freeze({ prefix: 'xingmang/offline/claude/', product: 'claude' })
  ]),
  sub2api: Object.freeze([
    Object.freeze({ prefix: 'xingmang/api/releases/', product: 'manager' }),
    Object.freeze({ prefix: 'xingmang/releases/', product: 'manager' }),
    Object.freeze({ prefix: 'chatgpt/', product: 'chatgpt' }),
    Object.freeze({ prefix: 'xingmang/offline/claude/', product: 'claude' })
  ])
})
const DOWNLOAD_PAGE = '/guide/manager#download-installers'

function json(body, status = 200, headers = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...headers
    }
  })
}

function failure(code, headers) {
  return json({ code }, STATUS[code] ?? 503, headers)
}

function onlyMethod(request, allowed) {
  return allowed.includes(request.method) ? null : json({ code: 'invalid-request' }, 405, { Allow: allowed.join(', ') })
}

// A browser POST from another origin never reaches the account site. Requests
// without Origin (the 星芒 client, curl) are judged by their credentials alone.
function crossOrigin(request) {
  const origin = request.headers.get('Origin')
  return origin !== null && origin !== new URL(request.url).origin
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) return undefined
  const declared = request.headers.get('Content-Length')
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) return undefined
  if (!request.body) return undefined
  const reader = request.body.getReader()
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {})
      return undefined
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return undefined
  }
}

function bearer(request) {
  const header = request.headers.get('Authorization') || ''
  const match = /^Bearer ([\x21-\x7e]{8,4096})$/.exec(header)
  return match ? match[1] : null
}

function accountFailure(error) {
  return failure(error instanceof AccountError && Object.hasOwn(STATUS, error.code) ? error.code : 'account-unavailable')
}

export function createBucketTicketHandler({ fetchImpl = fetch, now = () => Date.now() } = {}) {
  return async function handle({ request, env }) {
    const site = resolveAccountSite(request)
    if (!site) return failure('not-found')
    const wrongMethod = onlyMethod(request, ['POST'])
    if (wrongMethod) return wrongMethod
    const body = await readJson(request)
    const keys = body && typeof body === 'object' && !Array.isArray(body) ? body.keys : undefined
    if (
      !Array.isArray(keys) ||
      keys.length < 1 ||
      keys.length > MAX_TICKET_KEYS ||
      !keys.every((key) => isBucketKey(key, CLIENT_KEY_PREFIXES))
    )
      return failure('invalid-request')
    const token = bearer(request)
    if (!token) return failure('login-required')
    const credentials = signerCredentials(env)
    if (!credentials) return failure('account-unavailable')
    let account
    try {
      account = await checkAccount(site, { token, userId: request.headers.get('New-Api-User') ?? undefined }, { fetchImpl, now: now() })
    } catch (error) {
      return accountFailure(error)
    }
    if (!account.hasBalance) return failure('balance-empty')
    const urls = {}
    let expiresAt = null
    for (const key of new Set(keys)) {
      const signed = await signBucketGetUrl(credentials, key, { now: now(), seconds: CLIENT_TICKET_SECONDS })
      urls[key] = signed.url
      expiresAt = signed.expiresAt
    }
    return json({ expiresAt, urls })
  }
}

const LOGIN_FIELD = /^[^\u0000-\u001f\u007f]{1,128}$/
const PASSWORD_FIELD = /^[^\u0000-\u001f\u007f]{1,256}$/
const CODE_FIELD = /^[A-Za-z0-9-]{4,32}$/

export function createDownloadLoginHandler({ fetchImpl = fetch, now = () => Date.now() } = {}) {
  return async function handle({ request, env, waitUntil }) {
    const site = resolveAccountSite(request)
    if (!site) return failure('not-found')
    const wrongMethod = onlyMethod(request, ['POST'])
    if (wrongMethod) return wrongMethod
    if (crossOrigin(request)) return failure('invalid-request')
    const body = await readJson(request)
    const username = typeof body?.username === 'string' ? body.username.trim() : ''
    const password = typeof body?.password === 'string' ? body.password : ''
    const code = typeof body?.code === 'string' ? body.code.trim() : ''
    if (!LOGIN_FIELD.test(username) || !PASSWORD_FIELD.test(password) || (code && !CODE_FIELD.test(code))) return failure('invalid-request')
    const secret = sessionSecret(env)
    if (!secret) return failure('account-unavailable')
    let account
    try {
      account = await loginAccount(
        site,
        { username, password, code: code || undefined },
        { fetchImpl, waitUntil: typeof waitUntil === 'function' ? waitUntil : () => {} }
      )
    } catch (error) {
      if (error instanceof AccountError && error.code === 'two-factor-required')
        return json({ code: 'two-factor-required', ...(error.retry ? { retry: true } : {}) })
      if (error instanceof AccountError && ['bad-credentials', 'two-factor-unsupported'].includes(error.code))
        return json({ code: error.code })
      if (error instanceof AccountError && error.code === 'rate-limited') return failure('rate-limited')
      return failure('account-unavailable')
    }
    const session = await issueSessionCookie(secret, { site: site.id, userId: account.userId, username: account.username }, now())
    return json({ ok: true, username: account.username, expiresAt: new Date(session.expiresAt).toISOString() }, 200, {
      'Set-Cookie': session.cookie
    })
  }
}

export function createDownloadSessionHandler({ now = () => Date.now() } = {}) {
  return async function handle({ request, env }) {
    const site = resolveAccountSite(request)
    if (!site) return failure('not-found')
    const wrongMethod = onlyMethod(request, ['GET'])
    if (wrongMethod) return wrongMethod
    const secret = sessionSecret(env)
    const session = secret ? await readSession(request, secret, site.id, now()) : null
    return session
      ? json({ signedIn: true, username: session.username, expiresAt: new Date(session.expiresAt).toISOString() })
      : json({ signedIn: false })
  }
}

export function createDownloadLogoutHandler() {
  return async function handle({ request }) {
    const site = resolveAccountSite(request)
    if (!site) return failure('not-found')
    const wrongMethod = onlyMethod(request, ['POST'])
    if (wrongMethod) return wrongMethod
    if (crossOrigin(request)) return failure('invalid-request')
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() })
  }
}

async function offeredKeys(env, request, product, site) {
  if (!env?.ASSETS || typeof env.ASSETS.fetch !== 'function') return new Set()
  const response = await env.ASSETS.fetch(new Request(new URL(INDEX_ROUTES[product], request.url)))
  if (response.status !== 200) return new Set()
  const text = await response.text()
  if (text.length > MAX_INDEX_BYTES) return new Set()
  try {
    return offeredObjectKeys(product, JSON.parse(text), { site })
  } catch {
    return new Set()
  }
}

// A page navigation without a session goes back to the download area (which
// shows the sign-in box); scripts get the contract's 401.
function wantsPage(request) {
  return (request.headers.get('Accept') || '').includes('text/html')
}

export function createDownloadLinkHandler({ now = () => Date.now() } = {}) {
  return async function handle({ request, env }) {
    const site = resolveAccountSite(request)
    if (!site) return failure('not-found')
    const wrongMethod = onlyMethod(request, ['GET', 'HEAD'])
    if (wrongMethod) return wrongMethod
    const url = new URL(request.url)
    const params = [...url.searchParams.keys()]
    const key = url.searchParams.get('key')
    const rules = PAGE_KEY_RULES[site.id]
    if (
      params.length !== 1 ||
      params[0] !== 'key' ||
      !isBucketKey(
        key,
        rules.map((rule) => rule.prefix)
      )
    )
      return failure('invalid-request')
    const secret = sessionSecret(env)
    const credentials = signerCredentials(env)
    if (!secret || !credentials) return failure('account-unavailable')
    const session = await readSession(request, secret, site.id, now())
    if (!session)
      return wantsPage(request)
        ? new Response(null, { status: 302, headers: { Location: DOWNLOAD_PAGE, 'Cache-Control': 'no-store' } })
        : failure('login-required')
    const products = new Set(rules.filter((rule) => key.startsWith(rule.prefix)).map((rule) => rule.product))
    let offered = false
    for (const product of products) if ((await offeredKeys(env, request, product, site.id)).has(key)) offered = true
    if (!offered) return failure('not-found')
    const signed = await signBucketGetUrl(credentials, key, { now: now(), seconds: PAGE_LINK_SECONDS })
    return new Response(null, {
      status: 302,
      headers: { Location: signed.url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
    })
  }
}
