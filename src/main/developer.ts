import { getAccount } from './auth'
import { ownedBy } from './github'
import { DEVELOPER } from '../shared/config'
import type { RepoSummary } from '../shared/types'

/** The developer's own projects. Private ones are included only when the developer is the one signed in. */
export async function developerApps(fresh = false): Promise<RepoSummary[]> {
  const all = await ownedBy(DEVELOPER, getAccount()?.login.toLowerCase() === DEVELOPER.toLowerCase(), fresh ? 0 : undefined)
  return all.filter((r) => !r.archived && r.name.toLowerCase() !== DEVELOPER.toLowerCase() && !r.name.startsWith('.'))
}
