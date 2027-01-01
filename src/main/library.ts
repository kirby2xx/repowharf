import { app, dialog, shell } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, rename, rm, rmdir, stat, statfs } from 'node:fs/promises'
import { basename, dirname, extname, join, relative } from 'node:path'
import { db, getSettings } from './db'
import { ask, emit, UserError } from './bus'
import { exists, findPrograms, inside, installerTech, removeDir, segment, unzip, walk } from './files'
import { capture, isWindows, runInstaller, signature, sys } from './proc'
import { looksLikeInstaller, looksPortable } from '../shared/assets'
import type { ApprovalRequest, AppVersion, Download, LibraryApp, UpdatePolicy, VtReport } from '../shared/types'

/* eslint-disable @typescript-eslint/no-explicit-any */
const running = new Map<number, { proc: ChildProcess; since: number }>()
const moving = new Set<number>()

export function list(): LibraryApp[] {
  const versions = db.prepare('SELECT * FROM versions ORDER BY published_at DESC').all() as any[]
  return (db.prepare('SELECT * FROM apps ORDER BY name COLLATE NOCASE').all() as any[]).map((a) => {
    const vs: AppVersion[] = versions.filter((v) => v.app_id === a.id).map((v) => ({
      id: v.id, tag: v.tag, publishedAt: v.published_at, assetName: v.asset_name, dir: v.dir, exe: v.exe, sha256: v.sha256,
      trusted: !!v.trusted, installedAt: v.installed_at, source: v.source, installerFile: v.installer_file
    }))
    const active = vs.find((v) => v.id === a.active_version)
    return {
      id: a.id, repo: a.repo, name: a.name, avatarUrl: a.avatar_url, description: a.description, kind: a.kind, folder: a.folder,
      activeVersion: a.active_version, addedAt: a.added_at, lastLaunched: a.last_launched, runSeconds: a.run_seconds,
      latestTag: a.latest_tag, latestPublishedAt: a.latest_published_at, checkedAt: a.checked_at, updatePolicy: a.update_policy,
      // Someone who rolled back already has the newer version, so it isn't offered again.
      updateAvailable: !!(a.latest_tag && active && !vs.some((v) => v.tag === a.latest_tag) && a.latest_published_at > active.publishedAt),
      running: running.has(a.id), moving: moving.has(a.id), versions: vs,
      // Removed outside Repowharf, for example in Windows Settings.
      missing: !!(active?.exe || active?.dir) && !moving.has(a.id) && !existsSync(active.exe || active.dir)
    }
  })
}
export const pushLibrary = () => emit('state', { library: list() })
export function get(id: number): LibraryApp {
  const a = list().find((x) => x.id === id)
  if (!a) throw new UserError('That app is no longer in your library.')
  return a
}
const settled = (a: LibraryApp) => { if (moving.has(a.id)) throw new UserError(`${a.name} is being moved. Wait for it to finish.`) }
const activeOf = (a: LibraryApp): AppVersion => {
  const v = a.versions.find((x) => x.id === a.activeVersion)
  if (!v) throw new UserError(`${a.name} has no installed version.`)
  return v
}
export const appFolder = (folder: string, repo: string) => join(folder, segment(repo.replace('/', '.')))

interface NewVersion {
  repo: string; avatarUrl: string; description: string; folder: string; tag: string; publishedAt: string; assetName: string
  dir: string; exe: string | null; sha256: string | null; trusted: boolean; source: 'release' | 'build'
  installerFile: string | null; uninstall?: string | null
}
export function addVersion(v: NewVersion): number {
  const now = new Date().toISOString(), kind = v.installerFile ? 'installer' : 'portable'
  db.exec('BEGIN')
  try {
    db.prepare(`INSERT INTO apps (repo, name, avatar_url, description, kind, folder, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(repo) DO UPDATE SET avatar_url = excluded.avatar_url, description = excluded.description, kind = excluded.kind, folder = excluded.folder`)
      .run(v.repo, v.repo.split('/')[1], v.avatarUrl, v.description, kind, v.folder, now)
    const id = (db.prepare('SELECT id FROM apps WHERE repo = ?').get(v.repo) as any).id as number
    db.prepare(`INSERT INTO versions (app_id, tag, published_at, asset_name, dir, exe, sha256, trusted, installed_at, source, installer_file)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(app_id, tag) DO UPDATE SET asset_name = excluded.asset_name, dir = excluded.dir, exe = excluded.exe, sha256 = excluded.sha256,
        trusted = excluded.trusted, installed_at = excluded.installed_at, source = excluded.source, installer_file = excluded.installer_file`)
      .run(id, v.tag, v.publishedAt, v.assetName, v.dir, v.exe, v.sha256, v.trusted ? 1 : 0, now, v.source, v.installerFile)
    const vid = (db.prepare('SELECT id FROM versions WHERE app_id = ? AND tag = ?').get(id, v.tag) as any).id as number
    db.prepare('UPDATE apps SET active_version = ?, uninstall_command = COALESCE(?, uninstall_command) WHERE id = ?').run(vid, v.uninstall ?? null, id)
    db.exec('COMMIT')
    pushLibrary()
    return id
  } catch (e) { db.exec('ROLLBACK'); throw e }
}

/* ---------- approvals ---------- */
export function vtFact(vt: VtReport | null): ApprovalRequest['facts'][number] {
  if (!vt) return { label: 'VirusTotal', value: 'Not checked', tone: 'warn' }
  if (vt.status === 'clean') return { label: 'VirusTotal', value: `No detections from ${vt.engines} engines`, tone: 'good' }
  if (vt.status === 'flagged') return { label: 'VirusTotal', value: `Flagged by ${vt.malicious + vt.suspicious} of ${vt.engines} engines`, tone: 'bad' }
  return { label: 'VirusTotal', value: vt.message ?? 'No result', tone: 'warn' }
}
async function fileFacts(file: string, repo: string, tag: string, sha: string | null) {
  const sig = await signature(file)
  return [
    { label: 'Source', value: `github.com/${repo}, ${tag}` },
    { label: 'File', value: file, mono: true },
    ...(sha ? [{ label: 'SHA-256', value: sha, mono: true }] : []),
    ...(sig ? [{ label: 'Signed by', value: sig.text, tone: sig.ok ? ('good' as const) : ('warn' as const) }] : [])
  ]
}

/* ---------- installing ---------- */
export type InstallOutcome = { installed: true; appId: number; note: string | null } | { installed: false; note: string }

export async function install(d: Download): Promise<InstallOutcome> {
  const file = d.file!
  const root = appFolder(d.folder, d.repo)
  const ext = extname(file).toLowerCase()
  if (ext === '.zip') return installPortable(d, root, file, true)
  if (ext === '.msi') return runSetup(d, root, file)
  const tech = await installerTech(file)
  const setup = d.exeMode === 'installer' || (d.exeMode === 'auto' && !looksPortable(basename(file)) && (tech !== null || looksLikeInstaller(basename(file))))
  return setup ? runSetup(d, root, file) : installPortable(d, root, file, false)
}

async function installPortable(d: Download, root: string, file: string, zip: boolean): Promise<InstallOutcome> {
  const dir = join(root, segment(d.tag)), temp = `${dir}.unpacking`
  await removeDir(temp)
  await mkdir(temp, { recursive: true })
  try {
    if (zip) await unzip(file, temp, { markUrl: d.url })
    else await rename(file, join(temp, basename(file)))
    await removeDir(dir)
    await rename(temp, dir)
  } catch (e) {
    if (!zip && !(await exists(file))) await rename(join(temp, basename(file)), file).catch(() => {})
    await removeDir(temp).catch(() => {})
    if (['EBUSY', 'EPERM', 'EACCES'].includes((e as any).code)) throw new UserError(`Windows is still using files in ${dir}. Close the app and try again.`)
    throw e
  }
  const programs = await findPrograms(dir, d.repo.split('/')[1])
  if (zip) {
    await rm(file, { force: true })
    const setups: string[] = []
    await walk(dir, 2, (p, e) => { if (e.isFile() && (/\.msi$/i.test(e.name) || (/\.exe$/i.test(e.name) && looksLikeInstaller(e.name)))) setups.push(p) })
    if (setups.length === 1 && programs.every((p) => p === setups[0])) return runSetup(d, root, setups[0])
  }
  const appId = addVersion({ ...d, assetName: d.assetName, dir, exe: programs[0] ?? null, trusted: false, source: 'release', installerFile: null })
  return { installed: true, appId, note: programs.length ? null : 'No Windows program was found inside. Open its folder to look, or choose the program yourself.' }
}

export interface Uninstall { key: string; version: string; publisher: string; urls: string[]; name: string; location: string; icon: string; command: string }
export async function uninstallEntries(): Promise<Map<string, Uninstall>> {
  const out = new Map<string, Uninstall>()
  if (!isWindows) return out
  const base = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  for (const k of [`HKCU\\${base}`, `HKLM\\${base}`, `HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall`]) {
    let cur: Uninstall | null = null
    for (const line of ((await capture(sys.reg, ['query', k, '/s'])) ?? '').split(/\r?\n/)) {
      if (/^HKEY_/.test(line)) { cur = { key: line.trim(), version: '', publisher: '', urls: [], name: '', location: '', icon: '', command: '' }; out.set(cur.key, cur); continue }
      const m = /^\s+(\w+)\s+REG_(?:EXPAND_)?SZ\s+(.*)$/.exec(line)
      if (!m || !cur) continue
      const v = m[2].trim().replace(/%([^%]+)%/g, (s, n) => process.env[n] ?? s)
      if (m[1] === 'DisplayName') cur.name = v
      else if (m[1] === 'DisplayVersion') cur.version = v
      else if (m[1] === 'Publisher') cur.publisher = v
      else if (/^(URLInfoAbout|URLUpdateInfo|HelpLink)$/.test(m[1])) cur.urls.push(v)
      else if (m[1] === 'InstallLocation') cur.location = v.replace(/"/g, '')
      else if (m[1] === 'DisplayIcon') cur.icon = v.replace(/"/g, '').replace(/,-?\d+$/, '')
      else if (m[1] === 'UninstallString') cur.command = v
    }
  }
  return out
}

async function runSetup(d: Download, root: string, file: string): Promise<InstallOutcome> {
  const name = d.repo.split('/')[1], msi = /\.msi$/i.test(file), target = join(root, 'app')
  const tech = msi ? null : await installerTech(file)
  // NSIS and Inno Setup accept a folder on the command line. Others ask for one in their own wizard.
  const args = msi ? `/i "${file}"` : tech === 'nsis' ? `/D=${target}` : tech === 'inno' ? `/DIR="${target}"` : ''
  const ok = await ask({
    kind: 'install', title: `Run the ${name} installer?`, confirm: 'Run installer',
    body: 'This runs a program made by the repository owner. It can change anything on this PC that your account can.',
    facts: [...(await fileFacts(file, d.repo, d.tag, d.sha256)), vtFact(d.vt),
      { label: 'Installs to', value: tech === 'nsis' || tech === 'inno' ? target : 'The folder you pick in the installer', mono: tech === 'nsis' || tech === 'inno' }]
  })
  if (!ok) return { installed: false, note: 'Downloaded. The installer has not been run.' }
  const before = await uninstallEntries()
  const code = await runInstaller(msi ? sys.msiexec : file, args)
  if (code === 1223 || code === 1602) return { installed: false, note: 'The installer was cancelled.' }
  if (![0, 3010, 1641].includes(code)) return { installed: false, note: `The installer stopped with code ${code}.` }

  const after = await uninstallEntries()
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const fresh = [...after.values()].filter((e) => JSON.stringify(before.get(e.key)) !== JSON.stringify(e) && e.name)
  const entry = fresh.find((e) => norm(e.name).includes(norm(name))) ?? (fresh.length === 1 ? fresh[0] : undefined)
    // Reinstalling the same version leaves its entry unchanged, so fall back to its folder, then its name without the version.
    ?? [...after.values()].find((e) => e.command.toLowerCase().includes(target.toLowerCase() + '\\'))
    ?? [...after.values()].find((e) => norm(e.name.replace(/\s+(version\s+)?v?\d[\w.]*.*$/i, '')) === norm(name))
  const dir = [entry?.location, target, entry?.icon && dirname(entry.icon)].find((p) => p && existsSync(p)) ?? null
  const icon = entry?.icon && /\.exe$/i.test(entry.icon) && !/unins/i.test(basename(entry.icon)) && existsSync(entry.icon) ? entry.icon : null
  const exe = icon ?? (dir ? (await findPrograms(dir, name))[0] : null) ?? null
  const appId = addVersion({ ...d, dir: dir ?? '', exe, trusted: true, source: 'release', installerFile: file, uninstall: entry?.command })
  return { installed: true, appId, note: exe ? null : `Installed, but its program wasn't found. Choose it on the ${name} page.` }
}

/* ---------- running ---------- */
export async function launch(id: number): Promise<void> {
  const a = get(id), v = activeOf(a)
  settled(a)
  if (running.has(id)) throw new UserError(`${a.name} is already running.`)
  if (!v.exe) throw new UserError(`Choose which program starts ${a.name} first.`)
  if (!existsSync(v.exe)) throw new UserError(`${basename(v.exe)} is missing. It may have been moved, or removed by antivirus.`)
  if (!v.trusted) {
    const ok = await ask({
      kind: 'launch', title: `Open ${a.name} for the first time?`, confirm: `Open ${a.name}`,
      body: v.source === 'build' ? 'You built this version on this PC. Once you allow it, it opens without asking.'
        : 'This program was downloaded from GitHub. Once you allow this version, it opens without asking. A new version asks again.',
      facts: await fileFacts(v.exe, a.repo, v.tag, v.sha256)
    })
    if (!ok) return
    db.prepare('UPDATE versions SET trusted = 1 WHERE id = ?').run(v.id)
  }
  if (running.has(id)) return
  db.prepare('UPDATE apps SET last_launched = ? WHERE id = ?').run(new Date().toISOString(), id)
  await new Promise<void>((resolve, reject) => {
    const p = spawn(v.exe!, [], { cwd: dirname(v.exe!), detached: true, stdio: 'ignore' })
    p.on('error', async (e: NodeJS.ErrnoException) => {
      // Programs that need admin rights can't be started directly. The Windows shell shows the admin prompt for them.
      const err = isWindows && e.code === 'EACCES' ? await shell.openPath(v.exe!) : e.message
      if (err) reject(new UserError(`${a.name} didn't start: ${err}`)); else resolve()
    })
    p.on('spawn', () => {
      const since = Date.now()
      running.set(id, { proc: p, since })
      p.unref()
      resolve()
    })
    p.on('exit', () => {
      const r = running.get(id)
      if (r?.proc !== p) return
      running.delete(id)
      db.prepare('UPDATE apps SET run_seconds = run_seconds + ? WHERE id = ?').run(Math.round((Date.now() - r.since) / 1000), id)
      if (!quitting) pushLibrary()
    })
  })
  pushLibrary()
}
let quitting = false
app.on('before-quit', () => {
  quitting = true
  for (const [id, r] of running) db.prepare('UPDATE apps SET run_seconds = run_seconds + ? WHERE id = ?').run(Math.round((Date.now() - r.since) / 1000), id)
  running.clear()
})

export async function stop(id: number): Promise<void> {
  const r = running.get(id)
  if (!r?.proc.pid) return
  if (isWindows) {
    await capture(sys.taskkill, ['/PID', String(r.proc.pid), '/T'])
    setTimeout(() => { if (running.get(id) === r) void capture(sys.taskkill, ['/PID', String(r.proc.pid), '/T', '/F']) }, 6000)
  } else r.proc.kill()
}

/* ---------- managing ---------- */
export async function candidates(id: number): Promise<string[]> {
  const a = get(id), v = activeOf(a)
  return v.dir ? (await findPrograms(v.dir, a.name)).slice(0, 40) : []
}
export function setExe(id: number, exe: string): void {
  const v = activeOf(get(id))
  if (!v.dir || !inside(v.dir, exe) || !/\.exe$/i.test(exe) || !existsSync(exe)) throw new UserError('Pick a program from this app’s folder.')
  db.prepare('UPDATE versions SET exe = ?, trusted = 0 WHERE id = ?').run(exe, v.id)
  pushLibrary()
}
export async function browseExe(id: number): Promise<void> {
  const v = activeOf(get(id))
  const r = await dialog.showOpenDialog({ title: 'Choose the program to open', defaultPath: v.dir || undefined, filters: [{ name: 'Programs', extensions: ['exe'] }], properties: ['openFile'] })
  if (r.canceled) return
  db.prepare("UPDATE versions SET exe = ?, dir = CASE WHEN dir = '' THEN ? ELSE dir END, trusted = 0 WHERE id = ?").run(r.filePaths[0], dirname(r.filePaths[0]), v.id)
  pushLibrary()
}
export async function useVersion(id: number, versionId: number): Promise<void> {
  const a = get(id), v = a.versions.find((x) => x.id === versionId)
  if (!v) throw new UserError('That version is no longer installed.')
  settled(a)
  if (running.has(id)) throw new UserError(`Close ${a.name} before switching version.`)
  if (v.installerFile) {
    if (!existsSync(v.installerFile)) throw new UserError('Its installer is gone. Download this version again from the repository page.')
    const r = await runSetup({
      repo: a.repo, tag: v.tag, publishedAt: v.publishedAt, assetName: v.assetName, sha256: v.sha256, vt: null,
      avatarUrl: a.avatarUrl, description: a.description, folder: a.folder
    } as Download, appFolder(a.folder, a.repo), v.installerFile)
    if (!r.installed) throw new UserError(r.note)
    return
  }
  if (!existsSync(v.dir)) throw new UserError('That version’s folder is missing. Download it again from the repository page.')
  db.prepare("UPDATE apps SET active_version = ?, kind = 'portable' WHERE id = ?").run(versionId, id)
  pushLibrary()
}

/** The build assistant adds itself here, so deleting a built version can also delete the source it came from. */
export const buildSource: { find: (repo: string, tag: string) => string | null; remove: (repo: string, tag: string) => Promise<void> } =
  { find: () => null, remove: async () => {} }

/** True for a version folder this app made: <library folder>/<owner.repo>/<version>. Versions can sit in different library folders. */
const ours = (a: LibraryApp, v: AppVersion) =>
  !!v.dir && !v.installerFile && basename(dirname(v.dir)) === basename(appFolder('x', a.repo)) && [segment(v.tag), v.tag].includes(basename(v.dir))

/** Move an app to another library folder. Each version is recorded in its new place before its old copy goes, so a failure never loses one. */
export async function move(id: number, folder: string): Promise<void> {
  const a = get(id)
  settled(a)
  if (!getSettings().libraryFolders.includes(folder)) throw new UserError('Add that folder in Settings first.')
  if (running.has(id)) throw new UserError(`Close ${a.name} before moving it.`)
  if (a.versions.some((v) => v.installerFile)) throw new UserError(`${a.name} was put in place by its own installer, so Windows expects it to stay there. Uninstall it, then install it again in the new folder.`)
  const root = appFolder(folder, a.repo)
  const todo = a.versions.filter((v) => ours(a, v) && dirname(v.dir) !== root)
  for (const v of todo) {
    if (!existsSync(v.dir)) throw new UserError(`The folder for ${v.tag} is missing: ${v.dir}`)
    if (existsSync(join(root, basename(v.dir)))) throw new UserError(`There is already a folder at ${join(root, basename(v.dir))}. Move or delete it first.`)
  }
  moving.add(id)
  pushLibrary()
  try {
    await mkdir(root, { recursive: true })
    for (const v of todo) {
      const to = join(root, basename(v.dir))
      let copied = false
      try { await rename(v.dir, to) } catch (e) {
        if ((e as any).code !== 'EXDEV') throw e
        let need = 0
        const files: string[] = []
        await walk(v.dir, 60, (p, x) => { if (x.isFile()) files.push(p) })
        for (const f of files) need += (await stat(f)).size
        const disk = await statfs(root)
        if (disk.bavail * disk.bsize < need * 1.05) throw new UserError('There is not enough free space on that drive.')
        try { await cp(v.dir, to, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false }) } catch (x) { await removeDir(to).catch(() => {}); throw x }
        copied = true
      }
      const exe = v.exe && inside(v.dir, v.exe) ? join(to, relative(v.dir, v.exe)) : v.exe
      db.prepare('UPDATE versions SET dir = ?, exe = ? WHERE id = ?').run(to, exe, v.id)
      if (copied) await removeDir(v.dir).catch(() => emit('toast', { tone: 'bad', text: `${a.name} moved, but some old files are still in ${v.dir}.` }))
      const old = dirname(v.dir)
      for (const d of [...(await readdir(join(old, 'downloads')).catch(() => [])).map((x) => join(old, 'downloads', x)), join(old, 'downloads'), old]) await rmdir(d).catch(() => {}) // only removes empty folders
    }
    db.prepare('UPDATE apps SET folder = ? WHERE id = ?').run(folder, id)
    emit('toast', { tone: 'good', text: `${a.name} moved to ${folder}.` })
  } catch (e) {
    if (['EBUSY', 'EPERM', 'EACCES'].includes((e as any).code)) throw new UserError(`Windows won't let ${a.name} move. Close anything using its files, and check you can write to ${folder}.`)
    throw e
  } finally { moving.delete(id); pushLibrary() }
}

/** Only folders this app created are ever deleted, and they go to the Recycle Bin. */
async function discard(a: LibraryApp, v: AppVersion): Promise<void> {
  // A kept setup file can be downloaded again, so it is simply deleted, and a failure doesn't block anything.
  if (v.installerFile) {
    if (inside(appFolder(a.folder, a.repo), v.installerFile)) await rm(v.installerFile, { force: true }).catch(() => {})
    return
  }
  const target = v.dir
  if (!ours(a, v)) return
  if (!(await exists(target))) return
  try { return await shell.trashItem(target) } catch { /* some drives have no Recycle Bin */ }
  if (!(await exists(target))) return
  const ok = await ask({
    kind: 'uninstall', title: 'Delete it for good?', confirm: 'Delete for good',
    body: `${a.name} ${v.tag} couldn’t go to the Recycle Bin. Some drives, like USB sticks, don’t have one. Deleting it here can’t be undone.`,
    facts: [{ label: 'Folder', value: target, mono: true }]
  })
  if (!ok) throw new UserError(`${a.name} ${v.tag} was kept.`)
  try { await removeDir(target) } catch { throw new UserError(`Couldn't delete ${target}. Close anything using its files, then try again.`) }
}
export async function removeVersion(id: number, versionId: number): Promise<void> {
  const a = get(id), v = a.versions.find((x) => x.id === versionId)
  if (!v) return
  settled(a)
  if (a.versions.length === 1) return uninstall(id)
  const active = v.id === a.activeVersion, built = v.source === 'build'
  if (active && v.installerFile) throw new UserError('Switch to another version first, or uninstall the app.')
  if (active && running.has(id)) throw new UserError(`Close ${a.name} before deleting this version.`)
  const next = active ? a.versions.find((x) => x !== v && !x.installerFile && existsSync(x.dir)) : undefined
  if (active && !next) throw new UserError('Switch to another version first, or uninstall the app.')
  if (active || built) {
    const source = buildSource.find(a.repo, v.tag)
    const ok = await ask({
      kind: 'uninstall', title: `Delete ${a.name} ${v.tag}?`, confirm: 'Delete',
      body: `This version moves to the Recycle Bin.${next ? ` ${a.name} switches to ${next.tag}.` : ''}${source ? ' Its source code and build files are deleted for good.' : ''}`,
      facts: [{ label: 'Version', value: v.dir, mono: true }, ...(source ? [{ label: 'Build files', value: source, mono: true }] : [])]
    })
    if (!ok) return
  }
  await discard(a, v)
  if (next) db.prepare("UPDATE apps SET active_version = ?, kind = 'portable' WHERE id = ?").run(next.id, id)
  if (built) await buildSource.remove(a.repo, v.tag)
  db.prepare('DELETE FROM versions WHERE id = ?').run(versionId)
  pushLibrary()
}

export async function uninstall(id: number): Promise<void> {
  const a = get(id)
  settled(a)
  if (running.has(id)) throw new UserError(`Close ${a.name} before uninstalling it.`)
  const command = (db.prepare('SELECT uninstall_command AS c FROM apps WHERE id = ?').get(id) as any).c as string | null
  const hasSetup = a.versions.some((v) => v.installerFile)
  const word = hasSetup ? 'Uninstall' : 'Delete'
  const sources = a.versions.map((v) => (v.source === 'build' ? buildSource.find(a.repo, v.tag) : null)).filter((s) => s !== null)
  const ok = await ask({
    kind: 'uninstall', title: `${word} ${a.name}?`, confirm: word,
    body: hasSetup ? command ? 'This runs the uninstaller that came with the app, then removes it from your library.'
        : 'Its uninstaller wasn’t found. This removes it from your library only. Use Windows Settings, Apps to uninstall the program itself.'
      : `${a.versions.length > 1 ? `All ${a.versions.length} versions move` : 'It moves'} to the Recycle Bin, with any settings saved in its own folder.${sources.length ? ' Its source code and build files are deleted for good.' : ''}`,
    facts: [...a.versions.map((v) => ({ label: v.tag, value: v.dir || 'Installed by its own installer', mono: true })), ...sources.map((s) => ({ label: 'Build files', value: s, mono: true }))],
    commands: hasSetup && command ? [command] : undefined
  })
  if (!ok) return
  if (hasSetup && command) {
    const m = /^"([^"]+)"\s*(.*)$/.exec(command) ?? /^(.+?\.exe)\s*(.*)$/i.exec(command)
    const msi = /msiexec/i.test(command)
    const code = await runInstaller(msi ? sys.msiexec : m?.[1] ?? command, msi ? command.replace(/^.*?msiexec(\.exe)?"?\s*/i, '').replace(/\/I\s*\{/i, '/X{') : m?.[2] ?? '')
    if (![0, 3010, 1641, 1605].includes(code)) throw new UserError(`The uninstaller stopped with code ${code}. ${a.name} is still in your library.`)
  }
  for (const v of a.versions) await discard(a, v)
  for (const v of a.versions) if (v.source === 'build') await buildSource.remove(a.repo, v.tag)
  db.prepare('DELETE FROM apps WHERE id = ?').run(id)
  pushLibrary()
}
export function reveal(id: number): void {
  const v = activeOf(get(id))
  if (v.exe && existsSync(v.exe)) shell.showItemInFolder(v.exe)
  else if (v.dir && existsSync(v.dir)) void shell.openPath(v.dir)
  else throw new UserError('Its folder is missing.')
}
export function setPolicy(id: number, p: UpdatePolicy): void {
  if (!['default', 'off', 'notify', 'download', 'install'].includes(p)) throw new UserError('Unknown update option.')
  db.prepare('UPDATE apps SET update_policy = ? WHERE id = ?').run(p, id)
  pushLibrary()
}
