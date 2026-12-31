import { net, shell } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream, existsSync, type WriteStream } from 'node:fs'
import { cp, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, relative } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { db, getSettings } from './db'
import { API, checkRepo, headers } from './github'
import { ask, emit, message, UserError } from './bus'
import { exists, inside, removeDir, segment, unzip, walk } from './files'
import { addVersion, appFolder, buildSource } from './library'
import { capture, isWindows, safeEnv, sys } from './proc'
import type { Build, BuildPlan, BuildStep, RepoSummary, ToolCheck } from '../shared/types'

const items = new Map<string, Build>()
const procs = new Map<string, ChildProcess>()
const cancelled = new Set<string>()
export const listBuilds = () => [...items.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
function set(b: Build, patch: Partial<Build>): void {
  if (!items.has(b.id)) return
  Object.assign(b, patch)
  db.prepare('INSERT INTO builds VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(b.id, b.createdAt, JSON.stringify(b))
  emit('state', { builds: listBuilds() })
}
export function restoreBuilds(): void {
  for (const r of db.prepare('SELECT data FROM builds').all() as { data: string }[]) {
    const b = JSON.parse(r.data) as Build
    if (['fetching', 'running', 'awaiting'].includes(b.status)) { b.status = b.plans.length ? 'cancelled' : 'failed'; b.error = 'Repowharf closed before this finished.'; b.step = null }
    items.set(b.id, b)
  }
}
const need = (id: string) => { const b = items.get(id); if (!b) throw new UserError('That build is no longer in the list.'); return b }

/* ---------- tools ---------- */
const TOOLS: Record<string, { name: string; args: string; url: string }> = {
  node: { name: 'Node.js', args: '--version', url: 'https://nodejs.org/en/download' },
  npm: { name: 'npm', args: '--version', url: 'https://nodejs.org/en/download' },
  pnpm: { name: 'pnpm', args: '--version', url: 'https://pnpm.io/installation' },
  yarn: { name: 'Yarn', args: '--version', url: 'https://yarnpkg.com/getting-started/install' },
  bun: { name: 'Bun', args: '--version', url: 'https://bun.sh/docs/installation' },
  cargo: { name: 'Rust', args: '--version', url: 'https://www.rust-lang.org/tools/install' },
  dotnet: { name: '.NET SDK', args: '--version', url: 'https://dotnet.microsoft.com/download' },
  msbuild: { name: 'Visual Studio Build Tools', args: '-version -nologo', url: 'https://visualstudio.microsoft.com/downloads/' },
  go: { name: 'Go', args: 'version', url: 'https://go.dev/dl/' },
  cmake: { name: 'CMake', args: '--version', url: 'https://cmake.org/download/' },
  python: { name: 'Python', args: '--version', url: 'https://www.python.org/downloads/windows/' },
  java: { name: 'Java JDK', args: '-version', url: 'https://adoptium.net/' },
  mvn: { name: 'Maven', args: '--version', url: 'https://maven.apache.org/download.cgi' }
}
async function checkTool(command: string): Promise<ToolCheck> {
  const t = TOOLS[command]
  // Runs from the home folder, never from the downloaded project. The command comes from the table above.
  const out = await capture(`${command} ${t.args}`, [], { shell: true })
  return { name: t.name, command, url: t.url, version: out === null ? null : out.split('\n')[0].slice(0, 60) || 'Installed' }
}

/* ---------- detection ---------- */
type Draft = Omit<BuildPlan, 'tools'> & { need: string[] }
const step = (label: string, command: string): BuildStep => ({ label, command, enabled: true })
/* File names from a repository end up inside commands, so only plain ones are used. */
const plain = (p: string) => /^[\w .+\-/\\()]+$/.test(p)

async function detect(dir: string, name: string): Promise<Draft[]> {
  const files: string[] = []
  await walk(dir, 3, (p, e) => {
    if (e.isDirectory()) return !/^(node_modules|\.git|vendor|third_party|external|deps|tests?|examples?|samples?|docs?)$/i.test(e.name)
    const r = relative(dir, p).replace(/\\/g, '/')
    if (plain(r)) files.push(r)
  })
  files.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  const find = (re: RegExp, depth = 2) => files.filter((f) => re.test(f) && f.split('/').length <= depth)
  const read = (f: string) => readFile(join(dir, f), 'utf8').catch(() => '')
  const at = (f: string) => (dirname(f) === '.' ? '' : `cd "${dirname(f)}" && `)
  const out: Draft[] = []

  // Prefer the project named after the repository over helpers and samples beside it.
  const stem = (f: string) => basename(f, extname(f)).toLowerCase()
  const near = (f: string) => (stem(f) === name.toLowerCase() ? 0 : stem(f).startsWith(name.toLowerCase()) || name.toLowerCase().startsWith(stem(f)) ? 1 : 2)
  const projects = find(/\.(cs|vb|fs)proj$/i, 4).sort((a, b) => near(a) - near(b)), sln = find(/\.slnx?$/i)[0]
  if (projects.length) {
    const info = await Promise.all(projects.slice(0, 60).map(async (f) => ({ f, x: await read(f) })))
    const app = info.find((p) => /<OutputType>\s*WinExe/i.test(p.x)) ?? info.find((p) => /<OutputType>\s*Exe/i.test(p.x))
    if (app && /<Project[^>]*\sSdk=/i.test(app.x))
      out.push({ type: 'dotnet', label: '.NET', manifest: app.f, need: ['dotnet'], note: null, steps: [step('Build and publish', `dotnet publish "${app.f}" -c Release -o "repowharf-output"`)] })
    else if (sln || app)
      out.push({ type: 'msbuild', label: '.NET Framework', manifest: sln ?? app!.f, need: ['msbuild'], note: 'This is an older project format. Open Repowharf from a Developer Command Prompt if msbuild is not found.', steps: [step('Restore and build', `msbuild "${sln ?? app!.f}" -restore -p:Configuration=Release -m`)] })
  } else if (sln) out.push({ type: 'msbuild', label: 'Visual Studio C++', manifest: sln, need: ['msbuild'], note: 'Open Repowharf from a Developer Command Prompt if msbuild is not found.', steps: [step('Build', `msbuild "${sln}" -restore -p:Configuration=Release -m`)] })

  const cargo = find(/(^|\/)Cargo\.toml$/)[0], tauri = find(/(^|\/)tauri\.conf\.json$/, 3)[0]
  if (cargo && !tauri) out.push({ type: 'rust', label: 'Rust', manifest: cargo, need: ['cargo'], note: null, steps: [step('Build', `cargo build --release --manifest-path "${cargo}"`)] })

  const pkg = find(/(^|\/)package\.json$/)[0]
  if (pkg) {
    let scripts: Record<string, string> = {}
    try { scripts = JSON.parse(await read(pkg)).scripts ?? {} } catch { /* unreadable manifest */ }
    const here = (n: string) => files.includes(dirname(pkg) === '.' ? n : `${dirname(pkg)}/${n}`)
    const pm = here('pnpm-lock.yaml') ? 'pnpm' : here('yarn.lock') ? 'yarn' : here('bun.lock') || here('bun.lockb') ? 'bun' : 'npm'
    const script = tauri && scripts.tauri ? 'tauri build' : ['dist:win', 'build:win', 'package:win', 'dist', 'package', 'make', 'build'].find((s) => scripts[s])
    const command = script === 'tauri build' ? `${pm} run tauri ${pm === 'npm' ? '-- ' : ''}build` : `${pm} run ${script}`
    if (script) out.push({
      type: 'node', label: tauri ? 'Tauri' : 'Node.js', manifest: pkg, need: ['node', ...(pm === 'npm' ? ['npm'] : [pm]), ...(tauri ? ['cargo'] : [])],
      note: 'Installing packages also downloads and runs code from the npm registry.',
      steps: [step('Install packages', `${at(pkg)}${pm === 'npm' && here('package-lock.json') ? 'npm ci' : `${pm} install`}`), step('Build', `${at(pkg)}${command}`)]
    })
  }
  const gomod = find(/(^|\/)go\.mod$/)[0]
  if (gomod) {
    const main = find(/(^|\/)main\.go$/, 4).find((f) => dirname(f) === dirname(gomod)) ?? find(/(^|\/)cmd\/[^/]+\/main\.go$/, 4)[0]
    const root = dirname(gomod)
    const target = main ? relative(root, dirname(main)).replace(/\\/g, '/') : ''
    out.push({ type: 'go', label: 'Go', manifest: gomod, need: ['go'], note: null, steps: [step('Build', `${at(gomod)}go build -o "repowharf-output/" ./${target}`)] })
  }
  const cmake = find(/(^|\/)CMakeLists\.txt$/, 1)[0]
  if (cmake) out.push({ type: 'cmake', label: 'CMake', manifest: cmake, need: ['cmake'], note: 'Needs a C or C++ compiler, such as Visual Studio Build Tools. Libraries the project expects may need installing first.', steps: [step('Configure', 'cmake -S . -B build -DCMAKE_BUILD_TYPE=Release'), step('Build', 'cmake --build build --config Release --parallel')] })
  const gradle = find(isWindows ? /(^|\/)gradlew\.bat$/ : /(^|\/)gradlew$/, 1)[0]
  if (gradle) out.push({ type: 'gradle', label: 'Gradle', manifest: 'gradlew', need: ['java'], note: null, steps: [step('Build', isWindows ? '.\\gradlew.bat build' : 'sh ./gradlew build')] })
  else if (find(/^pom\.xml$/, 1)[0]) out.push({ type: 'maven', label: 'Maven', manifest: 'pom.xml', need: ['java', 'mvn'], note: null, steps: [step('Package', 'mvn package -DskipTests')] })
  const py = find(/^(pyproject\.toml|setup\.py|requirements\.txt)$/, 1)[0]
  if (py) {
    const pip = isWindows ? '.repowharf-venv\\Scripts\\python -m pip' : '.repowharf-venv/bin/python -m pip'
    const spec = find(/\.spec$/, 2)[0]
    out.push({
      type: 'python', label: 'Python', manifest: py, need: ['python'],
      note: spec ? null : 'This installs the project in its own environment. It has no recipe for making a Windows program.',
      steps: [step('Create environment', 'python -m venv .repowharf-venv'), step('Install', `${pip} install ${py === 'requirements.txt' ? '-r requirements.txt' : '.'}`),
        ...(spec ? [step('Make program', `${pip} install pyinstaller && ${pip.replace('pip', 'PyInstaller')} "${spec}" --distpath repowharf-output`)] : [])]
    })
  }
  return out
}

async function plansFor(dir: string, name: string): Promise<BuildPlan[]> {
  const drafts = await detect(dir, name)
  const names = [...new Set(drafts.flatMap((d) => d.need))]
  const tools = new Map((await Promise.all(names.map(checkTool))).map((t) => [t.command, t]))
  return drafts.map(({ need: n, ...d }) => ({ ...d, tools: n.map((c) => tools.get(c)!) }))
}

/* ---------- fetching source ---------- */
export function startBuild(repo: RepoSummary, ref: string): string {
  const name = checkRepo(repo.fullName)
  if (!/^[\w./+@-]{1,200}$/.test(ref) || ref.startsWith('-') || ref.includes('..')) throw new UserError('That branch or tag name is not supported.')
  const id = randomUUID().slice(0, 8)
  const b: Build = {
    id, repo: name, ref, avatarUrl: repo.avatarUrl, description: repo.description, status: 'fetching', plans: [], error: null, artifacts: [], step: null,
    dir: join(dirname(getSettings().defaultFolder), 'Repowharf Builds', id), createdAt: new Date().toISOString()
  }
  items.set(id, b)
  set(b, {})
  void fetchSource(b).catch((e) => set(b, { status: 'failed', error: message(e) }))
  return id
}
const src = (b: Build) => join(b.dir, 'src')

async function fetchSource(b: Build): Promise<void> {
  await mkdir(b.dir, { recursive: true })
  const zip = join(b.dir, 'source.zip')
  const r = await net.fetch(`${API}/repos/${b.repo}/zipball/${b.ref.split('/').map(encodeURIComponent).join('/')}`, { headers: headers() })
  if (!r.ok || !r.body) throw new UserError(r.status === 404 ? `GitHub has no branch or tag called ${b.ref}.` : `GitHub answered ${r.status} for the source code.`)
  await pipeline(Readable.fromWeb(r.body as never), createWriteStream(zip))
  await unzip(zip, src(b), { strip: 1 })
  await rm(zip, { force: true })
  // GitHub's source ZIPs leave submodules empty, so projects that use them are cloned with Git instead.
  if (existsSync(join(src(b), '.gitmodules')) && (await capture('git', ['--version']))) {
    const cloned = join(b.dir, 'clone')
    const ok = await capture('git', ['clone', '--depth', '1', '--recurse-submodules', '--shallow-submodules', '--branch', b.ref, '--', `https://github.com/${b.repo}.git`, cloned],
      { timeout: 15 * 60_000, env: { GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' } })
    if (ok !== null) { await removeDir(src(b)); await cp(cloned, src(b), { recursive: true }); await removeDir(cloned) }
  }
  const plans = await plansFor(src(b), b.repo.split('/')[1])
  set(b, plans.length ? { status: 'ready', plans } : { status: 'unsupported', error: 'No supported build file was found. Check the README for its own build steps.' })
}
export async function recheck(id: string): Promise<void> {
  const b = need(id)
  if (b.status === 'running' || b.status === 'fetching') return
  set(b, { plans: await plansFor(src(b), b.repo.split('/')[1]) })
}

/* ---------- running ---------- */
const logs = new Map<string, string>()
export async function log(id: string): Promise<string> {
  const b = need(id)
  return logs.get(id) ?? (await readFile(join(b.dir, 'build.log'), 'utf8').catch(() => '')).slice(-400_000)
}

export async function run(id: string, planIndex: number, steps: BuildStep[]): Promise<void> {
  const b = need(id), plan = b.plans[planIndex]
  if (!plan || b.status === 'running' || b.status === 'awaiting') return
  const todo = steps.filter((s) => s.enabled && typeof s.command === 'string' && s.command.trim()).map((s) => ({ ...s, command: s.command.trim() }))
  if (!todo.length) throw new UserError('Turn on at least one step.')
  const back = b.status
  set(b, { status: 'awaiting' })
  const ok = await ask({
    kind: 'build', title: `Build ${b.repo.split('/')[1]} on this PC?`, confirm: 'Run these commands',
    body: 'Build scripts are programs written by the repository owner and its dependencies. They run with your account’s full access.',
    facts: [{ label: 'Source', value: `github.com/${b.repo}, ${b.ref}` }, { label: 'Runs in', value: src(b), mono: true }], commands: todo.map((s) => s.command)
  })
  if (!ok) return set(b, { status: back })
  cancelled.delete(id)
  logs.set(id, '')
  const file = createWriteStream(join(b.dir, 'build.log'))
  const started = Date.now()
  plan.steps = steps.map((s) => ({ label: String(s.label), command: String(s.command), enabled: !!s.enabled }))
  set(b, { status: 'running', error: null, artifacts: [], step: todo[0].label })
  void (async () => {
    try {
      for (const s of todo) {
        set(b, { step: s.label })
        write(b, file, `\n> ${s.command}\n`)
        const code = await exec(b, file, s.command)
        if (cancelled.has(id)) { write(b, file, '\nCancelled.\n'); return set(b, { status: 'cancelled', step: null }) }
        if (code !== 0) { write(b, file, `\nStopped: exit code ${code}.\n`); return set(b, { status: 'failed', step: null, error: `"${s.label}" failed with exit code ${code}. The log has the details.` }) }
      }
      const artifacts = await findArtifacts(src(b), started)
      write(b, file, `\nFinished in ${Math.round((Date.now() - started) / 1000)} s.\n`)
      set(b, { status: 'succeeded', step: null, artifacts })
    } catch (e) { set(b, { status: 'failed', step: null, error: message(e) }) } finally { file.end() }
  })()
}
function write(b: Build, file: WriteStream, chunk: string): void {
  file.write(chunk)
  logs.set(b.id, ((logs.get(b.id) ?? '') + chunk).slice(-400_000))
  emit('buildLog', { id: b.id, chunk })
}
function exec(b: Build, file: WriteStream, command: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const p = spawn(command, { cwd: src(b), shell: true, windowsHide: true, detached: !isWindows, stdio: ['ignore', 'pipe', 'pipe'], env: { ...safeEnv, NO_COLOR: '1', FORCE_COLOR: '0', DOTNET_CLI_TELEMETRY_OPTOUT: '1' } })
    procs.set(b.id, p)
    for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (c: string) => write(b, file, c.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')))
    p.on('error', reject)
    p.on('close', (c) => { procs.delete(b.id); resolve(c ?? -1) })
  })
}
export function cancel(id: string): void {
  const p = procs.get(id)
  cancelled.add(id)
  if (!p?.pid) return
  if (isWindows) void capture(sys.taskkill, ['/PID', String(p.pid), '/T', '/F'])
  else try { process.kill(-p.pid, 'SIGKILL') } catch { /* already gone */ }
}
export const cancelAll = () => { for (const id of procs.keys()) cancel(id) }

async function findArtifacts(dir: string, since: number): Promise<string[]> {
  const found: { p: string; s: number }[] = []
  const all: string[] = []
  await walk(dir, 8, (p, e) => {
    if (e.isDirectory()) return !/^(node_modules|\.git|\.repowharf-venv|obj|deps|CMakeFiles|incremental)$/i.test(e.name)
    if (/\.(exe|msi)$/i.test(e.name) && !/(build-script|elevate\.exe|unins|cmTC_)/i.test(e.name)) all.push(p)
  })
  for (const p of all) {
    if ((await stat(p)).mtimeMs < since - 2000) continue
    let s = /[\\/](repowharf-output|dist|release|Release|publish|bundle)[\\/]/.test(p) ? 10 : 0
    if (extname(p).toLowerCase() === '.exe') s += 2
    found.push({ p, s: s - p.split(/[\\/]/).length / 10 })
  }
  return found.sort((a, b) => b.s - a.s).slice(0, 12).map((f) => relative(dir, f.p))
}

export async function addToLibrary(id: string, artifact: string): Promise<number> {
  const b = need(id), from = join(src(b), artifact)
  if (!b.artifacts.includes(artifact) || !inside(src(b), from) || !existsSync(from)) throw new UserError('That file is gone. Build it again.')
  if (/\.msi$/i.test(from)) throw new UserError('MSI installers can’t be added directly. Open the folder and run it from there.')
  const s = getSettings(), tag = `build-${segment(b.ref)}-${b.id}`, to = join(appFolder(s.defaultFolder, b.repo), tag)
  await removeDir(to)
  await mkdir(to, { recursive: true })
  const folder = dirname(from)
  // Published output folders are complete programs. Compiler folders are full of leftovers, so only the program and its DLLs are taken.
  if (/((repowharf|gitdock|hub)-output|publish|win-unpacked)$/i.test(folder)) await cp(folder, to, { recursive: true })
  else for (const f of await readdir(folder)) if (f === basename(from) || /\.dll$/i.test(f)) await cp(join(folder, f), join(to, f))
  return addVersion({
    repo: b.repo, avatarUrl: b.avatarUrl, description: b.description, folder: s.defaultFolder, tag, publishedAt: new Date().toISOString(),
    assetName: basename(from), dir: to, exe: join(to, basename(from)), sha256: null, trusted: false, source: 'build', installerFile: null
  })
}
export async function removeBuild(id: string): Promise<void> {
  const b = need(id)
  if (b.status === 'running' || b.status === 'fetching') throw new UserError('Cancel the build first.')
  if (basename(b.dir) === b.id && (await exists(b.dir))) await removeDir(b.dir)
  items.delete(id); logs.delete(id)
  db.prepare('DELETE FROM builds WHERE id = ?').run(id)
  emit('state', { builds: listBuilds() })
}
const behind = (repo: string, tag: string) => [...items.values()].find((b) => b.repo === repo && tag.startsWith('build-') && tag.endsWith(`-${b.id}`))
buildSource.find = (repo, tag) => { const b = behind(repo, tag); return b && b.status !== 'running' && existsSync(b.dir) ? b.dir : null }
buildSource.remove = async (repo, tag) => {
  const b = behind(repo, tag)
  if (!b || b.status === 'running') return
  // The app itself is already gone by now. A locked build folder stays listed under Build, where it can be deleted later.
  await removeBuild(b.id).catch(() => emit('toast', { tone: 'bad', text: `Some build files are still in use. Delete ${b.repo.split('/')[1]} from the Build page later.` }))
}
export function revealBuild(id: string): void {
  const b = need(id), first = b.artifacts[0] && join(src(b), b.artifacts[0])
  if (first && existsSync(first)) shell.showItemInFolder(first)
  else void shell.openPath(existsSync(src(b)) ? src(b) : b.dir)
}
