// From 0.2.27 the manager ships one set per site and the two sites stay
// completely separate (yoyo 2026-12-04): docs-new offers only the 星芒站 set,
// docs-sub only the 历史站 set. These cases cover how the mirror and the page
// keep them apart, and how docs-sub switches over without a gap.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { prepareMirror, readMirrorState, saveMirrorState, writeMirror } from './mirror.mjs'
import { COS_ROOT, MANAGER_SPLIT_VERSION, fetchCatalog, loadCatalogIndex, projectPublicIndex, validateManagerIndex } from './catalog.mjs'
import { API_SERVICE_STATUS_URL, SERVICE_STATUS_URL } from './withdrawal.mjs'

const PREFIXES = { xm: 'xingmang/releases', api: 'xingmang/api/releases' }
const PLATFORMS = {
  'windows-x64': [
    'windows',
    'x64',
    (version) => `XingMang-AI-Manager-${version}-Setup.exe`,
    'application/vnd.microsoft.portable-executable'
  ],
  'macos-arm64': ['macos', 'arm64', (version) => `XingMang-AI-Manager-${version}-Apple-Silicon-arm64.dmg`, 'application/x-apple-diskimage']
}
const LINUX = {
  'linux-x64': ['linux', 'x64', (version) => `xingmang-ai-manager_${version}_amd64.deb`, 'application/vnd.debian.binary-package'],
  'linux-arm64': ['linux', 'arm64', (version) => `xingmang-ai-manager_${version}_arm64.deb`, 'application/vnd.debian.binary-package']
}

function entry(source, version, id, sha = 'a') {
  const [platform, architecture, name, type] = PLATFORMS[id] || LINUX[id]
  const fileName = name(version)
  const key = `${PREFIXES[source]}/${version}/${fileName}`
  return {
    fileName,
    version,
    platform,
    architecture,
    kind: 'installer',
    key,
    url: COS_ROOT + '/' + key,
    size: 10,
    sha256: sha.repeat(64),
    type
  }
}
function managerIndex(source, version, history = []) {
  return {
    schemaVersion: 1,
    product: 'xingmang-ai-manager',
    version,
    files: Object.keys(PLATFORMS).map((id) => entry(source, version, id, source === 'api' ? 'b' : 'a')),
    ...(history.length ? { history } : {})
  }
}
function json(value) {
  return new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })
}
function upstream({ xm = null, api = null, status = {}, apiStatus = {} } = {}) {
  const requests = []
  async function fetchImpl(url) {
    requests.push(url)
    if (url === SERVICE_STATUS_URL) return json(status)
    if (url === API_SERVICE_STATUS_URL) return apiStatus === null ? new Response(null, { status: 404 }) : json(apiStatus)
    if (url === COS_ROOT + '/xingmang/latest.json' && xm) return json(xm)
    if (url === COS_ROOT + '/xingmang/api/latest.json' && api) return json(api)
    return new Response(null, { status: 404 })
  }
  return { fetchImpl, requests }
}
function managerOf(entries, site) {
  return entries.find((item) => item.site === site && item.product === 'manager')
}
function offered(item) {
  return JSON.parse(item.json).files.map((file) => [file.key.split('/').slice(0, -2).join('/'), file.version])
}

test('the split version is the first release that ships the two sets', () => {
  assert.equal(MANAGER_SPLIT_VERSION, '0.2.27')
})

test('once the history site index exists each site offers only its own set', async () => {
  const { fetchImpl, requests } = upstream({ xm: managerIndex('xm', '0.2.27'), api: managerIndex('api', '0.2.27') })
  const entries = await prepareMirror({ fetchImpl })
  assert.deepEqual(offered(managerOf(entries, 'newapi')), [
    ['xingmang/releases', '0.2.27'],
    ['xingmang/releases', '0.2.27']
  ])
  assert.deepEqual(offered(managerOf(entries, 'sub2api')), [
    ['xingmang/api/releases', '0.2.27'],
    ['xingmang/api/releases', '0.2.27']
  ])
  assert.equal(managerOf(entries, 'newapi').source, 'xm')
  assert.equal(managerOf(entries, 'sub2api').source, 'api')
  assert.equal(managerOf(entries, 'newapi').json.includes('/api/'), false)
  assert.equal(managerOf(entries, 'sub2api').json.includes(COS_ROOT + '/xingmang/releases/'), false)
  // Each list is read once, anonymously, from its fixed address.
  assert.equal(requests.filter((url) => url === SERVICE_STATUS_URL).length, 1)
  assert.equal(requests.filter((url) => url === API_SERVICE_STATUS_URL).length, 1)
  // The Codex and Claude indexes stay identical on both sites.
  for (const product of ['chatgpt', 'claude'])
    assert.equal(
      entries.find((item) => item.site === 'newapi' && item.product === product).json,
      entries.find((item) => item.site === 'sub2api' && item.product === product).json
    )
})

test('before the history site set is first published docs-sub keeps the pre-split build', async () => {
  const { fetchImpl, requests } = upstream({ xm: managerIndex('xm', '0.2.26'), apiStatus: null })
  const entries = await prepareMirror({ fetchImpl })
  assert.equal(managerOf(entries, 'sub2api').json, managerOf(entries, 'newapi').json)
  assert.equal(managerOf(entries, 'sub2api').pending, false)
  assert.equal(managerOf(entries, 'sub2api').source, 'xm')
  // No 历史站 list exists yet; it is not needed and not read.
  assert.equal(requests.includes(API_SERVICE_STATUS_URL), false)
})

test('a 星芒站 build from the split on is never offered on docs-sub', async () => {
  const xm = managerIndex('xm', '0.2.27', [entry('xm', '0.2.26', 'windows-x64')])
  const fresh = await prepareMirror({ fetchImpl: upstream({ xm, apiStatus: null }).fetchImpl })
  assert.equal(managerOf(fresh, 'sub2api').pending, true)
  assert.deepEqual(JSON.parse(managerOf(fresh, 'sub2api').json).files, [])
  assert.equal(managerOf(fresh, 'newapi').pending, false)
  // A docs-sub that already offers the pre-split build keeps its deployment
  // until the history site index arrives instead of losing its downloads.
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xm-site-split-'))
  await saveMirrorState(await prepareMirror({ fetchImpl: upstream({ xm: managerIndex('xm', '0.2.26') }).fetchImpl }), { cacheDir })
  const previousIndexes = await readMirrorState({ cacheDir })
  await assert.rejects(prepareMirror({ previousIndexes, fetchImpl: upstream({ xm, apiStatus: null }).fetchImpl }), /保留现有镜像/)
  // The history site index then switches docs-sub over in one run.
  const switched = await prepareMirror({ previousIndexes, fetchImpl: upstream({ xm, api: managerIndex('api', '0.2.27') }).fetchImpl })
  assert.deepEqual(
    offered(managerOf(switched, 'sub2api')).map(([prefix]) => prefix),
    ['xingmang/api/releases', 'xingmang/api/releases']
  )
})

test('the 星芒站 Linux packages are offered on docs-new and never reach docs-sub', async () => {
  // Only the 星芒站 set ships Linux, so only docs-new offers it.
  const xm = managerIndex('xm', '0.2.27')
  xm.files.push(entry('xm', '0.2.27', 'linux-x64'), entry('xm', '0.2.27', 'linux-arm64'))
  const entries = await prepareMirror({ fetchImpl: upstream({ xm, api: managerIndex('api', '0.2.27') }).fetchImpl })
  const newapi = JSON.parse(managerOf(entries, 'newapi').json).files
  assert.deepEqual(
    newapi.map((file) => [file.platform, file.architecture]),
    [
      ['windows', 'x64'],
      ['macos', 'arm64'],
      ['linux', 'x64'],
      ['linux', 'arm64']
    ]
  )
  for (const file of newapi.filter((item) => item.platform === 'linux')) assert.ok(file.key.startsWith('xingmang/releases/0.2.27/'))
  assert.equal(managerOf(entries, 'sub2api').json.includes('.deb'), false)
  assert.equal(managerOf(entries, 'sub2api').json.includes('linux'), false)
  // Before Linux ships the 星芒站 index has no Linux entry, and neither has docs-new.
  const before = await prepareMirror({
    fetchImpl: upstream({ xm: managerIndex('xm', '0.2.27'), api: managerIndex('api', '0.2.27') }).fetchImpl
  })
  assert.equal(managerOf(before, 'newapi').json.includes('linux'), false)
})

test('docs-sub drops Linux even from a 星芒站 index it may offer, and docs-new keeps Linux through the cache', async () => {
  // docs-sub may offer a 星芒站 index older than the split; Linux in it is never offered there.
  const xm = managerIndex('xm', '0.2.26')
  xm.files.push(entry('xm', '0.2.26', 'linux-x64'))
  const entries = await prepareMirror({ fetchImpl: upstream({ xm }).fetchImpl })
  assert.deepEqual(
    JSON.parse(managerOf(entries, 'sub2api').json).files.map((file) => file.platform),
    ['windows', 'macos']
  )
  assert.equal(
    projectPublicIndex('manager', xm, { site: 'sub2api' }).files.some((file) => file.platform === 'linux'),
    false
  )
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xm-site-linux-'))
  await saveMirrorState(entries, { cacheDir })
  const cached = await readMirrorState({ cacheDir })
  assert.deepEqual(
    cached.newapi.manager.files.map((file) => file.platform),
    ['windows', 'macos', 'linux']
  )
  assert.deepEqual(
    cached.sub2api.manager.files.map((file) => file.platform),
    ['windows', 'macos']
  )
})

test('docs-sub follows the history site withdrawal list, and an unreadable one fails the run', async () => {
  const api = managerIndex('api', '0.2.28', [entry('api', '0.2.27', 'windows-x64'), entry('api', '0.2.27', 'macos-arm64')])
  const xm = managerIndex('xm', '0.2.28')
  const entries = await prepareMirror({ fetchImpl: upstream({ xm, api, status: {}, apiStatus: { badVersions: ['0.2.28'] } }).fetchImpl })
  assert.deepEqual(offered(managerOf(entries, 'sub2api')), [
    ['xingmang/api/releases', '0.2.27'],
    ['xingmang/api/releases', '0.2.27']
  ])
  assert.deepEqual(managerOf(entries, 'newapi').withdrawal, [])
  assert.deepEqual(
    offered(managerOf(entries, 'newapi')).map(([, version]) => version),
    ['0.2.28', '0.2.28']
  )
  // The 星芒站 list does not withdraw anything on docs-sub.
  const other = await prepareMirror({ fetchImpl: upstream({ xm, api, status: { badVersions: ['0.2.28'] }, apiStatus: {} }).fetchImpl })
  assert.deepEqual(
    offered(managerOf(other, 'sub2api')).map(([, version]) => version),
    ['0.2.28', '0.2.28']
  )
  assert.deepEqual(
    managerOf(other, 'newapi').withdrawal.map((item) => item.offered),
    [null, null]
  )
  await assert.rejects(prepareMirror({ fetchImpl: upstream({ xm, api, apiStatus: null }).fetchImpl }))
})

test('the history site index must point only at the history site directory', async () => {
  const mixed = managerIndex('api', '0.2.27')
  mixed.files[1] = entry('xm', '0.2.27', 'macos-arm64')
  await assert.rejects(prepareMirror({ fetchImpl: upstream({ xm: managerIndex('xm', '0.2.27'), api: mixed }).fetchImpl }))
  await assert.rejects(
    prepareMirror({ fetchImpl: upstream({ xm: managerIndex('xm', '0.2.27'), api: managerIndex('xm', '0.2.27') }).fetchImpl })
  )
  await assert.rejects(
    loadCatalogIndex('manager', { upstream: true, source: 'api', fetchImpl: async () => json(managerIndex('xm', '0.2.27')) })
  )
  await assert.rejects(loadCatalogIndex('manager', { upstream: true, source: 'other', fetchImpl: async () => json({}) }))
})

test('written and cached indexes are checked against their own site', async () => {
  const entries = await prepareMirror({
    fetchImpl: upstream({ xm: managerIndex('xm', '0.2.27'), api: managerIndex('api', '0.2.27') }).fetchImpl
  })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xm-site-split-write-'))
  await writeMirror(entries, { root })
  const newapi = await fs.readFile(path.join(root, 'newapi', 'public', 'cos-download-index', 'xingmang.json'), 'utf8')
  const sub2api = await fs.readFile(path.join(root, 'sub2api', 'public', 'cos-download-index', 'xingmang.json'), 'utf8')
  assert.equal(newapi, managerOf(entries, 'newapi').json)
  assert.equal(sub2api, managerOf(entries, 'sub2api').json)
  // Handing either site the other's manager index is refused before writing.
  const swapped = entries.map((item) =>
    item.product !== 'manager' ? item : { ...item, site: item.site === 'newapi' ? 'sub2api' : 'newapi' }
  )
  await assert.rejects(writeMirror(swapped, { root }), /内容无效|系统或版本无效|地址或校验信息无效/)
  await assert.rejects(saveMirrorState(swapped, { cacheDir: root }))
  // A cache file moved to the other site fails closed too.
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xm-site-split-cache-'))
  await saveMirrorState(entries, { cacheDir })
  await fs.copyFile(path.join(cacheDir, 'sub2api', 'manager.json'), path.join(cacheDir, 'newapi', 'manager.json'))
  await assert.rejects(readMirrorState({ cacheDir }))
})

test('the page accepts only what its own site may offer', async () => {
  const api = projectPublicIndex('manager', managerIndex('api', '0.2.27'), { source: 'api' })
  const after = projectPublicIndex('manager', managerIndex('xm', '0.2.27'))
  const before = projectPublicIndex('manager', managerIndex('xm', '0.2.26'))
  async function read(site, value) {
    return (await fetchCatalog('manager', { site, fetchImpl: async () => json(value) })).map((item) => item.url.replace(COS_ROOT + '/', ''))
  }
  assert.deepEqual(
    await read('sub2api', api),
    api.files.map((file) => file.key)
  )
  assert.deepEqual(
    await read('sub2api', before),
    before.files.map((file) => file.key)
  )
  await assert.rejects(read('sub2api', after))
  assert.deepEqual(
    await read('newapi', after),
    after.files.map((file) => file.key)
  )
  assert.deepEqual(
    await read(undefined, after),
    after.files.map((file) => file.key)
  )
  await assert.rejects(read('newapi', api))
  await assert.rejects(read(undefined, api))
  await assert.rejects(read('other', before))
  assert.throws(() => validateManagerIndex(api), /地址或校验信息无效/)
  assert.equal(validateManagerIndex(api, { site: 'sub2api' }).length, 2)
})
