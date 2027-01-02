import { app, shell } from 'electron'
import { existsSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { UserError } from './bus'
import { findPrograms, walk } from './files'
import { checkRepo } from './github'
import { uninstallEntries } from './library'
import { isWindows } from './proc'
import { matchApp, type PcApp, type Wanted } from '../shared/installed'
import { stampedVersion } from '../shared/version'
import type { InstalledCopy } from '../shared/types'

interface Found extends PcApp { version: string; exe: string | null; dir: string; registered: boolean; admin: boolean }
/** InstalledCopy plus what the updater needs to know. `registered` means Windows lists it, so `dir` is really the app's own folder. */
export interface Copy extends InstalledCopy { dir: string; registered: boolean; admin: boolean }

async function scan(): Promise<Found[]> {
  const out: Found[] = []
  for (const e of (await uninstallEntries()).values()) {
    if (!e.name) continue
    const exe = /\.exe$/i.test(e.icon) && !/(unins|setup|install)/i.test(basename(e.icon)) && existsSync(e.icon) ? e.icon : null
    const dir = [e.location, e.icon && dirname(e.icon)].find((d) => d && existsSync(d)) ?? ''
    // Windows keeps entries for apps whose files were deleted by hand. Those aren't installed.
    if ((e.location || e.icon) && !exe && !dir) continue
    out.push({ name: e.name, publisher: e.publisher, urls: e.urls, version: e.version, exe, dir, registered: true, admin: /^HKEY_LOCAL_MACHINE/i.test(e.key) })
  }
  // Portable apps aren't in that list, but often have a shortcut.
  if (isWindows) {
    const places = [process.env.APPDATA, process.env.ProgramData].filter(Boolean).map((p) => join(p!, 'Microsoft', 'Windows', 'Start Menu', 'Programs'))
    for (const place of [...places, app.getPath('desktop')]) {
      await walk(place, 3, (p, e) => {
        if (!e.isFile() || extname(e.name).toLowerCase() !== '.lnk') return
        try {
          const { target } = shell.readShortcutLink(p)
          if (/\.exe$/i.test(target) && !/(unins|setup|\\system32\\)/i.test(target) && existsSync(target))
            out.push({ name: basename(e.name, extname(e.name)), publisher: '', urls: [], version: '', exe: target, dir: dirname(target), registered: false, admin: false })
        } catch { /* a shortcut Windows can't read */ }
      })
    }
  }
  return out
}

let cache: { at: number; list: Promise<Found[]> } | null = null
/** What is on this PC. Nothing here leaves the PC. */
function onThisPc(): Promise<Found[]> {
  if (!cache || Date.now() - cache.at > 15_000) cache = { at: Date.now(), list: scan() }
  return cache.list
}
export const forget = () => { cache = null }

const stamped = async (exe: string | null) => {
  if (!exe) return null
  const h = await open(exe, 'r').catch(() => null)
  if (!h) return null
  try { const b = Buffer.alloc(Math.min((await h.stat()).size, 260e6)); await h.read(b, 0, b.length, 0); return stampedVersion(b) } finally { await h.close() }
}
export async function installedCopies(repos: Wanted[]): Promise<Record<string, InstalledCopy>> {
  return Object.fromEntries(Object.entries(await copies(repos)).map(([k, { name, exe, version, sure }]) => [k, { name, exe, version, sure }]))
}
export async function copies(repos: Wanted[]): Promise<Record<string, Copy>> {
  const list = await onThisPc(), out: Record<string, Copy> = {}
  for (const r of repos.slice(0, 120)) {
    checkRepo(r.fullName)
    const want = { fullName: r.fullName, homepage: typeof r.homepage === 'string' ? r.homepage : null }
    let best: Found | null = null, sure: 0 | 1 | 2 = 0
    for (const f of list) { const m = matchApp(want, f); if (m > sure) { best = f; sure = m } }
    if (!best) continue
    const exe = best.exe ?? (best.dir ? (await findPrograms(best.dir, r.fullName.split('/')[1]))[0] : undefined) ?? null
    out[r.fullName] = { name: best.name, exe, version: best.version || (sure === 2 ? await stamped(exe) : null), sure: sure === 2, dir: best.dir, registered: best.registered, admin: best.admin }
  }
  return out
}

export async function openInstalled(repo: Wanted): Promise<void> {
  // The path is looked up again here. The window never supplies it.
  forget()
  const c = (await installedCopies([repo]))[repo.fullName]
  if (!c?.exe) throw new UserError('It isn’t installed on this PC any more.')
  const error = await shell.openPath(c.exe)
  if (error) throw new UserError(`${c.name} didn't open: ${error}`)
}
