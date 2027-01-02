import { app, net, Notification, shell } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, open, rename } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { db, getSettings } from './db'
import { askChoice, emit, message, UserError } from './bus'
import { developerApps } from './developer'
import { start } from './downloads'
import { headers, releases, rawFile, folder as listFolder } from './github'
import { gitBlob, inside, installerTech, removeDir, segment } from './files'
import { copies, forget, type Copy } from './installed'
import { addVersion, appFolder, list as library } from './library'
import { capture, isWindows, runInstaller, sys } from './proc'
import { checkSelf, downloadSelf, selfUpdate } from './self'
import { classify, looksLikeInstaller } from '../shared/assets'
import { DEVELOPER, isSelf, title } from '../shared/config'
import { newer, stampedVersion, versionIn } from '../shared/version'
import type { Fleet, FleetApp, FleetFile, RepoSummary } from '../shared/types'

/* The developer's own apps, kept up to date in one place. Each project's newest installer can be in its
   releases or in a "download" folder in its code, and the higher version wins. Nothing installs without an approval. */

let state: Fleet = { apps: [], checking: false, checkedAt: null, error: null }
export const fleet = () => state
function set(p: Partial<Fleet>): void { state = { ...state, ...p }; emit('state', { fleet: state }) }
const patch = (repo: string, p: Partial<FleetApp>) => set({ apps: state.apps.map((a) => (a.repo.fullName === repo ? { ...a, ...p } : a)) })
function remember(): void {
  const apps = state.apps.map((a) => ({ ...a, step: null, progress: 0, error: null, done: null, open: false }))
  db.prepare("INSERT INTO settings VALUES ('fleet', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ apps, checkedAt: state.checkedAt }))
}
export function restoreFleet(): void {
  const r = db.prepare("SELECT value FROM settings WHERE key = 'fleet'").get() as { value: string } | undefined
  if (r) try { state = { ...state, ...JSON.parse(r.value) } } catch { /* written by another version */ }
}

/* ---------- newest version of each app ---------- */
const peeked = new Map<string, string | null>()
/** Read the version stamped in an installer from its first part, without downloading all of it. */
async function peek(url: string, key: string): Promise<string | null> {
  if (peeked.has(key)) return peeked.get(key)!
  try {
    const r = await net.fetch(url, { headers: { Range: 'bytes=0-1572863' } })
    if (!r.ok || !r.body) return null
    const parts: Uint8Array[] = []
    let n = 0
    const reader = r.body.getReader()
    while (n < 1572864) { const c = await reader.read(); if (c.done) break; parts.push(c.value); n += c.value.length }
    void reader.cancel().catch(() => {})
    const v = stampedVersion(Buffer.concat(parts))
    peeked.set(key, v)
    return v
  } catch { return null }
}

const installer = (name: string) => { const c = classify(name, process.arch, 'installer'); return (c.kind === 'msi' || (c.kind === 'exe' && looksLikeInstaller(name))) && c.windows ? c.score : 0 }
const best = <T extends { name: string }>(files: T[]) => files.filter((f) => installer(f.name)).sort((a, b) => installer(b.name) - installer(a.name))[0] as T | undefined

async function newestOf(r: RepoSummary, fresh: boolean): Promise<FleetFile | null> {
  const found: FleetFile[] = [], rel = (await releases(r.fullName, fresh ? 0 : undefined)).filter((x) => !x.prerelease)
  for (const x of rel) {
    const a = best(x.assets)
    if (!a) continue
    const version = versionIn(x.tag) ?? versionIn(x.name) ?? versionIn(a.name) ?? (r.private ? null : await peek(a.url, `release:${a.id}`))
    found.push({ version, name: a.name, size: a.size, url: a.url, apiUrl: a.apiUrl, sha256: a.sha256, blob: null, publishedAt: x.publishedAt, notes: x.body })
  }
  for (const dir of ['download', 'downloads']) {
    const f = best(await listFolder(r.fullName, dir, r.defaultBranch, r.pushedAt))
    if (!f) continue
    const path = `${dir}/${encodeURIComponent(f.name)}`, url = `https://github.com/${r.fullName}/raw/${encodeURIComponent(r.defaultBranch)}/${path}`
    const version = (r.private ? null : await peek(url, f.sha)) ?? versionIn(f.name)
    const same = rel.find((x) => version && versionIn(x.tag) === version)
    found.push({ version, name: f.name, size: f.size, url, apiUrl: rawFile(r.fullName, `${dir}/${f.name}`, r.defaultBranch), sha256: null, blob: f.sha, publishedAt: r.pushedAt, notes: same?.body ?? '' })
  }
  return found.reduce<FleetFile | null>((a, b) => (!a || (b.version && (!a.version || newer(b.version, a.version))) ? b : a), null)
}

/* ---------- this PC ---------- */
interface Proc { id: number; window: boolean; path: string }
export async function processes(): Promise<Proc[]> {
  if (!isWindows || !existsSync(sys.powershell)) return []
  const out = await capture(sys.powershell, ['-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Process | Where-Object { $_.Path } | ForEach-Object { "$($_.Id)|$([int64]$_.MainWindowHandle)|$($_.Path)" }'])
  return (out ?? '').split(/\r?\n/).map((l) => l.split('|')).filter((p) => p.length === 3).map(([id, w, path]) => ({ id: Number(id), window: w !== '0', path }))
}
/** Only the app's own folder counts. When Windows doesn't say what that is, only its exact program does. */
const belongs = (p: Proc, c: Copy) => (c.registered && c.dir ? inside(c.dir, p.path) : p.path.toLowerCase() === c.exe?.toLowerCase())

async function here(repos: RepoSummary[]): Promise<{ found: Record<string, Copy>; procs: Proc[] }> {
  forget()
  const [found, procs] = await Promise.all([copies(repos), processes()])
  return { found, procs }
}
function describe(r: RepoSummary, file: FleetFile | null, c: Copy | undefined, procs: Proc[], old?: FleetApp): FleetApp {
  const self = isSelf(r.fullName), have = self ? app.getVersion() : c?.sure ? c.version : null, on = self || !!c?.sure
  return {
    repo: r, file, self, here: on, have, exe: self ? null : c?.exe ?? null, admin: !!c?.admin,
    update: !self && on && !!have && !!file?.version && newer(file.version, have),
    open: !self && !!c && procs.some((p) => belongs(p, c)),
    step: old?.step ?? null, progress: old?.progress ?? 0, error: old?.error ?? null, done: old?.done && old.done === have ? old.done : null
  }
}
/** Look at the PC again, without asking GitHub anything. */
export async function look(): Promise<void> {
  if (!state.apps.length || queue.length || working) return
  const { found, procs } = await here(state.apps.map((a) => a.repo))
  if (queue.length || working) return
  set({ apps: state.apps.map((a) => describe(a.repo, a.file, found[a.repo.fullName], procs, a)) })
  syncLibrary()
}

let running: Promise<void> | null = null
export function checkFleet(fresh = true): Promise<void> {
  if (working || queue.length) return Promise.resolve()
  return (running ??= (async () => {
    set({ checking: true, error: null })
    try {
      const repos = await developerApps(fresh)
      const { found, procs } = await here(repos)
      let failure: unknown = null
      const apps: FleetApp[] = []
      for (const r of repos) {
        const old = state.apps.find((a) => a.repo.fullName === r.fullName)
        let file = old?.file ?? null, error: string | null = null
        if (!failure) try { file = await newestOf(r, fresh) } catch (e) {
          if (e instanceof UserError && ['rate', 'offline', 'auth'].includes(e.code ?? '')) failure = e
          else error = message(e)
        }
        apps.push({ ...describe(r, file, found[r.fullName], procs, old), error })
      }
      set({ apps, checkedAt: failure ? state.checkedAt : new Date().toISOString(), error: failure ? message(failure) : null })
      remember()
      syncLibrary()
      void checkSelf(true)
    } catch (e) { set({ error: message(e) }) } finally { running = null; set({ checking: false }) }
  })())
}
/** Check when the tab opens, unless that was done a moment ago. */
export async function openFleet(): Promise<void> {
  if (!state.checkedAt || Date.now() - Date.parse(state.checkedAt) > 10 * 60_000) return checkFleet(false)
  return look()
}

/** Library entries for these apps follow what is really installed, including updates the apps did by themselves. */
function syncLibrary(): void {
  for (const a of state.apps) {
    const l = library().find((x) => x.repo.toLowerCase() === a.repo.fullName.toLowerCase())
    if (!l) continue
    db.prepare('UPDATE apps SET latest_tag = ?, latest_published_at = ?, checked_at = ? WHERE id = ?')
      .run(a.update ? `v${a.file!.version}` : null, a.update ? new Date().toISOString() : null, state.checkedAt, l.id)
  }
  emit('state', { library: library() })
}

/* ---------- updating ---------- */
const queue: string[] = []
let working = false

export async function updateFleet(repos: string[]): Promise<void> {
  if (running) throw new UserError('Still checking GitHub. Try again in a moment.')
  await look()
  const wanted = state.apps.filter((a) => repos.includes(a.repo.fullName) && a.update && !a.step)
  const withSelf = repos.some(isSelf) && selfUpdate().status === 'available'
  if (!wanted.length) { if (withSelf) await downloadSelf(); return }
  const opened = wanted.filter((a) => a.open), names = (l: FleetApp[]) => new Intl.ListFormat('en').format(l.map((a) => title(a.repo.name)))
  const choice = await askChoice({
    kind: 'install', title: wanted.length === 1 ? `Update ${title(wanted[0].repo.name)}?` : `Update ${wanted.length} apps?`, confirm: wanted.length === 1 ? 'Update' : 'Update all',
    body: opened.length ? `${names(opened)} will close and reopen. Save anything you're working on there first.` : `Each installer comes from github.com/${DEVELOPER} and is checked against GitHub before it runs.`,
    facts: wanted.map((a) => ({ label: title(a.repo.name), value: `${a.have} to ${a.file!.version}${a.open ? ', open now' : ''}${a.admin ? ', Windows will ask for permission' : ''}` })),
    alt: opened.length && opened.length < wanted.length ? 'Skip open apps' : undefined
  })
  if (choice === 'no') return
  for (const a of choice === 'alt' ? wanted.filter((x) => !x.open) : wanted) {
    if (queue.includes(a.repo.fullName)) continue
    queue.push(a.repo.fullName)
    patch(a.repo.fullName, { step: 'queued', progress: 0, error: null, done: null })
  }
  void work(withSelf)
}

async function work(thenSelf: boolean): Promise<void> {
  if (working) return
  working = true
  let done = 0
  try {
    for (let repo = queue[0]; repo; queue.shift(), repo = queue[0]) {
      const a = state.apps.find((x) => x.repo.fullName === repo)
      if (!a?.file) continue
      try { await updateOne(a, a.file); done++ } catch (e) { patch(repo, { step: null, progress: 0, error: message(e) }) }
    }
  } finally { working = false; remember(); syncLibrary() }
  if (done) emit('toast', { tone: 'good', text: done === 1 ? '1 app updated.' : `${done} apps updated.` })
  await look().catch(() => {})
  if (thenSelf) await downloadSelf().catch((e) => emit('toast', { tone: 'bad', text: message(e) }))
}

async function fetchTo(a: FleetApp, f: FleetFile, to: string): Promise<void> {
  const stopped = 'The download was interrupted. Check your internet connection and try again.'
  let r: Response
  try { r = a.repo.private ? await net.fetch(f.apiUrl, { headers: headers(f.blob ? 'application/vnd.github.raw+json' : 'application/octet-stream') }) : await net.fetch(f.url) } catch { throw new UserError(stopped) }
  if (!r.ok || !r.body) throw new UserError(r.status === 404 ? 'That version is no longer on GitHub. Check again.' : `GitHub answered ${r.status}.`)
  const sha = createHash('sha256'), blob = gitBlob(f.size), out = await open(to, 'w')
  let got = 0, last = 0
  try {
    const reader = r.body.getReader()
    for (;;) {
      const c = await reader.read().catch(() => { throw new UserError(stopped) })
      if (c.done) break
      await out.writeFile(c.value)
      sha.update(c.value); blob.update(c.value); got += c.value.length
      if (Date.now() - last > 250) { last = Date.now(); patch(a.repo.fullName, { progress: Math.min(1, got / f.size) }) }
    }
  } finally { await out.close() }
  if ((f.sha256 && sha.digest('hex') !== f.sha256) || (f.blob && blob.digest('hex') !== f.blob) || got !== f.size)
    throw new UserError('The file didn’t match the one on GitHub, so it was not used. Check again, then retry.')
}

/** Ask an app to close. One that only hides in the tray is ended, but a window that stays open may be asking to save. */
async function close(c: Copy, name: string): Promise<void> {
  const mine = async () => (await processes()).filter((p) => belongs(p, c))
  let left = await mine()
  for (const p of left) await capture(sys.taskkill, ['/PID', String(p.id)])
  for (let i = 0; i < 14 && left.length; i++) { await new Promise((r) => setTimeout(r, 600)); left = await mine() }
  if (!left.length) return
  if (left.some((p) => p.window)) throw new UserError(`${name} is still open. Close every ${name} window and try again.`)
  for (const p of left) await capture(sys.taskkill, ['/PID', String(p.id), '/T', '/F'])
  await new Promise((r) => setTimeout(r, 800))
  if ((await mine()).length) throw new UserError(`${name} couldn't be closed. Close it yourself, then try again.`)
}

async function updateOne(a: FleetApp, f: FleetFile): Promise<void> {
  const repo = a.repo.fullName, name = title(a.repo.name), temp = join(app.getPath('userData'), 'updates', randomUUID()), file = join(temp, segment(f.name))
  patch(repo, { step: 'downloading', progress: 0 })
  await mkdir(temp, { recursive: true })
  let reopen: string | null = null
  try {
    await fetchTo(a, f, file)
    patch(repo, { step: 'installing', progress: 1 })
    const { found, procs } = await here([a.repo]), c = found[repo]
    if (!c?.sure) throw new UserError(`${name} isn't on this PC any more.`)
    if (procs.some((p) => belongs(p, c))) { reopen = c.exe; await close(c, name) }
    const msi = /\.msi$/i.test(file), tech = msi ? null : await installerTech(file), dir = c.registered ? c.dir : ''
    // Installed over the copy that is already there, so it keeps its folder and settings.
    const args = msi ? `/i "${file}" /passive /norestart` : tech === 'nsis' ? `/S${dir ? ` /D=${dir}` : ''}`
      : tech === 'inno' ? `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART${dir ? ` /DIR="${dir}"` : ''}` : ''
    const code = await runInstaller(msi ? sys.msiexec : file, args)
    if (code === 1223 || code === 1602) throw new UserError(`Windows asked for permission and it wasn't given, so ${name} wasn't updated.`)
    if (![0, 3010, 1641].includes(code)) throw new UserError(`${name}'s installer stopped with code ${code}.`)
    let now: Copy | undefined
    for (let i = 0; i < 20; i++) {
      forget()
      now = (await copies([a.repo]))[repo]
      if (now?.version && f.version && !newer(f.version, now.version)) break
      await new Promise((r) => setTimeout(r, 1000))
    }
    if (!now?.version || (f.version && newer(f.version, now.version))) throw new UserError(`${name}'s installer didn't finish. Close every ${name} window and try again.`)
    reopen &&= now.exe ?? reopen
    await record(a, f, file, now)
    patch(repo, { step: null, progress: 0, have: now.version, exe: now.exe, here: true, update: false, error: null, done: now.version })
  } finally {
    if (reopen && existsSync(reopen)) void shell.openPath(reopen)
    await removeDir(temp).catch(() => {})
  }
}

/** When the app is in the library too, add the new version there and keep its installer for rolling back. */
async function record(a: FleetApp, f: FleetFile, file: string, now: Copy): Promise<void> {
  const l = library().find((x) => x.repo.toLowerCase() === a.repo.fullName.toLowerCase())
  if (!l?.versions.find((v) => v.id === l.activeVersion)?.installerFile) return
  const tag = `v${f.version}`, keep = join(appFolder(l.folder, l.repo), 'downloads', segment(tag), basename(file))
  try {
    await mkdir(dirname(keep), { recursive: true })
    await rename(file, keep)
    addVersion({ repo: l.repo, avatarUrl: l.avatarUrl, description: a.repo.description, folder: l.folder, tag, publishedAt: f.publishedAt, assetName: f.name, dir: now.dir, exe: now.exe, sha256: f.sha256, trusted: true, source: 'release', installerFile: keep })
  } catch { /* on another drive, or the folder is gone: the update itself still worked */ }
}

/** First install: goes through Downloads and the installer's own windows, like any other app. */
export function installFleet(repo: string): string {
  const a = state.apps.find((x) => x.repo.fullName === repo)
  if (!a?.file) throw new UserError('It has no installer on GitHub yet.')
  const f = a.file
  return start({
    repo: a.repo, tag: f.version ? `v${f.version}` : 'latest', publishedAt: f.publishedAt, action: 'install', exeMode: 'installer',
    asset: { id: 0, name: f.name, size: f.size, downloads: 0, url: f.url, apiUrl: f.apiUrl, sha256: f.sha256, blob: f.blob, ...classify(f.name, process.arch, 'installer') }
  })
}

/* ---------- in the background ---------- */
let last = 0
export function scheduleFleet(): void {
  const tick = async () => {
    const s = getSettings()
    if (!s.updateIntervalHours || Date.now() - last < s.updateIntervalHours * 36e5) return
    last = Date.now()
    await checkFleet(true)
    const ready = state.apps.filter((a) => a.update), key = ready.map((a) => `${title(a.repo.name)} ${a.file!.version}`).join(', ')
    const told = (db.prepare("SELECT value FROM settings WHERE key = 'fleet_told'").get() as { value: string } | undefined)?.value
    if (!ready.length || told === key) return
    db.prepare("INSERT INTO settings VALUES ('fleet_told', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key)
    if (s.notifications && Notification.isSupported())
      new Notification({ title: ready.length === 1 ? `${title(ready[0].repo.name)} ${ready[0].file!.version} is out` : `${ready.length} of your apps have updates`, body: ready.length === 1 ? 'Open Repowharf to update.' : key }).show()
  }
  setTimeout(() => void tick().catch(() => {}), 12_000)
  setInterval(() => void tick().catch(() => {}), 5 * 60_000)
}
