import type { Wanted } from './installed'

export interface RepoSummary {
  id: number; fullName: string; owner: string; name: string; description: string
  stars: number; forks: number; openIssues: number; language: string | null; topics: string[]
  avatarUrl: string; createdAt: string; pushedAt: string; license: string | null; archived: boolean; private: boolean
  homepage: string | null; defaultBranch: string; htmlUrl: string
}
export type AssetKind = 'exe' | 'msi' | 'zip' | 'other'
export interface ReleaseAsset {
  id: number; name: string; size: number; downloads: number; url: string; apiUrl: string
  /** SHA-256 published by GitHub, when it has one. */
  sha256: string | null
  blob?: string | null
  kind: AssetKind; arch: 'x64' | 'x86' | 'arm64' | null; windows: boolean; score: number
}
export interface Release {
  id: number; tag: string; name: string; body: string; prerelease: boolean; publishedAt: string
  assets: ReleaseAsset[]; recommendedId: number | null
}
export interface Readme { path: string; text: string }
export interface TreeEntry { path: string; type: 'dir' | 'file'; size: number }
export interface Tree { ref: string; entries: TreeEntry[]; truncated: boolean }
export interface FileContent { path: string; size: number; kind: 'text' | 'image' | 'binary' | 'large'; text?: string; dataUrl?: string }
export interface SearchQuery {
  text: string; language: string; topic: string; sort: 'best' | 'stars' | 'updated'; page: number
}
export interface SearchResult { total: number; items: RepoSummary[] }

export type ExeMode = 'auto' | 'portable' | 'installer'
export type DownloadStatus =
  | 'queued' | 'downloading' | 'paused' | 'verifying' | 'scanning' | 'flagged' | 'installing' | 'done' | 'failed'
export interface VtReport {
  status: 'clean' | 'flagged' | 'unknown' | 'pending' | 'error'
  malicious: number; suspicious: number; engines: number; link: string; message?: string
}
export interface Download {
  id: string; repo: string; tag: string; publishedAt: string; assetName: string; url: string; private: boolean
  expectedSha256: string | null; expectedBlob?: string | null; avatarUrl: string; description: string
  folder: string; action: 'install' | 'save'; exeMode: ExeMode
  status: DownloadStatus; received: number; total: number; speed: number; eta: number | null
  sha256: string | null; verified: boolean; vt: VtReport | null; error: string | null
  file: string | null; createdAt: string; note: string | null
  /** Stop after downloading and wait for the person to press Install. */
  hold: boolean
}
export interface StartDownload {
  repo: RepoSummary; tag: string; publishedAt: string; asset: ReleaseAsset
  folder?: string; action: 'install' | 'save'; exeMode: ExeMode; hold?: boolean
}

/** A copy of an app that is on this PC but was not installed by Repowharf. */
export interface InstalledCopy {
  name: string; exe: string | null; version: string | null
  /** False when only the name matches, so it could be a different app. */
  sure: boolean
}
/** An installer on GitHub, from a release or from a project's download folder. */
export interface FleetFile {
  version: string | null; name: string; size: number; url: string; apiUrl: string
  sha256: string | null; /** Git's own fingerprint, for files kept in the code. */ blob: string | null; publishedAt: string; notes: string
}
export interface FleetApp {
  repo: RepoSummary; file: FleetFile | null; self: boolean; here: boolean; have: string | null; exe: string | null; admin: boolean
  update: boolean; open: boolean; step: 'queued' | 'downloading' | 'installing' | null; progress: number; error: string | null; done: string | null
}
export interface Fleet { apps: FleetApp[]; checking: boolean; checkedAt: string | null; error: string | null }
export type AppKind = 'portable' | 'installer'
export interface AppVersion {
  id: number; tag: string; publishedAt: string; assetName: string; dir: string; exe: string | null
  sha256: string | null; trusted: boolean; installedAt: string; source: 'release' | 'build'; installerFile: string | null
}
export type UpdatePolicy = 'default' | UpdateMode | 'off'
export interface LibraryApp {
  id: number; repo: string; name: string; avatarUrl: string; description: string; kind: AppKind
  folder: string; activeVersion: number | null; addedAt: string; lastLaunched: string | null; runSeconds: number
  latestTag: string | null; latestPublishedAt: string | null; checkedAt: string | null
  updatePolicy: UpdatePolicy; updateAvailable: boolean; running: boolean; moving: boolean; missing: boolean; versions: AppVersion[]
}

export interface ToolCheck { name: string; command: string; version: string | null; url: string }
export interface BuildStep { label: string; command: string; enabled: boolean }
export interface BuildPlan { type: string; label: string; manifest: string; steps: BuildStep[]; tools: ToolCheck[]; note: string | null }
export type BuildStatus = 'fetching' | 'ready' | 'unsupported' | 'awaiting' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export interface Build {
  id: string; repo: string; ref: string; avatarUrl: string; description: string; dir: string; status: BuildStatus
  plans: BuildPlan[]; error: string | null; artifacts: string[]; createdAt: string; step: string | null
}

export type UpdateMode = 'notify' | 'download' | 'install'
export interface Settings {
  libraryFolders: string[]; defaultFolder: string; downloadsFolder: string
  preferredAsset: 'installer' | 'portable'; includePrerelease: boolean
  updateMode: UpdateMode; updateIntervalHours: number; concurrency: number
  vtAutoCheck: boolean; notifications: boolean; sidebarCollapsed: boolean; githubClientId: string
}
export interface Account { login: string; name: string | null; avatarUrl: string; persisted: boolean }
export interface RateLimit { limit: number; remaining: number; reset: number }
export interface DeviceCode { userCode: string; verificationUri: string; expiresIn: number }
export interface SelfUpdate {
  status: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error'
  version: string | null; percent: number; error: string | null
}
export interface AppState {
  selfUpdate: SelfUpdate
  fleet: Fleet
  settings: Settings; account: Account | null; hasVtKey: boolean; library: LibraryApp[]; downloads: Download[]
  builds: Build[]; approvals: ApprovalRequest[]; rate: RateLimit | null; version: string; platform: string
}
export interface ApprovalRequest {
  id: string; kind: 'launch' | 'install' | 'build' | 'uninstall' | 'flagged'
  title: string; body: string; confirm: string; facts: { label: string; value: string; tone?: 'good' | 'bad' | 'warn'; mono?: boolean }[]
  commands?: string[]
  /** A second way to say yes, such as "Skip open apps". */
  alt?: string
}

export interface Api {
  'app:state': () => AppState
  'app:openExternal': (url: string) => void
  'self:check': () => void
  'self:download': () => void
  'self:install': () => void
  'gh:search': (q: SearchQuery) => SearchResult
  'gh:repo': (repo: string) => RepoSummary
  'gh:releases': (repo: string) => Release[]
  'gh:readme': (repo: string) => Readme | null
  'gh:refs': (repo: string) => { branches: string[]; tags: string[] }
  'gh:tree': (repo: string, ref: string) => Tree
  'gh:file': (repo: string, ref: string, path: string) => FileContent
  'gh:windowsReady': (repos: string[]) => Record<string, boolean>
  'gh:mine': (kind: 'starred' | 'owned') => RepoSummary[]
  'fleet:open': () => void
  'fleet:check': () => void
  'fleet:look': () => void
  'fleet:update': (repos: string[]) => void
  'fleet:install': (repo: string) => string
  'pc:installed': (repos: Wanted[]) => Record<string, InstalledCopy>
  'pc:open': (repo: Wanted) => void
  'gh:isStarred': (repo: string) => boolean
  'gh:setStarred': (repo: string, on: boolean) => void
  'auth:token': (token: string) => Account
  'auth:cli': () => Account
  'auth:deviceStart': () => DeviceCode
  'auth:deviceCancel': () => void
  'auth:signOut': () => void
  'dl:start': (d: StartDownload) => string
  'dl:pause': (id: string) => void
  'dl:resume': (id: string) => void
  'dl:remove': (id: string) => void
  'dl:reveal': (id: string) => void
  'dl:install': (id: string) => void
  'dl:vtUpload': (id: string) => void
  'dl:clearFinished': () => void
  'lib:launch': (id: number) => void
  'lib:stop': (id: number) => void
  'lib:candidates': (id: number) => string[]
  'lib:setExe': (id: number, exe: string) => void
  'lib:browseExe': (id: number) => void
  'lib:useVersion': (id: number, versionId: number) => void
  'lib:removeVersion': (id: number, versionId: number) => void
  'lib:uninstall': (id: number) => void
  'lib:reveal': (id: number) => void
  'lib:move': (id: number, folder: string) => void
  'lib:setPolicy': (id: number, p: UpdatePolicy) => void
  'lib:checkUpdates': (id?: number) => number
  'lib:update': (id: number) => void
  'build:start': (repo: RepoSummary, ref: string) => string
  'build:run': (id: string, planIndex: number, steps: BuildStep[]) => void
  'build:cancel': (id: string) => void
  'build:remove': (id: string) => void
  'build:log': (id: string) => string
  'build:reveal': (id: string) => void
  'build:recheck': (id: string) => void
  'build:addToLibrary': (id: string, artifact: string) => number
  'set:update': (patch: Partial<Settings>) => void
  'set:pickFolder': (title: string) => string | null
  'set:vtKey': (key: string | null) => void
  'approval:answer': (id: string, ok: boolean, alt?: boolean) => void
}
export interface Events {
  state: Partial<AppState>
  buildLog: { id: string; chunk: string }
  toast: { tone: 'info' | 'good' | 'bad'; text: string; appId?: number }
  device: { ok: boolean; error?: string }
}
export type Result<T> = { ok: true; data: T } | { ok: false; error: string; code?: string }
