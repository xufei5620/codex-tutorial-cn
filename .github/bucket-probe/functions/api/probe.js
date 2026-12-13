// Throwaway reachability probe (preview deployment only, deleted by the same
// workflow run). Reads public endpoints only: no credentials, no login.
const TARGETS = [
  ['xm-status', 'https://xm.solov.cc/api/status'],
  ['xm-self-unauth', 'https://xm.solov.cc/api/user/self'],
  ['xm-trace', 'https://xm.solov.cc/cdn-cgi/trace'],
  ['api-settings', 'https://api.solov.cc/api/v1/settings/public'],
  ['api-me-unauth', 'https://api.solov.cc/api/v1/auth/me'],
  ['api-trace', 'https://api.solov.cc/cdn-cgi/trace'],
  ['cos-index', 'https://xingmang-downloads-1342302199.cos.ap-shanghai.myqcloud.com/xingmang/latest.json']
]

async function probe(name, url, redirect) {
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10000)
  try {
    const response = await fetch(url, { redirect, signal: controller.signal, headers: { Accept: 'application/json, text/plain' } })
    const text = await response.text()
    const result = { name, redirect, status: response.status, ms: Date.now() - started, type: response.headers.get('content-type'), server: response.headers.get('server') }
    if (name.endsWith('-trace')) {
      const fields = Object.fromEntries(text.split('\n').filter(Boolean).map((line) => line.split('=')))
      result.trace = { ip: fields.ip, colo: fields.colo, loc: fields.loc, http: fields.http }
    } else if (name === 'xm-status') {
      try {
        const data = JSON.parse(text).data || {}
        result.fields = { version: data.version, turnstile_check: data.turnstile_check }
      } catch { result.fields = 'not-json' }
    } else {
      result.head = text.slice(0, 120)
    }
    return result
  } catch (error) {
    return { name, redirect, error: String(error && error.message).slice(0, 200), ms: Date.now() - started }
  } finally {
    clearTimeout(timer)
  }
}

export async function onRequest({ request }) {
  const results = []
  for (const [name, url] of TARGETS) results.push(await probe(name, url, 'manual'))
  results.push(await probe('cos-index', TARGETS[6][1], 'error'))
  return Response.json({ colo: request.cf && request.cf.colo, results }, { headers: { 'Cache-Control': 'no-store' } })
}
