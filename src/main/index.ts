import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron'
import { join } from 'node:path'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { oldHome } from './names'
import type { Api, AppState, Result, Settings } from '../shared/types'

if (!app.isPackaged && process.env.HUB_TEST_DATA) app.setPath('userData', process.env.HUB_TEST_DATA)
const testing = process.argv.includes('--self-test')
if (testing) app.setPath('userData', mkdtempSync(join(tmpdir(), 'repowharf-test-')))
else if (process.platform === 'win32') {
  // Chromium keeps the key for saved sign-ins in "Local State" and reads it before the app is ready, so it has to come across first.
  const home = app.getPath('userData'), key = join(oldHome()?.dir ?? '', 'Local State')
  if (!existsSync(join(home, 'repowharf.db')) && oldHome() && existsSync(key)) { mkdirSync(home, { recursive: true }); copyFileSync(key, join(home, 'Local State')) }
}
if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(main)

async function main(): Promise<void> {
  const [{ db: _db, getSettings, setSettings, getSecret, setSecret }, bus, gh, auth, dl, lib, upd, builds, self, pc, fl] = await Promise.all([
    import('./db'), import('./bus'), import('./github'), import('./auth'), import('./downloads'), import('./library'), import('./updates'), import('./builds'), import('./self'), import('./installed'), import('./fleet')])
  app.setAppUserModelId('app.githubhub.desktop')
  auth.restore(); dl.restoreDownloads(); builds.restoreBuilds(); fl.restoreFleet()

  const state = (): AppState => ({
    selfUpdate: self.selfUpdate(), fleet: fl.fleet(),
    settings: getSettings(), account: auth.getAccount(), hasVtKey: !!getSecret('virustotal'), library: lib.list(), downloads: dl.listDownloads(),
    builds: builds.listBuilds(), approvals: bus.approvals(), rate: gh.rate, version: app.getVersion(), platform: process.platform
  })
  const openExternal = (url: string) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url) && URL.canParse(url)) void shell.openExternal(url)
  }

  const handlers: { [K in keyof Api]: (...a: Parameters<Api[K]>) => ReturnType<Api[K]> | Promise<ReturnType<Api[K]>> } = {
    'app:state': state,
    'app:openExternal': openExternal,
    'self:check': () => self.checkSelf(), 'self:download': self.downloadSelf, 'self:install': self.installSelf,
    'gh:search': gh.search, 'gh:repo': gh.repo, 'gh:releases': (r) => gh.releases(r), 'gh:readme': gh.readme, 'gh:refs': gh.refs,
    'gh:tree': gh.tree, 'gh:file': gh.file, 'gh:windowsReady': gh.windowsReady, 'gh:mine': gh.mine, 'gh:isStarred': gh.isStarred, 'gh:setStarred': gh.setStarred,
    'fleet:open': fl.openFleet, 'fleet:check': () => fl.checkFleet(true), 'fleet:look': fl.look, 'fleet:update': fl.updateFleet, 'fleet:install': fl.installFleet, 'pc:installed': pc.installedCopies, 'pc:open': pc.openInstalled,
    'auth:token': auth.signInWithToken, 'auth:cli': auth.signInWithCli, 'auth:deviceStart': auth.startDevice, 'auth:deviceCancel': auth.cancelDevice, 'auth:signOut': auth.signOut,
    'dl:start': dl.start, 'dl:pause': dl.pause, 'dl:resume': dl.resume, 'dl:remove': dl.remove, 'dl:reveal': dl.revealDownload,
    'dl:install': dl.installNow, 'dl:vtUpload': dl.vtUpload, 'dl:clearFinished': dl.clearFinished,
    'lib:launch': lib.launch, 'lib:stop': lib.stop, 'lib:candidates': lib.candidates, 'lib:setExe': lib.setExe, 'lib:browseExe': lib.browseExe,
    'lib:useVersion': lib.useVersion, 'lib:removeVersion': lib.removeVersion, 'lib:uninstall': lib.uninstall, 'lib:reveal': lib.reveal, 'lib:move': lib.move,
    'lib:setPolicy': lib.setPolicy, 'lib:checkUpdates': upd.check, 'lib:update': upd.update,
    'build:start': builds.startBuild, 'build:run': builds.run, 'build:cancel': builds.cancel, 'build:remove': builds.removeBuild, 'build:log': builds.log,
    'build:reveal': builds.revealBuild, 'build:recheck': builds.recheck, 'build:addToLibrary': builds.addToLibrary,
    'set:update': (patch: Partial<Settings>) => {
      const cur = getSettings()
      const folders = patch.libraryFolders ?? cur.libraryFolders
      if (!Array.isArray(folders) || !folders.length) throw new bus.UserError('Keep at least one library folder.')
      if (!folders.includes(patch.defaultFolder ?? cur.defaultFolder)) patch = { ...patch, defaultFolder: folders[0] }
      setSettings(patch)
      bus.emit('state', { settings: getSettings() })
    },
    'set:pickFolder': async (title: string) => {
      const r = await dialog.showOpenDialog(win!, { title: String(title), properties: ['openDirectory', 'createDirectory'] })
      if (r.canceled) return null
      await mkdir(r.filePaths[0], { recursive: true })
      return r.filePaths[0]
    },
    'set:vtKey': (key: string | null) => {
      const k = key === null ? null : String(key).trim()
      if (k !== null && !/^[a-f0-9]{64}$/i.test(k)) throw new bus.UserError('A VirusTotal API key is 64 letters and numbers.')
      setSecret('virustotal', k)
      bus.emit('state', { hasVtKey: k !== null })
    },
    'approval:answer': bus.answer
  }

  const page = process.env.ELECTRON_RENDERER_URL && !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : null
  const trusted = (url: string) => (page ? url.startsWith(page) : url.startsWith('file://') && url.split(/[?#]/)[0].endsWith('/renderer/index.html'))
  ipcMain.handle('api', async (e, channel: string, args: unknown[]): Promise<Result<unknown>> => {
    if (!e.senderFrame || e.senderFrame !== e.sender.mainFrame || !trusted(e.senderFrame.url)) return { ok: false, error: 'Refused.' }
    if (!Object.hasOwn(handlers, channel)) return { ok: false, error: `Unknown request: ${channel}` }
    try { return { ok: true, data: await (handlers as unknown as Record<string, (...a: unknown[]) => unknown>)[channel](...args) } } catch (err) {
      if (!(err instanceof bus.UserError)) console.error(channel, err)
      return { ok: false, error: bus.message(err), code: err instanceof bus.UserError ? err.code : undefined }
    }
  })

  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  if (app.isPackaged) Menu.setApplicationMenu(null)

  let win: BrowserWindow | null = null
  const icon = join(import.meta.dirname, '../../build/icon.png')
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 940, minHeight: 620, show: false, backgroundColor: '#15121e', title: 'Repowharf',
    ...(existsSync(icon) ? { icon } : {}),
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#15121e', symbolColor: '#b9b0d0', height: 40 },
    webPreferences: { preload: join(import.meta.dirname, '../preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false }
  })
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, url) => { if (!trusted(url)) { e.preventDefault(); openExternal(url) } })
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())
  win.once('ready-to-show', () => win?.show())
  win.on('close', (e) => {
    if (builds.listBuilds().some((b) => b.status === 'running')) {
      const r = dialog.showMessageBoxSync(win!, { type: 'question', buttons: ['Keep building', 'Stop and quit'], defaultId: 0, cancelId: 0, message: 'A build is still running.', detail: 'Quitting stops it.' })
      if (r === 0) return e.preventDefault()
      builds.cancelAll()
    }
  })
  win.on('closed', () => { win = null })
  app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus() })
  app.on('window-all-closed', () => app.quit())
  if (page) await win.loadURL(page)
  else await win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  if (testing) return (await import('./selftest')).selfTest(win)
  upd.schedule()
  self.scheduleSelf()
  fl.scheduleFleet()
}
