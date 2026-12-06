// The post-build guard that keeps docs-new and docs-sub from mentioning each other.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkIsolation, foreignMarkers } from '../check-site-isolation.mjs'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const real = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, id, 'site.json'), 'utf8'))

function fixture(pages) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-site-isolation-'))
  for (const id of ['sub2api', 'newapi']) {
    fs.mkdirSync(path.join(root, id, '.vitepress', 'dist', 'assets'), { recursive: true })
    fs.writeFileSync(path.join(root, id, 'site.json'), JSON.stringify(real(id)))
    for (const [name, text] of Object.entries(pages[id] || {})) fs.writeFileSync(path.join(root, id, '.vitepress', 'dist', name), text)
  }
  return root
}

test('each site forbids the other site account, site names and both of its hostnames', () => {
  const sites = { sub2api: real('sub2api'), newapi: real('newapi') }
  assert.deepEqual(foreignMarkers('sub2api', sites).sort(), ['docs-new.solov.cc', 'xm.solov.cc', '按量站', '星芒站', '星芒账号'].sort())
  assert.deepEqual(foreignMarkers('newapi', sites).sort(), ['api.solov.cc', 'docs-sub.solov.cc', '历史站', '历史账号', '订阅站'].sort())
  assert.throws(() => foreignMarkers('other', sites))
})

test('a build that names only its own site passes', () => {
  const root = fixture({
    sub2api: { 'index.html': '<p>使用 api.solov.cc 的账号登录。docs-sub.solov.cc</p>', 'assets/app.js': 'const id = "sub2api"' },
    newapi: { 'index.html': '<p>使用本站「星芒账号」登录。xm.solov.cc</p>', 'assets/app.js': 'const id = "newapi"' }
  })
  assert.deepEqual(checkIsolation(['sub2api', 'newapi'], root), [])
})

test('the other site account name or address anywhere in the build fails', () => {
  const root = fixture({
    sub2api: { 'index.html': '<p>如果只准备了星芒账号和密钥</p>', 'assets/theme.js': 'x("https://xm.solov.cc/keys")' },
    newapi: { 'page.html': '<p>历史账号先走线路1</p>', 'hashmap.json': '"docs-sub.solov.cc"' }
  })
  assert.deepEqual(checkIsolation(['sub2api', 'newapi'], root).sort(), [
    'newapi: hashmap.json mentions docs-sub.solov.cc',
    'newapi: page.html mentions 历史账号',
    'sub2api: assets/theme.js mentions xm.solov.cc',
    'sub2api: index.html mentions 星芒账号'
  ])
})

test('docs-sub neither has the docs-new Linux install page nor links to it', () => {
  const root = fixture({
    sub2api: { 'index.html': '<a href="/guide/manager-linux">安装步骤</a>', 'assets/theme.js': 'href:"/guide/manager-linux"' },
    newapi: { 'index.html': '<a href="/guide/manager-linux">安装步骤</a>' }
  })
  fs.mkdirSync(path.join(root, 'sub2api', '.vitepress', 'dist', 'guide'))
  fs.writeFileSync(path.join(root, 'sub2api', '.vitepress', 'dist', 'guide', 'manager-linux.html'), '<p>Linux</p>')
  assert.deepEqual(checkIsolation(['sub2api', 'newapi'], root).sort(), [
    'sub2api: has the other site page guide/manager-linux',
    'sub2api: index.html links to guide/manager-linux'
  ])
})

test('a missing build is reported instead of passing', () => {
  const root = fixture({})
  fs.rmSync(path.join(root, 'newapi', '.vitepress'), { recursive: true })
  assert.deepEqual(checkIsolation(['sub2api', 'newapi'], root), ['newapi: build output missing, run npm run build first'])
})

test('both workflows run the guard after building', () => {
  for (const name of ['sites.yml', 'sites-check.yml']) {
    const workflow = fs.readFileSync(path.join(ROOT, '..', '.github', 'workflows', name), 'utf8')
    const build = workflow.indexOf('run: npm run build'),
      guard = workflow.indexOf('run: node tools/check-site-isolation.mjs')
    assert.ok(build >= 0 && guard > build, name)
    if (name === 'sites.yml') assert.ok(guard < workflow.indexOf('name: Deploy docs-sub'), name)
  }
})
