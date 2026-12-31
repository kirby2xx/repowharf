import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** Where the app kept its data under its earlier names, newest name first. */
export function oldHome(): { dir: string; db: string } | null {
  for (const [name, file] of [['GitDock', 'gitdock.db'], ['GitHub Hub', 'github-hub.db']]) {
    const dir = join(app.getPath('appData'), name), db = join(dir, file)
    if (existsSync(db)) return { dir, db }
  }
  return null
}
