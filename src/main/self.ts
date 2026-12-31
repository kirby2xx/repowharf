import { app, Notification } from 'electron'
import updaterModule from 'electron-updater'
import { getSettings } from './db'
import { emit, message, UserError } from './bus'
import { listBuilds } from './builds'
import type { SelfUpdate } from '../shared/types'

/* Updates Repowharf itself from the releases of its own repository. Nothing downloads or installs without a click. */
const { autoUpdater } = updaterModule
const enabled = app.isPackaged || !!process.env.HUB_TEST_UPDATES
autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = false
autoUpdater.logger = null
if (!app.isPackaged) autoUpdater.forceDevUpdateConfig = enabled

let state: SelfUpdate = { status: 'idle', version: null, percent: 0, error: null }
export const selfUpdate = () => state
const set = (p: Partial<SelfUpdate>) => { state = { ...state, ...p }; emit('state', { selfUpdate: state }) }
const explain = (e: unknown) => {
  const m = message(e)
  if (/404|no published versions|latest\.yml/i.test(m)) return 'No update has been published on GitHub yet.'
  if (/ERR_|ENOTFOUND|ECONN|ETIMEDOUT|network/i.test(m)) return "Can't reach GitHub. Check your internet connection."
  if (/sha512|checksum/i.test(m)) return 'The update arrived damaged, so it was not used. Try again.'
  return m.split('\n')[0].slice(0, 200)
}

autoUpdater.on('download-progress', (p) => set({ status: 'downloading', percent: p.percent / 100 }))
autoUpdater.on('error', () => {}) // each call below reports its own failure

export async function checkSelf(quiet = false): Promise<void> {
  if (['checking', 'downloading', 'ready'].includes(state.status)) return
  if (!enabled) { if (quiet) return; throw new UserError('Updates only work in the installed app.') }
  const before = state.version
  set({ status: 'checking', error: null })
  try {
    const r = await autoUpdater.checkForUpdates()
    if (!r?.isUpdateAvailable) return set({ status: 'none', version: null })
    set({ status: 'available', version: r.updateInfo.version })
    if (quiet && before !== state.version && getSettings().notifications && Notification.isSupported())
      new Notification({ title: `Repowharf ${state.version} is out`, body: 'Press Update in the sidebar to get it.' }).show()
  } catch (e) { set(quiet ? { status: 'idle' } : { status: 'error', error: explain(e) }) }
}

export async function downloadSelf(): Promise<void> {
  if (state.status !== 'available') return
  set({ status: 'downloading', percent: 0, error: null })
  try { await autoUpdater.downloadUpdate(); set({ status: 'ready', percent: 1 }) } catch (e) {
    set({ status: 'available' })
    throw new UserError(explain(e))
  }
}

export function installSelf(): void {
  if (state.status !== 'ready') return
  if (listBuilds().some((b) => b.status === 'running')) throw new UserError('A build is still running. Wait for it, or stop it, then update.')
  autoUpdater.quitAndInstall(true, true)
}

export function scheduleSelf(): void {
  setTimeout(() => void checkSelf(true), 5000)
  setInterval(() => { if (getSettings().updateIntervalHours) void checkSelf(true) }, 6 * 36e5)
}
