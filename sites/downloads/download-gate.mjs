// Browser side of the download sign-in: the page only talks to its own
// /api/download-* Functions, which talk to the account site. The password goes
// out once and nothing the account site issues ever reaches the page.
export const DOWNLOAD_LINK_ROUTE = '/api/download-link'
export const LOGIN_MESSAGES = Object.freeze({
  'bad-credentials': '用户名或密码不正确',
  'rate-limited': '登录过于频繁，请稍后再试',
  'account-unavailable': '暂时无法连接账号服务，请稍后重试'
})

export function downloadHref(key) {
  return DOWNLOAD_LINK_ROUTE + '?key=' + encodeURIComponent(key)
}

async function call(fetchImpl, path, { method = 'GET', body, signal } = {}) {
  const response = await fetchImpl(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(signal ? { signal } : {})
  })
  let data = null
  try {
    data = await response.json()
  } catch {}
  return { status: response.status, data }
}

function expiry(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) ? time : 0
}

// Any failure reads as signed out: the page then shows the sign-in box.
export async function readDownloadSession(fetchImpl, signal) {
  try {
    const { status, data } = await call(fetchImpl, '/api/download-session', { signal })
    if (status === 200 && data?.signedIn === true && typeof data.username === 'string' && data.username)
      return { signedIn: true, username: data.username, expiresAt: expiry(data.expiresAt) }
  } catch {}
  return { signedIn: false }
}

// Resolves { ok, username, expiresAt } | { twoFactor, retry } | { error }.
export async function signInForDownload(fetchImpl, { username, password, code }) {
  try {
    const { status, data } = await call(fetchImpl, '/api/download-login', {
      method: 'POST',
      body: { username, password, ...(code ? { code } : {}) }
    })
    if (status === 200 && data?.ok === true && typeof data.username === 'string')
      return { ok: true, username: data.username, expiresAt: expiry(data.expiresAt) }
    if (status === 200 && data?.code === 'two-factor-required') return { twoFactor: true, retry: data.retry === true }
    if ((status === 200 && data?.code === 'bad-credentials') || status === 400) return { error: LOGIN_MESSAGES['bad-credentials'] }
    if (status === 429) return { error: LOGIN_MESSAGES['rate-limited'] }
  } catch {}
  return { error: LOGIN_MESSAGES['account-unavailable'] }
}

export async function signOutOfDownload(fetchImpl) {
  try {
    await call(fetchImpl, '/api/download-logout', { method: 'POST' })
  } catch {}
}
