import { app, net } from 'electron'
import { db, getSecret, getSettings } from './db'
import { emit, UserError } from './bus'
import { classify } from '../shared/assets'
import type {
  FileContent, RateLimit, Readme, Release, RepoSummary, SearchQuery, SearchResult, Tree
} from '../shared/types'

/* The override exists for the automated tests and is ignored in the packaged app. */
export const API = (!app.isPackaged && process.env.HUB_TEST_API) || 'https://api.github.com'
const UA = `Repowharf/${app.getVersion()}`
const MIN = 60_000

export let rate: RateLimit | null = null

export function checkRepo(repo: string): string {
  if (typeof repo !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(repo) || /\/\.{1,2}$/.test(repo))
    throw new UserError('That is not a valid GitHub repository name.')
  return repo
}
const encPath = (p: string) => p.split('/').map(encodeURIComponent).join('/')

export function headers(accept = 'application/vnd.github+json', token = getSecret('github')): Record<string, string> {
  return {
    Accept: accept, 'User-Agent': UA, 'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  }
}

function readRate(r: Response): void {
  if ((r.headers.get('x-ratelimit-resource') ?? 'core') !== 'core' || !r.headers.has('x-ratelimit-limit')) return
  rate = {
    limit: Number(r.headers.get('x-ratelimit-limit')), remaining: Number(r.headers.get('x-ratelimit-remaining')),
    reset: Number(r.headers.get('x-ratelimit-reset')) * 1000
  }
  emit('state', { rate })
}

async function fail(r: Response): Promise<never> {
  const body = await r.text().catch(() => '')
  let msg = ''
  try { msg = JSON.parse(body).message ?? '' } catch { /* not JSON */ }
  if (r.status === 429 || (r.status === 403 && (r.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(msg)))) {
    const reset = Number(r.headers.get('x-ratelimit-reset')) * 1000
    const mins = reset > Date.now() ? Math.ceil((reset - Date.now()) / MIN) : 1
    throw new UserError(
      `GitHub's request limit is used up. It resets in ${mins} min.${getSecret('github') ? '' : ' Signing in raises it from 60 to 5,000 requests an hour.'}`, 'rate')
  }
  if (r.status === 401) throw new UserError('GitHub rejected the saved sign-in. Sign in again in Settings.', 'auth')
  if (r.status === 404) throw new UserError('GitHub could not find that. It may be private, renamed or deleted.', 'missing')
  throw new UserError(`GitHub answered ${r.status}${msg ? `: ${msg}` : ''}.`)
}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    const r = await net.fetch(path.startsWith('http') ? path : API + path, init)
    readRate(r)
    return r
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new UserError("Can't reach GitHub. Check your internet connection.", 'offline')
  }
}

/** Cached GET. Fresh entries skip the network, old ones are revalidated by ETag, and a failure falls back to the old copy. */
async function get<T>(path: string, ttl: number, accept?: string): Promise<T> {
  const key = `${getSecret('github') ? 'auth' : 'anon'}|${accept ?? ''}|${path}`
  const old = db.prepare('SELECT etag, body, fetched_at FROM http_cache WHERE key = ?').get(key) as
    { etag: string | null; body: string; fetched_at: number } | undefined
  const parse = (s: string) => (accept?.includes('raw') ? s : JSON.parse(s)) as T
  if (old && Date.now() - old.fetched_at < ttl) return parse(old.body)
  try {
    const r = await call(path, { headers: { ...headers(accept), ...(old?.etag ? { 'If-None-Match': old.etag } : {}) } })
    if (r.status === 304 && old) {
      db.prepare('UPDATE http_cache SET fetched_at = ? WHERE key = ?').run(Date.now(), key)
      return parse(old.body)
    }
    if (!r.ok) return await fail(r)
    const body = await r.text()
    db.prepare('INSERT INTO http_cache VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET etag = excluded.etag, body = excluded.body, fetched_at = excluded.fetched_at')
      .run(key, r.headers.get('etag'), body, Date.now())
    return parse(body)
  } catch (e) {
    if (old && e instanceof UserError && (e.code === 'rate' || e.code === 'offline')) return parse(old.body)
    throw e
  }
}
export function clearCache(): void { db.exec('DELETE FROM http_cache') }

/* eslint-disable @typescript-eslint/no-explicit-any */
export const toRepo = (r: any): RepoSummary => ({
  id: r.id, fullName: r.full_name, owner: r.owner.login, name: r.name, description: r.description ?? '',
  stars: r.stargazers_count, forks: r.forks_count, openIssues: r.open_issues_count, language: r.language,
  topics: r.topics ?? [], avatarUrl: r.owner.avatar_url, pushedAt: r.pushed_at,
  license: r.license && r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : r.license ? 'Custom licence' : null,
  createdAt: r.created_at, archived: !!r.archived, private: !!r.private, homepage: r.homepage || null, defaultBranch: r.default_branch, htmlUrl: r.html_url
})

export function toRelease(r: any): Release {
  const s = getSettings()
  const assets = (r.assets as any[]).filter((a) => a.state === 'uploaded').map((a) => ({
    id: a.id, name: a.name, size: a.size, downloads: a.download_count, url: a.browser_download_url, apiUrl: a.url,
    sha256: typeof a.digest === 'string' && a.digest.startsWith('sha256:') ? a.digest.slice(7).toLowerCase() : null,
    ...classify(a.name, process.arch, s.preferredAsset)
  })).sort((a, b) => b.score - a.score)
  return {
    id: r.id, tag: r.tag_name, name: r.name || r.tag_name, body: r.body ?? '', prerelease: r.prerelease,
    publishedAt: r.published_at ?? r.created_at, assets, recommendedId: assets[0]?.windows ? assets[0].id : null
  }
}

export async function search(q: SearchQuery): Promise<SearchResult> {
  const parts = [q.text.trim()]
  if (q.language) parts.push(`language:"${q.language.replace(/"/g, '')}"`)
  if (q.topic) parts.push(...q.topic.split(' ').map((t) => (t.includes(':') ? t : `topic:${t}`)))
  const text = parts.filter(Boolean).join(' ')
  if (!text) return { total: 0, items: [] }
  const p = new URLSearchParams({ q: text, per_page: '24', page: String(Math.max(1, q.page | 0)) })
  if (q.sort !== 'best') { p.set('sort', q.sort); p.set('order', 'desc') }
  const r = await get<any>(`/search/repositories?${p}`, 30 * MIN)
  // GitHub serves at most the first 1,000 matches.
  return { total: r.total_count, items: r.items.map(toRepo) }
}

export const repo = async (name: string) => toRepo(await get<any>(`/repos/${checkRepo(name)}`, 10 * MIN))

export async function releases(name: string, ttl = 10 * MIN): Promise<Release[]> {
  const r = await get<any[]>(`/repos/${checkRepo(name)}/releases?per_page=30`, ttl)
  return r.filter((x) => !x.draft).map(toRelease)
}

export async function readme(name: string): Promise<Readme | null> {
  try {
    const r = await get<any>(`/repos/${checkRepo(name)}/readme`, 30 * MIN)
    return { path: r.path, text: Buffer.from(r.content, 'base64').toString('utf8') }
  } catch (e) {
    if (e instanceof UserError && e.code === 'missing') return null
    throw e
  }
}

export async function refs(name: string) {
  const base = `/repos/${checkRepo(name)}`
  const [b, t] = await Promise.all([get<any[]>(`${base}/branches?per_page=100`, 10 * MIN), get<any[]>(`${base}/tags?per_page=100`, 10 * MIN)])
  return { branches: b.map((x) => x.name as string), tags: t.map((x) => x.name as string) }
}

export async function tree(name: string, ref: string): Promise<Tree> {
  const r = await get<any>(`/repos/${checkRepo(name)}/git/trees/${encodeURIComponent(ref)}?recursive=1`, 10 * MIN)
  return {
    ref, truncated: !!r.truncated,
    entries: r.tree.filter((e: any) => e.type !== 'commit').map((e: any) => ({ path: e.path, type: e.type === 'tree' ? 'dir' : 'file', size: e.size ?? 0 }))
  }
}

const IMAGE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', svg: 'image/svg+xml', bmp: 'image/bmp' }
export async function file(name: string, ref: string, path: string): Promise<FileContent> {
  const r = await call(`/repos/${checkRepo(name)}/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`, { headers: headers('application/vnd.github.raw+json') })
  if (!r.ok) return fail(r)
  const buf = Buffer.from(await r.arrayBuffer())
  const mime = IMAGE[path.split('.').pop()!.toLowerCase()]
  if (mime && buf.length < 8e6) return { path, size: buf.length, kind: 'image', dataUrl: `data:${mime};base64,${buf.toString('base64')}` }
  if (buf.subarray(0, 8000).includes(0)) return { path, size: buf.length, kind: 'binary' }
  if (buf.length > 1.5e6) return { path, size: buf.length, kind: 'large' }
  return { path, size: buf.length, kind: 'text', text: buf.toString('utf8') }
}

/** Which of these repositories ship a Windows build in their latest release. One GraphQL request, which needs a sign-in. */
export async function windowsReady(repos: string[]): Promise<Record<string, boolean>> {
  if (!getSecret('github') || !repos.length) return {}
  const list = repos.slice(0, 50).map(checkRepo)
  const query = `query { ${list.map((r, i) => {
    const [o, n] = r.split('/')
    return `r${i}: repository(owner: ${JSON.stringify(o)}, name: ${JSON.stringify(n)}) { latestRelease { releaseAssets(first: 60) { nodes { name } } } }`
  }).join(' ')} }`
  const r = await call('/graphql', { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) })
  if (!r.ok) return fail(r)
  const data = ((await r.json()) as any).data ?? {}
  return Object.fromEntries(list.map((name, i) => [name,
    (data[`r${i}`]?.latestRelease?.releaseAssets?.nodes ?? []).some((a: any) => classify(a.name, process.arch, 'installer').windows)]))
}

export async function mine(kind: 'starred' | 'owned'): Promise<RepoSummary[]> {
  const path = kind === 'starred' ? '/user/starred?per_page=60' : '/user/repos?per_page=60&sort=pushed&affiliation=owner'
  return (await get<any[]>(path, 2 * MIN)).map(toRepo)
}
/** Files in one folder of a repository, or none when it has no such folder. Asked again only after a push. */
export async function folder(name: string, dir: string, ref: string, pushedAt: string): Promise<{ name: string; size: number; sha: string }[]> {
  const path = `/repos/${checkRepo(name)}/contents/${encPath(dir)}?ref=${encodeURIComponent(ref)}&pushed=${encodeURIComponent(pushedAt)}`
  try {
    const r = await get<any>(path, 24 * 60 * MIN)
    return Array.isArray(r) ? r.filter((f) => f.type === 'file').map((f) => ({ name: f.name, size: f.size, sha: f.sha })) : []
  } catch (e) {
    if (!(e instanceof UserError && e.code === 'missing')) throw e
    // Remember "no such folder" too, so it isn't asked about on every check.
    db.prepare('INSERT INTO http_cache VALUES (?, NULL, ?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at')
      .run(`${getSecret('github') ? 'auth' : 'anon'}||${path}`, '[]', Date.now())
    return []
  }
}
export const rawFile = (name: string, path: string, ref: string) => `${API}/repos/${checkRepo(name)}/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`

/** Someone's own repositories, without forks. `asOwner` uses the signed-in account, which also returns private ones. */
export async function ownedBy(login: string, asOwner: boolean, ttl = 10 * MIN): Promise<RepoSummary[]> {
  const path = asOwner ? '/user/repos?per_page=100&sort=pushed&affiliation=owner' : `/users/${encodeURIComponent(login)}/repos?per_page=100&sort=pushed&type=owner`
  return (await get<any[]>(path, ttl)).filter((r) => !r.fork).map(toRepo)
}
export async function isStarred(name: string): Promise<boolean> {
  if (!getSecret('github')) return false
  const r = await call(`/user/starred/${checkRepo(name)}`, { headers: headers() })
  return r.status === 204
}
export async function setStarred(name: string, on: boolean): Promise<void> {
  const r = await call(`/user/starred/${checkRepo(name)}`, { method: on ? 'PUT' : 'DELETE', headers: headers() })
  if (r.status === 403 || r.status === 404) throw new UserError('This sign-in is not allowed to star repositories.')
  if (!r.ok) await fail(r)
  db.prepare("DELETE FROM http_cache WHERE key LIKE '%/user/starred%'").run()
}

export async function whoAmI(token: string) {
  const r = await call('/user', { headers: headers(undefined, token) })
  if (r.status === 401) throw new UserError('GitHub did not accept that token. Check that it is complete and has not expired.')
  if (!r.ok) await fail(r)
  const u = (await r.json()) as any
  return { login: u.login as string, name: u.name as string | null, avatarUrl: u.avatar_url as string }
}
