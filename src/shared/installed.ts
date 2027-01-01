import { DEVELOPER } from './config'

export interface PcApp { name: string; publisher: string; urls: string[] }
export interface Wanted { fullName: string; homepage: string | null }

export const squash = (s: string) => s.toLowerCase().replace(/\+/g, 'plus').replace(/#/g, 'sharp').replace(/[^a-z0-9]/g, '')
/** "Vault Player 1.17.0 (x64)" becomes "vaultplayer". */
export const plainName = (s: string) =>
  squash(s.replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/[\s_-]+(version\s+|v)?\d+(\.\d+)+.*$/i, '').replace(/\s+(x64|x86|win64|win32|64-?bit|32-?bit|user|setup)\b.*$/i, '')) || squash(s)

/* Addresses shared by many unrelated projects prove nothing. */
const SHARED = /(^|\.)(github\.com|github\.io|gitlab\.com|sourceforge\.net|microsoft\.com|google\.com|readthedocs\.io|discord\.(gg|com)|patreon\.com|twitter\.com|x\.com|youtube\.com|wikipedia\.org|electronjs\.org)$/
const host = (u: string) => { try { return new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, '') } catch { return '' } }

/** How sure it is that an app Windows lists is this project: 2 has evidence, 1 is only a matching name, 0 is no match. */
export function matchApp(repo: Wanted, app: PcApp): 0 | 1 | 2 {
  const [owner, name] = repo.fullName.split('/'), o = squash(owner), n = squash(name), full = repo.fullName.toLowerCase()
  const links = app.urls.map((u) => u.toLowerCase())
  const points = links.map((u) => /github\.com\/([\w.-]+\/[\w.-]+?)(\.git)?([/?#]|$)/.exec(u)?.[1]).filter(Boolean)
  if (points.includes(full)) return 2
  if (n.length < 3 || plainName(app.name) !== n) return 0
  // It names another repository, so this one is a fork or a namesake.
  if (points.length) return points.some((p) => p!.split('/')[0] === owner.toLowerCase()) ? 2 : 0
  if (o === n || owner.toLowerCase() === DEVELOPER.toLowerCase()) return 2
  const home = repo.homepage ? host(repo.homepage) : ''
  if (home && !SHARED.test(home) && links.some((u) => host(u) === home)) return 2
  const p = squash(app.publisher)
  return o.length >= 4 && p.length >= 4 && (p.includes(o) || o.includes(p)) ? 2 : 1
}
