import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  INDEX_ROUTES,
  MANAGER_SPLIT_VERSION,
  compareManagerVersions,
  loadCatalogIndex,
  projectPublicIndex,
  catalogFailureDiagnostics
} from './catalog.mjs'
import { loadWithdrawalStatus, selectManagerDownloads, withdrawalFailureDiagnostics } from './withdrawal.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CACHE = path.join(ROOT, '.cos-index-cache')
// Each site gets its own copy of the three indexes. The Codex and Claude ones
// are the same for both; the manager one is not (see managerSourceFor).
export const MIRROR_SITES = Object.freeze(['newapi', 'sub2api'])
const EMPTY_INDEXES = {
  manager: { schemaVersion: 1, product: 'xingmang-ai-manager', files: [] },
  chatgpt: { schemaVersion: 1, product: 'chatgpt', platforms: {} },
  claude: { schemaVersion: 1, product: 'claude-desktop', files: [] }
}

function hasInstallers(product, value, site) {
  const projected = projectPublicIndex(product, value, { site })
  return product === 'chatgpt' ? Object.keys(projected.platforms).length > 0 : projected.files.length > 0
}

// docs-new offers the 星芒站 set. docs-sub offers the 历史站 set once its index
// exists; before the first release that ships it, docs-sub keeps offering the
// 星芒站 index only while that index is older than the split (those builds log
// in to history accounts too). A 星芒站 index at or past the split is never
// offered on docs-sub: with no 历史站 index yet the site has nothing to offer,
// and a previously published docs-sub index then keeps its last deployment.
function managerSourceFor(site, sources) {
  if (site === 'newapi') return { source: 'xm', value: sources.xm, status: sources.status }
  if (sources.api !== null) return { source: 'api', value: sources.api, status: sources.apiStatus }
  const preSplit =
    sources.xm !== null && sources.xm.files.length > 0 && compareManagerVersions(sources.xm.version, MANAGER_SPLIT_VERSION) < 0
  return { source: 'xm', value: preSplit ? sources.xm : null, status: sources.status }
}

export async function prepareMirror({ fetchImpl = fetch, signal, previousIndexes = {}, chatgptBaseline = null } = {}) {
  const baseline = chatgptBaseline === null ? null : projectPublicIndex('chatgpt', chatgptBaseline)
  if (baseline && !hasInstallers('chatgpt', baseline)) throw Error('已核验备用清单缺少安装包')
  const products = Object.keys(INDEX_ROUTES)
  // An unreadable withdrawal list fails the whole run like an unreadable index:
  // the sites keep their last deployment rather than re-offer a withdrawn build.
  const [status, managerApi, values] = await Promise.all([
    loadWithdrawalStatus({ fetchImpl, signal }),
    loadCatalogIndex('manager', { fetchImpl, signal, upstream: true, source: 'api' }),
    Promise.all(products.map((product) => loadCatalogIndex(product, { fetchImpl, signal, upstream: true })))
  ])
  // The 历史站 set's own withdrawal list exists from the release that first
  // ships it, so it is read, as strictly as the other one, once its index does.
  const apiStatus = managerApi === null ? null : await loadWithdrawalStatus({ fetchImpl, signal, source: 'api' })
  const sources = { xm: values[products.indexOf('manager')], api: managerApi, status, apiStatus }
  const results = MIRROR_SITES.flatMap((site) =>
    products.map((product, index) => {
      const previous = Object.hasOwn(previousIndexes, site) ? previousIndexes[site] : {}
      const manager = product === 'manager' ? managerSourceFor(site, sources) : null
      const value = manager ? manager.value : values[index]
      const fallback = product === 'chatgpt' ? baseline : null
      const previouslyBaseline =
        fallback !== null &&
        Object.hasOwn(previous, product) &&
        JSON.stringify(projectPublicIndex(product, previous[product], { site })) === JSON.stringify(fallback)
      if (value === null && Object.hasOwn(previous, product) && hasInstallers(product, previous[product], site)) {
        // Reusing this exact baseline is safe; a different published catalog may
        // contain newer or additional packages and must never be replaced by it.
        if (!previouslyBaseline) throw Error('已发布清单暂时缺失，保留现有镜像')
      }
      // The first source publication arrives one platform at a time. Keep an
      // already published baseline intact until the source covers its platforms;
      // an explicitly empty source still clears it, and later catalogs stand alone.
      const awaitingPlatforms =
        previouslyBaseline &&
        value !== null &&
        hasInstallers(product, value) &&
        Object.keys(fallback.platforms).some((id) => !Object.hasOwn(value.platforms, id))
      const resolved = value === null || awaitingPlatforms ? fallback : value
      const selection = manager && resolved !== null ? selectManagerDownloads(resolved, manager.status, { source: manager.source }) : null
      const projected = projectPublicIndex(product, resolved === null ? EMPTY_INDEXES[product] : selection ? selection.index : resolved, {
        site
      })
      const json = JSON.stringify(projected, null, 2) + '\n'
      if (Buffer.byteLength(json) > 256 * 1024) throw Error('公开安装包清单过大')
      return {
        site,
        product,
        route: INDEX_ROUTES[product],
        pending: resolved === null,
        verifiedBaseline: (value === null && fallback !== null) || awaitingPlatforms,
        ...(manager ? { source: manager.source, withdrawal: selection ? selection.withdrawal : [] } : {}),
        json
      }
    })
  )
  return results
}

export async function readMirrorState({ cacheDir = CACHE } = {}) {
  const indexes = {}
  for (const site of MIRROR_SITES)
    for (const product of Object.keys(INDEX_ROUTES)) {
      const target = path.join(cacheDir, site, product + '.json')
      try {
        const stat = await fs.lstat(target)
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 256 * 1024) throw Error('镜像历史清单无效')
        const text = await fs.readFile(target, 'utf8')
        if (Buffer.byteLength(text) > 256 * 1024) throw Error('镜像历史清单过大')
        const value = JSON.parse(text)
        indexes[site] ??= {}
        indexes[site][product] = projectPublicIndex(product, value, { site })
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
  return indexes
}

export async function saveMirrorState(entries, { cacheDir = CACHE } = {}) {
  validateEntries(entries)
  for (const entry of entries) {
    await fs.mkdir(path.join(cacheDir, entry.site), { recursive: true })
    await fs.writeFile(path.join(cacheDir, entry.site, entry.product + '.json'), entry.json, 'utf8')
  }
}

// Every site gets exactly one entry per product, and each entry must project
// unchanged under its own site's rules: docs-new can never be handed a 历史站
// package, nor docs-sub a 星芒站 build from the split on.
function validateEntries(entries) {
  const products = Object.keys(INDEX_ROUTES)
  if (!Array.isArray(entries) || entries.length !== MIRROR_SITES.length * products.length) throw Error('安装包镜像清单不完整')
  const seen = new Set()
  for (const entry of entries) {
    if (
      !entry ||
      !MIRROR_SITES.includes(entry.site) ||
      !Object.hasOwn(INDEX_ROUTES, entry.product) ||
      seen.has(entry.site + '/' + entry.product) ||
      entry.route !== INDEX_ROUTES[entry.product] ||
      typeof entry.json !== 'string'
    )
      throw Error('安装包镜像路径无效')
    const value = JSON.parse(entry.json)
    const projected = JSON.stringify(projectPublicIndex(entry.product, value, { site: entry.site }), null, 2) + '\n'
    if (projected !== entry.json || Buffer.byteLength(entry.json) > 256 * 1024) throw Error('安装包镜像内容无效')
    seen.add(entry.site + '/' + entry.product)
  }
}

export async function writeMirror(entries, { root = ROOT } = {}) {
  validateEntries(entries)
  for (const entry of entries) {
    const target = path.join(root, entry.site, 'public', entry.route)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, entry.json, 'utf8')
  }
}

async function main() {
  const previousIndexes = await readMirrorState()
  const chatgptBaseline = JSON.parse(await fs.readFile(new URL('./chatgpt-verified-baseline.json', import.meta.url), 'utf8'))
  const entries = await prepareMirror({ previousIndexes, chatgptBaseline })
  await writeMirror(entries)
  await saveMirrorState(entries)
  console.log(
    JSON.stringify({
      mirrored: entries.map(({ site, product, pending, verifiedBaseline, source, withdrawal }) => ({
        site,
        product,
        pending,
        verifiedBaseline,
        ...(source ? { source } : {}),
        ...(withdrawal ? { withdrawal } : {})
      }))
    })
  )
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(
      JSON.stringify({ error: '安装包镜像准备失败', ...(withdrawalFailureDiagnostics(error) || catalogFailureDiagnostics(error)) })
    )
    process.exitCode = 1
  })
}
