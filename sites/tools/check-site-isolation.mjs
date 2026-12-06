// Guard: from 0.2.27 the two sites are completely separate (yoyo 2026-12-04).
// docs-new and docs-sub each serve their own manager set and account, so
// neither build may name the other's account, site or addresses, or send a
// reader there. Run after `npm run build`.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SITES = ['sub2api', 'newapi']
// Words only the other site's readers should see. Code ids such as 'sub2api'
// are not shown to readers and are not listed.
const FOREIGN_WORDS = Object.freeze({
  sub2api: Object.freeze(['星芒账号', '星芒站', '按量站']),
  newapi: Object.freeze(['历史账号', '历史站', '订阅站'])
})
// Pages only one site has. The Linux install page belongs to docs-new: only the
// 星芒站 set ships Linux. The other site's build must neither contain the page
// nor link to it from any rendered page. Script bundles are not checked: the
// shared download component carries the link but renders it on docs-new only.
const OWN_PAGES = Object.freeze({
  newapi: Object.freeze(['guide/manager-linux'])
})
const readSite = (root, id) => JSON.parse(fs.readFileSync(path.join(root, id, 'site.json'), 'utf8'))
function* files(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* files(file)
    else if (/\.(html|js|json|svg|txt|xml)$/.test(entry.name)) yield file
  }
}

// The other site's documentation hostname and account-site hostname come from
// its own site.json, so a moved domain is still caught.
export function foreignMarkers(id, sites) {
  if (!Object.hasOwn(FOREIGN_WORDS, id)) throw Error('Unknown site: ' + id)
  const hosts = Object.keys(sites)
    .filter((other) => other !== id)
    .flatMap((other) => [sites[other].domain, new URL(sites[other].site_url).hostname])
  return [...new Set([...FOREIGN_WORDS[id], ...hosts])]
}

export function checkIsolation(ids = SITES, root = ROOT) {
  const errors = [],
    sites = Object.fromEntries(ids.map((id) => [id, readSite(root, id)]))
  for (const id of ids) {
    const dist = path.join(root, id, '.vitepress', 'dist')
    if (!fs.existsSync(dist)) {
      errors.push(id + ': build output missing, run npm run build first')
      continue
    }
    const markers = foreignMarkers(id, sites)
    const foreignPages = ids.filter((other) => other !== id).flatMap((other) => OWN_PAGES[other] || [])
    for (const page of foreignPages)
      if (fs.existsSync(path.join(dist, page + '.html'))) errors.push(id + ': has the other site page ' + page)
    for (const file of files(dist)) {
      const text = fs.readFileSync(file, 'utf8'),
        name = path.relative(dist, file).replaceAll('\\', '/')
      for (const marker of markers) if (text.includes(marker)) errors.push(id + ': ' + name + ' mentions ' + marker)
      if (name.endsWith('.html'))
        for (const page of foreignPages) if (text.includes('/' + page)) errors.push(id + ': ' + name + ' links to ' + page)
    }
  }
  return errors
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = checkIsolation()
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exit(1)
  }
  console.log("PASS: neither site build mentions the other site's account, site or addresses.")
}
