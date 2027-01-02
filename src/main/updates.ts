import { Notification } from 'electron'
import { db, getSettings } from './db'
import { releases, repo as fetchRepo } from './github'
import { get, list, pushLibrary } from './library'
import { start } from './downloads'
import { checkFleet, fleet, updateFleet } from './fleet'
import { DEVELOPER } from '../shared/config'
import { matchPrevious } from '../shared/assets'
import { emit, message, UserError } from './bus'
import type { LibraryApp } from '../shared/types'

/** Newest release that has something this PC can run. */
async function newest(a: LibraryApp) {
  const pre = getSettings().includePrerelease || /(alpha|beta|rc|nightly|pre)/i.test(a.versions.find((v) => v.id === a.activeVersion)?.tag ?? '')
  return (await releases(a.repo, 0)).filter((r) => r.recommendedId && (pre || !r.prerelease)).sort((x, y) => y.publishedAt.localeCompare(x.publishedAt))[0]
}

async function startUpdate(a: LibraryApp, hold: boolean): Promise<void> {
  const r = await newest(a), current = a.versions.find((v) => v.id === a.activeVersion)
  if (!r) throw new UserError(`No Windows release was found for ${a.name}.`)
  const asset = matchPrevious(current?.assetName ?? '', r.assets, r.recommendedId)
  if (!asset) throw new UserError(`${r.tag} has no Windows download.`)
  start({ repo: await fetchRepo(a.repo), tag: r.tag, publishedAt: r.publishedAt, asset, folder: getSettings().libraryFolders.includes(a.folder) ? a.folder : undefined, action: 'install', exeMode: 'auto', hold })
}
export const update = (id: number) => { const a = get(id); return ownApp(a.repo) ? updateFleet([fleetName(a.repo)]) : startUpdate(a, false) }
/** The developer's own apps are looked after by fleet.ts. */
const ownApp = (repo: string) => repo.toLowerCase().startsWith(`${DEVELOPER.toLowerCase()}/`)
const fleetName = (repo: string) => fleet().apps.find((a) => a.repo.fullName.toLowerCase() === repo.toLowerCase())?.repo.fullName ?? repo

let checking = false
export async function check(id?: number): Promise<number> {
  if (checking) return 0
  if (id && ownApp(get(id).repo)) { await checkFleet(true); if (fleet().error) throw new UserError(fleet().error!); return get(id).updateAvailable ? 1 : 0 }
  checking = true
  const s = getSettings()
  let found = 0
  let failure: unknown = null
  try {
    for (const a of id ? [get(id)] : list().filter((x) => x.updatePolicy !== 'off' && !ownApp(x.repo))) {
      try {
        const r = await newest(a)
        db.prepare('UPDATE apps SET latest_tag = ?, latest_published_at = ?, checked_at = ? WHERE id = ?').run(r?.tag ?? null, r?.publishedAt ?? null, new Date().toISOString(), a.id)
      } catch (e) {
        failure = e
        if (e instanceof UserError && ['rate', 'offline', 'auth'].includes(e.code ?? '')) break
        continue
      }
      const now = get(a.id)
      if (!now.updateAvailable) continue
      found++
      const told = (db.prepare('SELECT notified_tag AS t FROM apps WHERE id = ?').get(a.id) as { t: string | null }).t
      if (told === now.latestTag) continue
      db.prepare('UPDATE apps SET notified_tag = ? WHERE id = ?').run(now.latestTag, a.id)
      const mode = now.updatePolicy === 'default' ? s.updateMode : now.updatePolicy
      // Installers are never started unattended: they wait, downloaded, for a click.
      if (mode === 'download' || mode === 'install') await startUpdate(now, mode === 'download' || now.kind === 'installer').catch(() => {})
      if (s.notifications && Notification.isSupported())
        new Notification({ title: `${now.name} ${now.latestTag} is out`, body: mode === 'notify' ? 'Open Repowharf to update.' : 'Repowharf is downloading it.' }).show()
    }
  } finally { checking = false; pushLibrary() }
  if (failure) { if (id || !found) throw failure; emit('toast', { tone: 'bad', text: message(failure) }) }
  return found
}

let last = 0
export function schedule(): void {
  const tick = () => {
    const h = getSettings().updateIntervalHours
    if (!h || Date.now() - last < h * 36e5) return
    last = Date.now()
    check().catch(() => {})
  }
  setTimeout(tick, 8000)
  setInterval(tick, 5 * 60_000)
}
