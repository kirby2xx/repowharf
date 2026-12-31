import { DatabaseSync } from 'node:sqlite'
import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import type { Settings } from '../shared/types'
import { oldHome } from './names'

const dir = app.getPath('userData')
/** Finish the move from an old name: index.ts has already brought the encryption key across. */
function adopt(): void {
  const now = join(dir, 'repowharf.db'), from = oldHome()
  if (existsSync(now) || !from || process.argv.includes('--self-test') || (!app.isPackaged && process.env.HUB_TEST_DATA)) return
  for (const end of ['-wal', '']) if (existsSync(from.db + end)) copyFileSync(from.db + end, now + end)
}
mkdirSync(dir, { recursive: true })
adopt()
export const db = new DatabaseSync(join(dir, 'repowharf.db'))

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS secrets (key TEXT PRIMARY KEY, value BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS http_cache (key TEXT PRIMARY KEY, etag TEXT, body TEXT NOT NULL, fetched_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS apps (
  id INTEGER PRIMARY KEY, repo TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, avatar_url TEXT NOT NULL,
  description TEXT NOT NULL, kind TEXT NOT NULL, folder TEXT NOT NULL, active_version INTEGER,
  added_at TEXT NOT NULL, last_launched TEXT, run_seconds INTEGER NOT NULL DEFAULT 0,
  latest_tag TEXT, latest_published_at TEXT, checked_at TEXT, notified_tag TEXT,
  update_policy TEXT NOT NULL DEFAULT 'default', uninstall_command TEXT
);
CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY, app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  tag TEXT NOT NULL, published_at TEXT NOT NULL, asset_name TEXT NOT NULL, dir TEXT NOT NULL, exe TEXT,
  sha256 TEXT, trusted INTEGER NOT NULL DEFAULT 0, installed_at TEXT NOT NULL, source TEXT NOT NULL, installer_file TEXT,
  UNIQUE (app_id, tag)
);
CREATE TABLE IF NOT EXISTS downloads (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS builds (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, data TEXT NOT NULL);
PRAGMA user_version = 1;
`)
db.prepare('DELETE FROM http_cache WHERE fetched_at < ?').run(Date.now() - 14 * 864e5)

// People who used the app as GitHub Hub or GitDock keep the folders their apps are already in.
const kept = (parent: string, end = '') => join(parent, ['GitHub Hub', 'GitDock'].map((n) => n + end).find((n) => existsSync(join(parent, n))) ?? `Repowharf${end}`)
const programs = join(process.env.LOCALAPPDATA ?? join(app.getPath('home'), '.local', 'share'), 'Programs')
const defaultFolder = kept(programs, ' Apps')

const defaults: Settings = {
  libraryFolders: [defaultFolder], defaultFolder, downloadsFolder: kept(app.getPath('downloads')),
  preferredAsset: 'installer', includePrerelease: false, updateMode: 'notify', updateIntervalHours: 6, concurrency: 2,
  vtAutoCheck: true, notifications: true, sidebarCollapsed: false, githubClientId: ''
}

export function getSettings(): Settings {
  const out: Record<string, unknown> = { ...defaults }
  for (const r of db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[])
    if (r.key in defaults) out[r.key] = JSON.parse(r.value)
  return out as unknown as Settings
}

export function setSettings(patch: Partial<Settings>): void {
  const put = db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in defaults) || typeof v !== typeof defaults[k as keyof Settings]) throw new Error(`Unknown setting: ${k}`)
    put.run(k, JSON.stringify(v))
  }
}

/* Secrets are encrypted with the Windows account's key (DPAPI). When encryption is missing they stay in memory only. */
const memory = new Map<string, string>()
export function setSecret(key: string, value: string | null): boolean {
  memory.delete(key)
  db.prepare('DELETE FROM secrets WHERE key = ?').run(key)
  if (value === null) return true
  memory.set(key, value)
  if (!safeStorage.isEncryptionAvailable()) return false
  db.prepare('INSERT INTO secrets VALUES (?, ?)').run(key, safeStorage.encryptString(value))
  return true
}
export function getSecret(key: string): string | null {
  if (memory.has(key)) return memory.get(key)!
  const r = db.prepare('SELECT value FROM secrets WHERE key = ?').get(key) as { value: Uint8Array } | undefined
  if (!r || !safeStorage.isEncryptionAvailable()) return null
  try {
    const v = safeStorage.decryptString(Buffer.from(r.value))
    memory.set(key, v)
    return v
  } catch { return null }
}
