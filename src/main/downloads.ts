import { net, shell } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, open, rename, rm, stat, statfs } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { db, getSecret, getSettings } from './db'
import { ask, emit, message, UserError } from './bus'
import { checkRepo, headers } from './github'
import { gitBlob, hashInto, markFromWeb, segment } from './files'
import { appFolder, install, vtFact } from './library'
import { isSelf } from '../shared/config'
import * as vt from './virustotal'
import type { Download, StartDownload } from '../shared/types'

const items = new Map<string, Download>()
const active = new Map<string, AbortController>()
const urls = new Map<string, string>()

export const listDownloads = () => [...items.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
let timer: NodeJS.Timeout | null = null
function push(now = false): void {
  if (now) { if (timer) clearTimeout(timer); timer = null; emit('state', { downloads: listDownloads() }) }
  else timer ??= setTimeout(() => { timer = null; emit('state', { downloads: listDownloads() }) }, 200)
}
function save(d: Download): void {
  db.prepare('INSERT INTO downloads VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
    .run(d.id, d.createdAt, JSON.stringify({ ...d, apiUrl: urls.get(d.id) }))
  push(true)
}
const set = (d: Download, patch: Partial<Download>) => { Object.assign(d, patch); save(d) }

export function restoreDownloads(): void {
  for (const r of db.prepare('SELECT data FROM downloads').all() as { data: string }[]) {
    const { apiUrl, ...d } = JSON.parse(r.data) as Download & { apiUrl: string }
    if (['queued', 'downloading', 'verifying'].includes(d.status)) d.status = 'paused'
    if (['scanning', 'installing'].includes(d.status)) { d.status = 'done'; d.note = 'Downloaded. Not installed yet.' }
    d.speed = 0; d.eta = null
    items.set(d.id, d); urls.set(d.id, apiUrl)
  }
}

export function start(req: StartDownload): string {
  const s = getSettings(), repo = checkRepo(req.repo.fullName), url = new URL(req.asset.url)
  if (url.protocol !== 'https:' || url.hostname !== 'github.com') throw new UserError('Only files hosted by GitHub releases can be downloaded.')
  if (isSelf(repo) && req.action === 'install') throw new UserError('You’re already using Repowharf. Update it with the button at the bottom of the sidebar.')
  const folder = req.folder ?? s.defaultFolder
  if (!s.libraryFolders.includes(folder)) throw new UserError('Add that folder in Settings first.')
  const same = [...items.values()].find((d) => d.repo === repo && d.tag === req.tag && d.assetName === req.asset.name && ['queued', 'downloading', 'paused', 'verifying', 'scanning', 'installing'].includes(d.status))
  if (same) { if (same.status === 'paused') resume(same.id); return same.id }
  const d: Download = {
    id: randomUUID(), repo, tag: req.tag, publishedAt: req.publishedAt, assetName: basename(segment(req.asset.name)), url: url.href, private: req.repo.private,
    expectedSha256: req.asset.sha256, expectedBlob: req.asset.blob ?? null, avatarUrl: req.repo.avatarUrl, description: req.repo.description, folder, action: req.action === 'save' ? 'save' : 'install',
    exeMode: req.exeMode, status: 'queued', received: 0, total: req.asset.size, speed: 0, eta: null, sha256: null, verified: false, vt: null,
    error: null, file: null, createdAt: new Date().toISOString(), note: null, hold: !!req.hold
  }
  urls.set(d.id, req.asset.apiUrl)
  items.set(d.id, d)
  save(d)
  pump()
  return d.id
}

const target = (d: Download) => (d.action === 'save' ? join(getSettings().downloadsFolder, segment(d.repo.replace('/', '.')), segment(d.tag)) : join(appFolder(d.folder, d.repo), 'downloads', segment(d.tag)))
const partOf = (d: Download) => join(target(d), `${d.assetName}.part`)

function pump(): void {
  for (const d of [...items.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (active.size >= getSettings().concurrency) return
    if (d.status === 'queued') void run(d)
  }
}

async function run(d: Download): Promise<void> {
  const ctl = new AbortController()
  active.set(d.id, ctl)
  try {
    set(d, { status: 'downloading', error: null, note: null })
    await fetchFile(d, ctl)
    active.delete(d.id); pump()
    await afterDownload(d)
  } catch (e) {
    if (ctl.signal.aborted) return
    set(d, { status: 'failed', error: message(e), speed: 0, eta: null })
  } finally {
    if (active.get(d.id) === ctl) active.delete(d.id)
    pump()
  }
}

async function fetchFile(d: Download, ctl: AbortController): Promise<void> {
  const dir = target(d), part = partOf(d), final = join(dir, d.assetName)
  await mkdir(dir, { recursive: true })
  let offset = await stat(part).then((s) => s.size, () => 0)
  if (offset > d.total) { await rm(part); offset = 0 }
  const disk = await statfs(dir)
  if (disk.bavail * disk.bsize < (d.total - offset) * (d.assetName.endsWith('.zip') ? 2.5 : 1.1))
    throw new UserError('There is not enough free space on that drive.')

  let hash = createHash('sha256')
  if (offset) await hashInto(hash, part)
  if (offset < d.total || !d.total) {
    const range: Record<string, string> = offset ? { Range: `bytes=${offset}-` } : {}
    // Private files need the API address and the sign-in. Public ones never send it.
    let r: Response
    try {
      r = d.private
        ? await net.fetch(urls.get(d.id)!, { headers: { ...headers('application/octet-stream'), ...range }, signal: ctl.signal })
        : await net.fetch(d.url, { headers: range, signal: ctl.signal })
    } catch (e) { if (ctl.signal.aborted) throw e; throw new UserError("Couldn't reach GitHub. The download resumes from where it stopped.") }
    if (!r.ok || !r.body) throw new UserError(r.status === 404 ? 'This file is no longer in the release.' : `GitHub answered ${r.status}.`)
    if (offset && r.status !== 206) { offset = 0; hash = createHash('sha256') }
    const len = Number(r.headers.get('content-length'))
    if (len && !r.headers.get('content-encoding')) d.total = offset + len
    d.received = offset
    const out = await open(part, offset ? 'a' : 'w')
    const samples: [number, number][] = [[Date.now(), offset]]
    let last = 0
    try {
      const reader = r.body.getReader()
      for (;;) {
        let chunk
        try { chunk = await reader.read() } catch (e) { if (ctl.signal.aborted) throw e; throw new UserError('The connection dropped. Try again to resume from where it stopped.') }
        if (ctl.signal.aborted) throw new Error('aborted')
        if (chunk.done) break
        await out.writeFile(chunk.value)
        hash.update(chunk.value)
        d.received += chunk.value.length
        const now = Date.now()
        if (now - last > 250) {
          last = now
          samples.push([now, d.received])
          while (samples.length > 2 && now - samples[0][0] > 5000) samples.shift()
          const [t0, b0] = samples[0]
          d.speed = now > t0 ? ((d.received - b0) / (now - t0)) * 1000 : 0
          d.eta = d.speed > 0 && d.total ? Math.max(0, (d.total - d.received) / d.speed) : null
          push()
        }
      }
    } finally { await out.close() }
  } else d.received = offset
  set(d, { status: 'verifying', speed: 0, eta: null })
  const sha = hash.digest('hex')
  if (d.received !== d.total) throw new UserError('The download ended early. Try again to resume it.')
  const blob = d.expectedBlob ? gitBlob(d.total) : null
  if (blob) await hashInto(blob, part)
  if ((d.expectedSha256 && d.expectedSha256 !== sha) || (blob && blob.digest('hex') !== d.expectedBlob)) {
    await rm(part, { force: true })
    throw new UserError('The file does not match the fingerprint GitHub published for it, so it was deleted.')
  }
  await rm(final, { force: true })
  await rename(part, final)
  await markFromWeb(final, d.url)
  set(d, { sha256: sha, verified: !!(d.expectedSha256 || d.expectedBlob), file: final })
}

async function afterDownload(d: Download): Promise<void> {
  if (getSecret('virustotal') && getSettings().vtAutoCheck) {
    set(d, { status: 'scanning' })
    set(d, { vt: await vt.lookup(d.sha256!) })
    if (d.vt!.status === 'flagged') {
      set(d, { status: 'flagged', note: `${d.vt!.malicious + d.vt!.suspicious} of ${d.vt!.engines} VirusTotal engines flagged this file.` })
      return
    }
  }
  if (d.action === 'save') return set(d, { status: 'done', note: 'Saved to your downloads folder.' })
  if (d.hold) return set(d, { status: 'done', note: 'Downloaded. Ready to install.' })
  await finish(d)
}

async function finish(d: Download): Promise<void> {
  set(d, { status: 'installing', note: null, error: null })
  const r = await install(d)
  if (r.installed) {
    set(d, { status: 'done', note: r.note, hold: false, action: 'install', file: d.file && existsSync(d.file) ? d.file : null })
    emit('toast', { tone: 'good', text: `${d.repo.split('/')[1]} ${d.tag} is installed.`, appId: r.appId })
  } else set(d, { status: 'done', note: r.note })
}

const need = (id: string) => { const d = items.get(id); if (!d) throw new UserError('That download is no longer in the list.'); return d }

export async function installNow(id: string): Promise<void> {
  const d = need(id)
  if (!d.file || !existsSync(d.file)) throw new UserError('The downloaded file is gone. Download it again.')
  if (!['done', 'flagged', 'failed'].includes(d.status)) return
  if (d.vt?.status === 'flagged') {
    const ok = await ask({
      kind: 'flagged', title: 'Install a file that antivirus engines flagged?', confirm: 'Install anyway',
      body: 'Small open-source projects do get false alarms, but this can also be real malware. Read the VirusTotal report before you continue.',
      facts: [{ label: 'File', value: d.assetName, mono: true }, { label: 'Source', value: `github.com/${d.repo}, ${d.tag}` }, vtFact(d.vt), { label: 'SHA-256', value: d.sha256!, mono: true }]
    })
    if (!ok) return
  }
  try { await finish(d) } catch (e) { set(d, { status: 'failed', error: message(e) }) }
}
export function pause(id: string): void {
  const d = need(id)
  if (!['queued', 'downloading'].includes(d.status)) return
  active.get(id)?.abort(); active.delete(id)
  set(d, { status: 'paused', speed: 0, eta: null })
  pump()
}
export function resume(id: string): void {
  const d = need(id)
  if (d.status !== 'paused' && d.status !== 'failed') return
  if (d.file && existsSync(d.file)) return void installNow(id)
  set(d, { status: 'queued', error: null })
  pump()
}
export async function remove(id: string): Promise<void> {
  const d = need(id)
  if (['installing', 'verifying', 'scanning'].includes(d.status)) throw new UserError('Wait for this step to finish first.')
  active.get(id)?.abort(); active.delete(id)
  items.delete(id); urls.delete(id)
  db.prepare('DELETE FROM downloads WHERE id = ?').run(id)
  push(true); pump()
  setTimeout(() => void rm(partOf(d), { force: true }).catch(() => {}), 400)
}
export function clearFinished(): void {
  for (const d of [...items.values()]) if (d.status === 'done' && !(d.hold && d.file)) {
    items.delete(d.id); db.prepare('DELETE FROM downloads WHERE id = ?').run(d.id)
  }
  push(true)
}
export function revealDownload(id: string): void {
  const d = need(id)
  if (d.file && existsSync(d.file)) shell.showItemInFolder(d.file)
  else void shell.openPath(d.file ? dirname(d.file) : target(d))
}
export async function vtUpload(id: string): Promise<void> {
  const d = need(id)
  if (!d.file || !existsSync(d.file) || !d.sha256) throw new UserError('The downloaded file is gone, so it cannot be scanned.')
  const before = d.vt
  set(d, { vt: { status: 'pending', malicious: 0, suspicious: 0, engines: 0, link: `https://www.virustotal.com/gui/file/${d.sha256}`, message: 'Uploading and scanning. This can take a few minutes.' } })
  try { set(d, { vt: await vt.upload(d.file, d.sha256) }) } catch (e) { set(d, { vt: before }); throw e }
}
export const busy = () => active.size
