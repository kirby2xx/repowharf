// Stand-in for api.github.com in tests. Search goes to the real API. Repository endpoints are built from a real clone.
import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const clone = process.env.FIXTURE_CLONE
const git = (...a) => execFileSync('git', ['-C', clone, ...a], { maxBuffer: 1 << 28 })
export const log = []
export const state = { latest: '16.1.0', badHash: false }
const SIZES = JSON.parse(process.env.FIXTURE_SIZES)
const D = { '16.1.0': '2024-07-03T10:00:00Z', '17.0.0': '2025-01-06T10:00:00Z' }
let ids = 100
const asset = (v, name) => ({ id: ids++, name, size: SIZES[name] ?? 1000, download_count: 120000, state: 'uploaded', url: 'https://api.github.com/x', browser_download_url: `https://github.com/ShareX/ShareX/releases/download/v${v}/${name}`, digest: state.badHash ? 'sha256:' + '0'.repeat(64) : null })
const release = (v) => ({ id: ids++, tag_name: `v${v}`, name: `ShareX ${v}`, body: '## What changed\n* See the [changelog](https://getsharex.com/changelog)', draft: false, prerelease: false, published_at: D[v], assets: [`ShareX-${v}-setup.exe`, `ShareX-${v}-portable.zip`, `checksums-${v}.txt`].map((n) => asset(v, n)) })
let real
const tiny = { id: 7, full_name: 'test-owner/hello-build', name: 'hello-build', owner: { login: 'test-owner', avatar_url: '' }, description: 'Build fixture', stargazers_count: 1, forks_count: 0, open_issues_count: 0, language: 'JavaScript', topics: [], created_at: new Date(Date.now() - 5 * 864e5).toISOString(), pushed_at: new Date().toISOString(), license: null, archived: false, private: false, homepage: null, default_branch: 'main', html_url: 'https://github.com/test-owner/hello-build' }

export const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = decodeURIComponent(u.pathname)
  log.push(req.method + ' ' + req.url)
  const json = (o, s = 200) => { const b = JSON.stringify(o); const etag = `"${b.length}-${state.latest}-${state.badHash}"`; if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end() } res.writeHead(s, { 'content-type': 'application/json', etag, 'x-ratelimit-limit': 60, 'x-ratelimit-remaining': 41, 'x-ratelimit-reset': 1900000000 }); res.end(b) }
  try {
    if (p.startsWith('/search/')) { const r = await fetch('https://api.github.com' + req.url, { headers: { 'User-Agent': 'hub-test' } }); res.writeHead(r.status, { 'content-type': 'application/json', 'x-ratelimit-resource': 'search' }); return res.end(await r.text()) }
    if (p === '/user') return req.headers.authorization === 'Bearer ghp_testtesttesttesttest1234' ? json({ login: 'tester', name: 'Test Person', avatar_url: '' }) : json({ message: 'Bad credentials' }, 401)
    if (p.startsWith('/user/starred')) return p === '/user/starred' ? json([tiny]) : (res.writeHead(req.method === 'GET' ? 404 : 204), res.end())
    if (p === '/graphql') { let b = ''; for await (const c of req) b += c; const q = JSON.parse(b).query; return json({ data: Object.fromEntries([...q.matchAll(/(r\d+): repository\(owner: "([^"]+)"/g)].map((m) => [m[1], { latestRelease: { releaseAssets: { nodes: [{ name: m[2] === 'rustdesk' ? 'rustdesk-1.4-x86_64.exe' : 'a.dmg' }] } } }])) }) }
    if (p === '/users/kirby2xx/repos' || p === '/user/repos') {
      const r = (name, x = {}) => ({ ...tiny, id: name.length + 500, name, full_name: `kirby2xx/${name}`, owner: { login: 'kirby2xx', avatar_url: '' }, html_url: `https://github.com/kirby2xx/${name}`, description: null, ...x })
      return json([r('repowharf'), r('Tandem'), r('slipway'), r('vault-player', { description: 'Vault Player updates' }), r('a-fork', { fork: true }), ...(p === '/user/repos' ? [r('TouchLink', { private: true })] : [])])
    }
    const dir = /^\/repos\/kirby2xx\/([\w-]+)\/contents\/(downloads?)$/.exec(p)
    if (dir) {
      if (dir[1] !== 'Tandem' || dir[2] !== 'download') return json({ message: 'Not Found' }, 404)
      return json([{ type: 'file', name: 'Tandem-2.1.0.exe', size: 9500160, sha: 'cfb178665ce02553fac63ded986eb05bfa59f8c1' }, { type: 'file', name: 'Tandem-Setup.exe', size: 3400927, sha: '7358c868282e77f268e39aec2e6bcfa6be7dafa3' }, { type: 'file', name: 'latest.json', size: 135, sha: 'a37aae24f1dae8bb43c2c9be5b58fb387ba9620b' }])
    }
    const own = /^\/repos\/kirby2xx\/([\w-]+)\/(readme|releases)$/.exec(p)
    if (own && own[2] === 'readme') { const x = await fetch(`https://raw.githubusercontent.com/kirby2xx/${own[1]}/main/README.md`); return json({ path: 'README.md', content: Buffer.from(await x.text()).toString('base64') }) }
    if (own) return json(own[1] === 'vault-player' ? [{ ...release('16.1.0'), tag_name: 'v1.18.0', name: 'Vault Player 1.18.0', assets: [asset('1', 'Vault-Player-Setup-1.18.0.exe')] }] : own[1] === 'Tandem' ? [{ ...release('16.1.0'), tag_name: 'Tandem', name: 'Tandem', assets: [asset('1', 'Tandem.Setup.exe')] }] : own[1] === 'repowharf' ? [{ ...release('17.0.0'), tag_name: 'v1.2.0', assets: [asset('1', 'Repowharf-Setup-1.2.0.exe')] }] : [])
    if (p === '/repos/test-owner/hello-build') return json(tiny)
    if (p.startsWith('/repos/test-owner/hello-build/zipball/')) return res.end(readFileSync(join(import.meta.dirname, 'hello.zip')))
    if (p.startsWith('/repos/test-owner/limited')) { res.writeHead(403, { 'x-ratelimit-limit': 60, 'x-ratelimit-remaining': 0, 'x-ratelimit-reset': Math.floor(Date.now() / 1000) + 600 }); return res.end('{"message":"API rate limit exceeded"}') }
    if (!/^\/repos\/ShareX\/ShareX/i.test(p)) return json({ message: 'Not Found' }, 404)
    const s = p.slice('/repos/ShareX/ShareX'.length)
    if (!s) { real ??= (await (await fetch('https://api.github.com/search/repositories?q=repo:ShareX/ShareX', { headers: { 'User-Agent': 'hub-test' } })).json()).items[0]; return json(real) }
    if (s === '/releases') return json(state.latest === '17.0.0' ? [release('17.0.0'), release('16.1.0')] : [release('16.1.0')])
    if (s === '/readme') return json({ path: 'README.md', content: Buffer.from(readFileSync(join(clone, 'README.md'), 'utf8') + (process.env.FIXTURE_IMAGE ? `\n\n![Screenshot](${process.env.FIXTURE_IMAGE})\n` : '')).toString('base64') })
    if (s === '/branches') return json([{ name: 'develop' }, { name: 'master' }])
    if (s === '/tags') return json([{ name: 'v17.0.0' }, { name: 'v16.1.0' }])
    if (s.startsWith('/git/trees/')) return json({ truncated: false, tree: git('ls-tree', '-r', '-t', '-l', 'HEAD').toString().trim().split('\n').map((l) => { const [m, path] = l.split('\t'), [, type, , size] = m.split(/\s+/); return { path, type, size: +size || 0 } }) })
    if (s.startsWith('/contents/')) return res.end(git('show', 'HEAD:' + s.slice(10)))
    if (s.startsWith('/zipball/')) return res.end(git('archive', '--format=zip', '--prefix=ShareX-abc/', 'HEAD'))
    json({ message: 'Not Found' }, 404)
  } catch (e) { console.error(e); res.writeHead(500); res.end('{}') }
})
