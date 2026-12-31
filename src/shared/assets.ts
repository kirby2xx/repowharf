import type { AssetKind, ReleaseAsset } from './types'

const NOT_WINDOWS = /(^|[^a-z])(mac(os|osx)?|osx|darwin|apple|linux|ubuntu|debian|fedora|appimage|flatpak|android|ios|freebsd|musl|gnu(?!plot))([^a-z]|$)/i
const NOT_AN_APP = /(symbols?|[-_.]pdb|debug|dbg|source|[-_.]src([-_.]|$)|checksums?|sha256|sha512|sbom|headers|[-_.]dev([-_.]|$)|sdk|docs?[-_.]|\bapi\b|blockmap|firmware)/i
const WINDOWS = /(windows|win(32|64|10|11)?([^a-z]|$)|msvc|mingw|pc-windows)/i
const PORTABLE = /(portable|no[-_]?install|standalone)/i
const INSTALLER = /(setup|install(er)?)/i

export function assetKind(name: string): AssetKind {
  const m = /\.(exe|msi|zip)$/i.exec(name)
  return m ? (m[1].toLowerCase() as AssetKind) : 'other'
}

export function assetArch(name: string): ReleaseAsset['arch'] {
  if (/(arm64|aarch64)/i.test(name)) return 'arm64'
  if (/(x86[-_]64|x64|amd64|win64|64[-_]?bit)/i.test(name)) return 'x64'
  if (/(x86|i[3-6]86|ia32|win32|32[-_]?bit)/i.test(name)) return 'x86'
  return null
}

export const looksLikeInstaller = (name: string) => INSTALLER.test(name) && !PORTABLE.test(name)
export const looksPortable = (name: string) => PORTABLE.test(name)

/** Classify a release asset. A ZIP with no platform in its name counts as possibly-Windows, with a low score. */
export function classify(
  name: string, machine: string, prefer: 'installer' | 'portable'
): Pick<ReleaseAsset, 'kind' | 'arch' | 'windows' | 'score'> {
  const kind = assetKind(name)
  const arch = assetArch(name)
  if (kind === 'other') return { kind, arch, windows: false, score: 0 }
  // "win" sits inside "darwin", so the exclusion runs first.
  if (kind === 'zip' && NOT_WINDOWS.test(name) && !/(^|[^r])win/i.test(name)) return { kind, arch, windows: false, score: 0 }
  let score = kind === 'zip' ? (WINDOWS.test(name) || PORTABLE.test(name) ? 60 : 25) : 70
  if (NOT_AN_APP.test(name)) score -= 45
  if (arch === 'arm64') score += machine === 'arm64' ? 25 : -60
  else if (arch === 'x64') score += machine === 'arm64' ? 5 : 20
  else if (arch === 'x86') score -= 5
  const installer = kind === 'msi' || (kind === 'exe' && looksLikeInstaller(name))
  const portable = kind === 'zip' || looksPortable(name)
  if (prefer === 'installer') score += installer ? 15 : 0
  else score += portable ? 25 : 0
  if (kind === 'msi') score -= 3
  return { kind, arch, windows: score > 0, score: Math.max(score, 0) }
}

/** The same file name with its version numbers removed, so "App-1.2-x64.zip" matches "App-1.3-x64.zip". */
export const nameShape = (name: string) =>
  name.toLowerCase().replace(/(x86[-_]64|x64|x86|win32|win64|arm64|aarch64|amd64)/g, (s) => s.replace(/\d/g, (d) => String.fromCharCode(97 + +d)))
    .replace(/v?\d+([._-]\d+)*/g, '#')

export function matchPrevious(previous: string, assets: ReleaseAsset[], recommendedId: number | null): ReleaseAsset | null {
  const shape = nameShape(previous)
  return assets.find((a) => a.kind !== 'other' && nameShape(a.name) === shape)
    ?? assets.find((a) => a.id === recommendedId) ?? null
}
