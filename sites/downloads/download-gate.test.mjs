import test from 'node:test'
import assert from 'node:assert/strict'
import { LOGIN_MESSAGES, downloadHref, readDownloadSession, signInForDownload, signOutOfDownload } from './download-gate.mjs'

function page(answers) {
  const calls = []
  async function fetchImpl(path, init) {
    calls.push({ path, init })
    const answer = answers.shift()
    if (answer instanceof Error) throw answer
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
      status: answer.status ?? 200,
      headers: { 'Content-Type': 'application/json' }
    })
  }
  return { fetchImpl, calls }
}

test('download buttons point at the same-site link route with the key encoded', () => {
  assert.equal(
    downloadHref('chatgpt/windows-x64/1/ChatGPT-x64.msix'),
    '/api/download-link?key=chatgpt%2Fwindows-x64%2F1%2FChatGPT-x64.msix'
  )
})

test('the session is read from the page origin with its own cookie only', async () => {
  const expiresAt = '2026-12-13T10:00:00.000Z'
  const ok = page([{ body: { signedIn: true, username: 'alice', expiresAt } }])
  assert.deepEqual(await readDownloadSession(ok.fetchImpl), { signedIn: true, username: 'alice', expiresAt: Date.parse(expiresAt) })
  assert.equal(ok.calls[0].path, '/api/download-session')
  assert.equal(ok.calls[0].init.credentials, 'same-origin')
  for (const answer of [
    { body: { signedIn: false } },
    { status: 404, body: { code: 'not-found' } },
    { body: { signedIn: true } },
    TypeError('offline')
  ])
    assert.deepEqual(await readDownloadSession(page([answer]).fetchImpl), { signedIn: false })
})

test('sign-in answers turn into the agreed wording', async () => {
  const cases = [
    [
      { body: { ok: true, username: 'alice', expiresAt: '2026-12-13T10:00:00.000Z' } },
      { ok: true, username: 'alice', expiresAt: Date.parse('2026-12-13T10:00:00.000Z') }
    ],
    [{ body: { code: 'two-factor-required' } }, { twoFactor: true, retry: false }],
    [{ body: { code: 'two-factor-required', retry: true } }, { twoFactor: true, retry: true }],
    [{ body: { code: 'bad-credentials' } }, { error: '用户名或密码不正确' }],
    [{ status: 400, body: { code: 'invalid-request' } }, { error: '用户名或密码不正确' }],
    [{ status: 429, body: { code: 'rate-limited' } }, { error: '登录过于频繁，请稍后再试' }],
    [{ status: 503, body: { code: 'account-unavailable' } }, { error: '暂时无法连接账号服务，请稍后重试' }],
    [{ body: { code: 'two-factor-unsupported' } }, { error: '暂时无法连接账号服务，请稍后重试' }],
    [TypeError('offline'), { error: '暂时无法连接账号服务，请稍后重试' }]
  ]
  for (const [answer, expected] of cases)
    assert.deepEqual(await signInForDownload(page([answer]).fetchImpl, { username: 'a', password: 'b' }), expected)
  const sent = page([{ body: { code: 'bad-credentials' } }])
  await signInForDownload(sent.fetchImpl, { username: 'a', password: 'b', code: '123456' })
  assert.equal(sent.calls[0].path, '/api/download-login')
  assert.equal(sent.calls[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(sent.calls[0].init.body), { username: 'a', password: 'b', code: '123456' })
  assert.deepEqual(Object.values(LOGIN_MESSAGES), ['用户名或密码不正确', '登录过于频繁，请稍后再试', '暂时无法连接账号服务，请稍后重试'])
})

test('signing out never throws', async () => {
  const ok = page([{ body: { ok: true } }])
  await signOutOfDownload(ok.fetchImpl)
  assert.equal(ok.calls[0].path, '/api/download-logout')
  await signOutOfDownload(page([TypeError('offline')]).fetchImpl)
})
