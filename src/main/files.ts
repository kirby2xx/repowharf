import { createReadStream, createWriteStream, type Dirent } from 'node:fs'
import { mkdir, open, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createHash, type Hash } from 'node:crypto'
import yauzl from 'yauzl'
import { UserError } from './bus'
import { isWindows } from './proc'
import { looksLikeInstaller } from '../shared/assets'

/** Turn a repo name, tag or file name into something safe to use as one path segment on Windows. */
export function segment(s: string): string {
  const out = s.replace(/[^\w.+-]+/g, '_').replace(/^\.+|[. ]+$/g, '').slice(0, 100) || '_'
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(out) ? `_${out}` : out
}
export const inside = (parent: string, child: string) => {
  const r = relative(resolve(parent), resolve(child))
  return r !== '' && r !== '..' && !r.startsWith('..' + sep) && !/^[a-z]:|^[\\/]/i.test(r)
}
export const exists = (p: string) => stat(p).then(() => true, () => false)

export async function hashInto(hash: Hash, file: string): Promise<void> {
  for await (const c of createReadStream(file)) hash.update(c as Buffer)
}
/** Git's fingerprint for a file, as GitHub lists it: SHA-1 over a short header and the contents. */
export const gitBlob = (size: number) => createHash('sha1').update(`blob ${size}\0`)

export async function sha256(file: string): Promise<string> {
  const h = createHash('sha256')
  await hashInto(h, file)
  return h.digest('hex')
}

/** Mark a file as downloaded from the internet, as browsers do, so SmartScreen and antivirus treat it that way. */
export async function markFromWeb(file: string, url: string): Promise<void> {
  if (isWindows) await writeFile(`${file}:Zone.Identifier`, `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${url}\r\n`).catch(() => {})
}

const MAX_BYTES = 40e9, MAX_ENTRIES = 300_000

/** Unpack a ZIP. Entries that would land outside the target, and symbolic links, are refused. */
export function unzip(file: string, target: string, opts: { strip?: number; markUrl?: string } = {}): Promise<void> {
  return new Promise((done, reject) => {
    yauzl.open(file, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => {
      if (err || !zip) return reject(new UserError(`This ZIP can't be opened: ${err?.message ?? 'unknown error'}`))
      let bytes = 0, count = 0
      const stop = (e: unknown) => { zip.close(); reject(e) }
      zip.on('error', (e: Error) => stop(new UserError(/relative path|absolute path/.test(e.message) ? 'This ZIP tries to write outside its folder, so it was not unpacked.' : `This ZIP is damaged: ${e.message}`)))
      zip.on('end', () => done())
      zip.on('entry', (e: yauzl.Entry) => {
        void (async () => {
          if (++count > MAX_ENTRIES || (bytes += e.uncompressedSize) > MAX_BYTES) throw new UserError('This ZIP is too large to unpack safely.')
          const parts = e.fileName.split('/').slice(opts.strip ?? 0)
          const rel = parts.join('/')
          const mode = (e.externalFileAttributes >>> 16) & 0o170000
          if (!rel || mode === 0o120000) return zip.readEntry()
          const to = resolve(target, rel)
          if (/[:\0]/.test(rel) || !inside(target, to)) throw new UserError(`This ZIP tries to write outside its folder (${e.fileName}).`)
          if (e.fileName.endsWith('/')) { await mkdir(to, { recursive: true }); return zip.readEntry() }
          await mkdir(dirname(to), { recursive: true })
          const stream = await new Promise<NodeJS.ReadableStream>((ok, no) => zip.openReadStream(e, (x, s) => (x || !s ? no(x) : ok(s))))
          await pipeline(stream, createWriteStream(to))
          if (opts.markUrl && /\.(exe|msi|bat|cmd|ps1|dll)$/i.test(to)) await markFromWeb(to, opts.markUrl)
          zip.readEntry()
        })().catch(stop)
      })
      zip.readEntry()
    })
  })
}

export async function walk(dir: string, depth: number, visit: (path: string, e: Dirent, level: number) => boolean | void, level = 0): Promise<void> {
  let entries: Dirent[]
  try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (visit(p, e, level) !== false && e.isDirectory() && level < depth) await walk(p, depth, visit, level + 1)
  }
}

const HELPER = /(unins|uninstall|crash|helper|vc_?redist|dotnet|dxsetup|update(r)?\.exe|elevate|notification|7z|ffmpeg|ffprobe|createdump|apphost|cefsubprocess|subprocess|test)/i
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Programs in a folder, most likely main program first. */
export async function findPrograms(dir: string, name: string): Promise<string[]> {
  const found: { p: string; s: number }[] = []
  const want = norm(name)
  await walk(dir, 5, (p, e, level) => {
    if (e.isDirectory()) return e.name !== 'node_modules'
    if (extname(e.name).toLowerCase() !== '.exe') return
    const n = norm(basename(e.name, extname(e.name)))
    let s = 100 - level * 12
    if (n === want) s += 80
    else if (want.includes(n) || n.includes(want)) s += 45
    if (HELPER.test(e.name)) s -= 90
    if (looksLikeInstaller(e.name)) s -= 50
    found.push({ p, s })
  })
  const sized = await Promise.all(found.slice(0, 200).map(async (f) => ({ ...f, s: f.s + Math.min(15, Math.log2((await stat(f.p)).size / 1e5 + 1)) })))
  return sized.sort((a, b) => b.s - a.s).map((f) => f.p)
}

export type InstallerTech = 'nsis' | 'inno' | 'wix' | 'squirrel' | null
/** Read markers left in an EXE by the common installer builders. */
export async function installerTech(file: string): Promise<InstallerTech> {
  const h = await open(file, 'r')
  try {
    const { size } = await h.stat()
    const buf = Buffer.alloc(Math.min(size, 6 << 20))
    await h.read(buf, 0, buf.length, 0)
    if (buf.includes('Nullsoft.NSIS') || buf.includes('NullsoftInst')) return 'nsis'
    if (buf.includes('Inno Setup') || buf.includes('JR.Inno.Setup')) return 'inno'
    if (buf.includes('.wixburn')) return 'wix'
    if (buf.includes('SquirrelTemp') || buf.includes(Buffer.from('SquirrelTemp', 'utf16le'))) return 'squirrel'
    return null
  } finally { await h.close() }
}
export const removeDir = (d: string) => rm(d, { recursive: true, force: true, maxRetries: 3 })
