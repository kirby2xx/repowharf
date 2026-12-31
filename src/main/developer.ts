import { shell } from 'electron'
import { basename, dirname } from 'node:path'
import { existsSync } from 'node:fs'
import { getAccount } from './auth'
import { UserError } from './bus'
import { checkRepo, ownedBy } from './github'
import { uninstallEntries } from './library'
import { findPrograms } from './files'
import { DEVELOPER } from '../shared/config'
import type { InstalledCopy, RepoSummary } from '../shared/types'

/** The developer's own projects. Private ones are included only when the developer is the one signed in. */
export async function developerApps(): Promise<RepoSummary[]> {
  const all = await ownedBy(DEVELOPER, getAccount()?.login.toLowerCase() === DEVELOPER.toLowerCase())
  return all.filter((r) => !r.archived && r.name.toLowerCase() !== DEVELOPER.toLowerCase() && !r.name.startsWith('.'))
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const plain = (s: string) => norm(s.replace(/\s+(version\s+)?v?\d[\w.]*.*$/i, ''))

/** Copies that are already on this PC, found in Windows' own list of installed apps. */
export async function installedCopies(repos: string[]): Promise<Record<string, InstalledCopy>> {
  const entries = [...(await uninstallEntries()).values()]
  const out: Record<string, InstalledCopy> = {}
  for (const repo of repos.slice(0, 60).map(checkRepo)) {
    const name = repo.split('/')[1], e = entries.find((x) => x.name && plain(x.name) === norm(name))
    if (!e) continue
    const icon = /\.exe$/i.test(e.icon) && !/unins/i.test(basename(e.icon)) && existsSync(e.icon) ? e.icon : null
    const dir = e.location || (e.icon ? dirname(e.icon) : '')
    const exe = icon ?? (dir && existsSync(dir) ? (await findPrograms(dir, name))[0] : undefined)
    if (exe) out[repo] = { exe, version: e.version || null }
  }
  return out
}
export async function openInstalled(repo: string): Promise<void> {
  // The path comes from Windows' list again here, never from the window.
  const c = (await installedCopies([repo]))[repo]
  if (!c) throw new UserError('It isn’t installed on this PC any more.')
  const error = await shell.openPath(c.exe)
  if (error) throw new UserError(`${repo.split('/')[1]} didn't open: ${error}`)
}
