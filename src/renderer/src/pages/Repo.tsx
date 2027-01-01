import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronLeft, ChevronRight, Download as DownloadIcon, ExternalLink, FileText, Folder, FolderOpen, Hammer, Play, ShieldCheck, SlidersHorizontal, Star, TriangleAlert } from 'lucide-react'
import hljs from 'highlight.js/lib/common'
import type { Release, RepoSummary, TreeEntry } from '../../../shared/types'
import { act, ago, api, bytes, compact, day, go, left, newer, toast, useApp, useInstalled, useLoad } from '../store'
import { Bar, Button, Cover, Problem, Select, Tabs } from '../ui/bits'
import { Html, Markdown, render } from '../ui/Markdown'
import { isSelf } from '../../../shared/config'
import { InstallDialog, startInstall } from '../ui/Install'

type Tab = 'overview' | 'releases' | 'code'
export function Repo({ repo, summary, tab: first }: { repo: string; summary?: RepoSummary; tab?: string }) {
  const info = useLoad(`repo:${repo}`, () => api('gh:repo', repo))
  const r = info.data ?? summary
  const rel = useLoad(`rel:${repo}`, () => api('gh:releases', repo))
  const [tab, setTab] = useState<Tab>((first as Tab) ?? 'overview')
  const [dialog, setDialog] = useState<Release | null>(null)
  if (!r) return <div className="page">{info.error ? <Problem error={info.error} retry={info.retry} /> : <div className="hero skeleton" />}</div>
  const age = (Date.now() - Date.parse(r.createdAt)) / 864e5
  return (
    <div className="page repo">
      <header className="hero"><Cover repo={r.fullName} avatar={r.avatarUrl} size="hero" />
        <div className="hero-text"><h1>{r.name}</h1><p>{r.description || 'No description.'}</p></div>
      </header>
      {(age < 60 || r.archived) && <div className="notice"><TriangleAlert />{r.archived ? 'The owner has archived this repository, so it no longer gets fixes or updates.'
        : `This repository is only ${Math.max(1, Math.round(age))} days old. Stars can be faked, so look through it before you run its downloads.`}</div>}
      <div className="repo-cols">
        <div className="repo-main">
          <Tabs id="repo" value={tab} onChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, { value: 'releases', label: 'Releases' }, { value: 'code', label: 'Source code' }]} />
          {tab === 'overview' && <Overview r={r} />}
          {tab === 'releases' && (rel.error ? <Problem error={rel.error} retry={rel.retry} /> : <Releases r={r} list={rel.data} onOptions={setDialog} />)}
          {tab === 'code' && <Code r={r} />}
        </div>
        <aside className="repo-side">
          <InstallBox r={r} releases={rel.data} failed={!!rel.error} onOptions={setDialog} onAll={() => setTab('releases')} />
          <dl className="facts">
            <div><dt>Stars</dt><dd>{r.stars.toLocaleString()}</dd></div><div><dt>Forks</dt><dd>{r.forks.toLocaleString()}</dd></div>
            {r.language && <div><dt>Language</dt><dd>{r.language}</dd></div>}
            <div><dt>Licence</dt><dd>{r.license ?? 'None stated'}</dd></div>
            <div><dt>Last change</dt><dd>{ago(r.pushedAt)}</dd></div><div><dt>Created</dt><dd>{day(r.createdAt)}</dd></div>
          </dl>
          <div className="stack">
            <StarButton r={r} />
            <Button icon={<Hammer />} onClick={async () => { const id = await act('build:start', r, r.defaultBranch); if (id) go({ page: 'build', id }) }}>Build from source</Button>
            <Button icon={<ExternalLink />} onClick={() => act('app:openExternal', r.htmlUrl)}>Open on GitHub</Button>
          </div>
          {r.topics.length > 0 && <div className="topics">{r.topics.slice(0, 12).map((t) => <button key={t} type="button" onClick={() => go({ page: 'discover', topic: t })}>{t}</button>)}</div>}
        </aside>
      </div>
      <InstallDialog repo={r} release={dialog} onClose={() => setDialog(null)} />
    </div>
  )
}

function InstallBox({ r, releases, failed, onOptions, onAll }: { r: RepoSummary; releases: Release[] | null; failed: boolean; onOptions: (r: Release) => void; onAll: () => void }) {
  const app = useApp((a) => a.library).find((a) => !a.missing && a.repo.toLowerCase() === r.fullName.toLowerCase())
  const here = useInstalled([r])[r.fullName], copy = app ? undefined : here
  const dl = useApp((a) => a.downloads).find((d) => d.repo === r.fullName && ['queued', 'downloading', 'verifying', 'scanning', 'installing'].includes(d.status))
  const pre = useApp((a) => a.settings.includePrerelease)
  const best = releases?.find((x) => x.recommendedId && (pre || !x.prerelease)) ?? releases?.find((x) => x.recommendedId)
  const asset = best?.assets.find((a) => a.id === best.recommendedId)
  const active = app?.versions.find((v) => v.id === app.activeVersion)
  if (isSelf(r.fullName)) return <div className="box"><strong>You’re using it now</strong><p className="muted">Update Repowharf with the button at the bottom of the sidebar.</p></div>
  if (dl) return (
    <div className="box"><strong>{dl.status === 'downloading' ? 'Downloading' : dl.status === 'queued' ? 'Waiting' : dl.status === 'installing' ? 'Installing' : 'Checking the file'}</strong>
      <Bar v={dl.total ? dl.received / dl.total : 0} busy={dl.status !== 'downloading' && dl.status !== 'queued'} />
      <p className="muted">{dl.status === 'downloading' ? `${bytes(dl.speed)}/s, ${left(dl.eta)}` : dl.assetName}</p>
      <Button onClick={() => go({ page: 'downloads' })}>Open Downloads</Button></div>
  )
  return (
    <div className="box">
      {app && active && <><strong>{active.tag} is installed</strong>
        <Button kind="primary" size="big" icon={<Play />} disabled={app.running} onClick={() => act('lib:launch', app.id)}>{app.running ? 'Running' : 'Open'}</Button>
        <Button onClick={() => go({ page: 'library', app: app.id })}>Show in library</Button></>}
      {copy && <>{copy.sure ? <strong>{copy.version ? `Version ${copy.version} is installed` : 'Already installed'}</strong> : <strong>You may already have this</strong>}
        {!copy.sure && <p className="muted">{copy.name}{copy.version ? ` ${copy.version}` : ''} is on this PC. The name matches, but it could be a different app.</p>}
        {copy.exe && <Button kind={copy.sure ? 'primary' : 'plain'} size="big" icon={<Play />} title={copy.exe} onClick={() => act('pc:open', { fullName: r.fullName, homepage: r.homepage })}>Open</Button>}</>}
      {best && asset && (!active || active.tag !== best.tag) && <>
        <div className="split">
          <Button kind={app || copy?.sure ? 'plain' : 'primary'} size="big" icon={<DownloadIcon />} onClick={() => startInstall(r, best, asset)}>{app || (copy?.sure && copy.version && newer(best.tag, copy.version)) ? `Get ${best.tag}` : copy?.sure ? 'Install again' : 'Install'}</Button>
          <Button kind={app || copy?.sure ? 'plain' : 'primary'} size="big" icon={<SlidersHorizontal />} aria-label="Install options" title="Choose the file and folder" onClick={() => onOptions(best)} />
        </div>
        <p className="muted"><span className="break">{asset.name}</span><br />{best.tag}, {bytes(asset.size)}, {day(best.publishedAt)}</p>
        {asset.sha256 && <p className="muted verified"><ShieldCheck />Checked against GitHub’s fingerprint</p>}</>}
      {releases && !best && !app && !copy?.sure && <><strong>No Windows download</strong><p className="muted">{releases.length ? 'Its releases have no EXE, MSI or Windows ZIP. You can still get the other files, or build it yourself.' : 'This project has not published a release. You can build it from source.'}</p>{releases.length > 0 && <Button onClick={onAll}>See release files</Button>}</>}
      {!releases && !failed && !app && !copy && <><strong>Looking for downloads</strong><Bar v={1} busy /></>}
      {failed && !app && <><strong>Releases didn’t load</strong><Button onClick={onAll}>See why</Button></>}
    </div>
  )
}

function StarButton({ r }: { r: RepoSummary }) {
  const account = useApp((a) => a.account)
  const s = useLoad(account ? `star:${r.fullName}` : null, () => api('gh:isStarred', r.fullName))
  const [mine, setMine] = useState<boolean | null>(null)
  const on = mine ?? s.data ?? false
  return <Button icon={<Star fill={on ? 'currentColor' : 'none'} />} className={on ? 'starred' : ''} onClick={async () => {
    if (!account) return go({ page: 'settings' })
    try { await api('gh:setStarred', r.fullName, !on); setMine(!on) } catch (e) { toast('bad', (e as Error).message) }
  }}>{on ? 'Starred' : account ? 'Star' : 'Sign in to star'}</Button>
}

function Overview({ r }: { r: RepoSummary }) {
  const { data, error, loading, retry } = useLoad(`readme:${r.fullName}`, async () => ({ readme: await api('gh:readme', r.fullName) }))
  const out = useMemo(() => (data?.readme ? render(data.readme.text, r.fullName, r.defaultBranch, data.readme.path) : null), [data, r.fullName, r.defaultBranch])
  if (error) return <Problem error={error} retry={retry} />
  if (loading) return <div className="lines">{Array.from({ length: 9 }, (_, i) => <div key={i} className="skeleton" style={{ width: `${95 - ((i * 37) % 45)}%` }} />)}</div>
  if (!out) return <div className="empty"><h3>No README</h3><p>This repository has not written one.</p></div>
  return <><Screenshots urls={out.images} /><Html html={out.html} /></>
}

/** Pictures from the README. Each is measured once loaded, so logos and banners drop out. */
function Screenshots({ urls }: { urls: string[] }) {
  const [good, setGood] = useState<string[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const shown = urls.filter((u) => good.includes(u))
  useEffect(() => {
    if (open === null) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null)
      if (e.key === 'ArrowRight') setOpen((o) => ((o ?? 0) + 1) % shown.length)
      if (e.key === 'ArrowLeft') setOpen((o) => ((o ?? 0) + shown.length - 1) % shown.length)
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [open, shown.length])
  return (
    <>
      <div hidden>{urls.map((u) => <img key={u} src={u} alt="" onLoad={(e) => {
        const { naturalWidth: w, naturalHeight: h } = e.currentTarget
        if (w >= 380 && h >= 200 && w / h < 3.2) setGood((g) => (g.includes(u) ? g : [...g, u]))
      }} />)}</div>
      {shown.length > 0 && <div className="shots" aria-label="Screenshots">{shown.map((u, i) => <button key={u} type="button" onClick={() => setOpen(i)} aria-label={`Open screenshot ${i + 1}`}><img src={u} alt="" /></button>)}</div>}
      <AnimatePresence>
        {open !== null && shown[open] && (
          <motion.div className="lightbox" role="dialog" aria-label="Screenshot" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setOpen(null)}>
            <motion.img key={shown[open]} src={shown[open]} alt="" initial={{ scale: 0.97 }} animate={{ scale: 1 }} />
            {shown.length > 1 && <>
              <Button size="big" icon={<ChevronLeft />} aria-label="Previous" className="prev" onClick={(e) => { e.stopPropagation(); setOpen((open + shown.length - 1) % shown.length) }} />
              <Button size="big" icon={<ChevronRight />} aria-label="Next" className="next" onClick={(e) => { e.stopPropagation(); setOpen((open + 1) % shown.length) }} /></>}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}

function Releases({ r, list, onOptions }: { r: RepoSummary; list: Release[] | null; onOptions: (r: Release) => void }) {
  const [open, setOpen] = useState<number | null>(list?.[0]?.id ?? null)
  if (!list) return <div className="lines"><div className="skeleton tall" /><div className="skeleton tall" /></div>
  if (!list.length) return <div className="empty"><h3>No releases yet</h3><p>Build it from source to try it.</p></div>
  return <div className="releases">{list.map((x) => (
    <article key={x.id} className={open === x.id ? 'open' : ''}>
      <button type="button" className="release-head" aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)}>
        <strong>{x.name}</strong>{x.prerelease && <span className="tag">Pre-release</span>}<span className="muted">{x.tag !== x.name ? `${x.tag}, ` : ''}{day(x.publishedAt)}</span><ChevronRight />
      </button>
      {open === x.id && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="release-body">
          <div className="assets">
            {x.assets.map((a) => (
              <div key={a.id} className={a.windows ? '' : 'dim'}>
                <span className={`kind ${a.windows ? 'win' : ''}`}>{a.kind === 'other' ? a.name.split('.').pop()!.slice(0, 4) : a.kind}</span>
                <span className="break">{a.name}</span><span className="muted">{bytes(a.size)}</span><span className="muted">{compact(a.downloads)} downloads</span>
                {a.windows ? <Button size="small" kind={a.id === x.recommendedId ? 'primary' : 'plain'} onClick={() => startInstall(r, x, a)}>Install</Button>
                  : <Button size="small" onClick={() => startInstall(r, x, a, 'save')}>Download</Button>}
              </div>
            ))}
            {!x.assets.length && <p className="muted">This release has no files attached.</p>}
          </div>
          {x.assets.some((a) => a.windows) && <Button icon={<SlidersHorizontal />} onClick={() => onOptions(x)}>Install options</Button>}
          {x.body && <Markdown text={x.body} repo={r.fullName} refName={x.tag} />}
        </motion.div>
      )}
    </article>
  ))}</div>
}

function Code({ r }: { r: RepoSummary }) {
  const [ref, setRef] = useState(r.defaultBranch)
  const [path, setPath] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const refs = useLoad(`refs:${r.fullName}`, () => api('gh:refs', r.fullName))
  const tree = useLoad(`tree:${r.fullName}:${ref}`, () => api('gh:tree', r.fullName, ref))
  const file = useLoad(path ? `file:${r.fullName}:${ref}:${path}` : null, () => api('gh:file', r.fullName, ref, path!))
  const options = [...new Set([r.defaultBranch, ...(refs.data?.branches ?? []), ...(refs.data?.tags ?? [])])]
  const kids = useMemo(() => {
    const m = new Map<string, TreeEntry[]>()
    for (const e of tree.data?.entries ?? []) { const d = e.path.includes('/') ? e.path.slice(0, e.path.lastIndexOf('/')) : ''; (m.get(d) ?? m.set(d, []).get(d)!).push(e) }
    for (const v of m.values()) v.sort((a, b) => (a.type === b.type ? a.path.localeCompare(b.path) : a.type === 'dir' ? -1 : 1))
    return m
  }, [tree.data])
  const found = filter ? (tree.data?.entries ?? []).filter((e) => e.type === 'file' && e.path.toLowerCase().includes(filter.toLowerCase())).slice(0, 200) : null
  return (
    <div className="code">
      <div className="code-tree">
        <Select label="Branch or tag" value={ref} onChange={(v) => { setRef(v); setPath(null) }} options={options.map((o) => ({ value: o, label: o }))} />
        <input placeholder="Find a file" aria-label="Find a file" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <div className="tree">
          {tree.error ? <Problem error={tree.error} retry={tree.retry} /> : tree.loading ? <div className="lines"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div>
            : found ? found.map((e) => <button key={e.path} type="button" className={path === e.path ? 'on' : ''} onClick={() => setPath(e.path)}><FileText />{e.path}</button>)
              : <Branch dir="" kids={kids} path={path} onPick={setPath} />}
          {tree.data?.truncated && <p className="muted">This repository is very large, so GitHub left some files out of this list.</p>}
        </div>
      </div>
      <div className="code-view">
        {!path && <div className="empty"><h3>Pick a file to read it</h3></div>}
        {path && <div className="code-head"><span className="mono break">{path}</span><Button size="small" onClick={() => act('app:openExternal', `${r.htmlUrl}/blob/${encodeURIComponent(ref)}/${path.split('/').map(encodeURIComponent).join('/')}`)}>Open on GitHub</Button></div>}
        {file.error && <Problem error={file.error} retry={file.retry} />}
        {file.loading && <div className="lines"><div className="skeleton" /><div className="skeleton" /></div>}
        {file.data?.kind === 'text' && <Source text={file.data.text!} path={file.data.path} />}
        {file.data?.kind === 'image' && <div className="center"><img src={file.data.dataUrl} alt={file.data.path} /></div>}
        {(file.data?.kind === 'binary' || file.data?.kind === 'large') && <div className="empty"><h3>{file.data.kind === 'binary' ? 'This isn’t a text file' : 'This file is too large to show'}</h3><p>{bytes(file.data.size)}</p></div>}
      </div>
    </div>
  )
}
function Branch({ dir, kids, path, onPick }: { dir: string; kids: Map<string, TreeEntry[]>; path: string | null; onPick: (p: string) => void }) {
  const [open, setOpen] = useState<Set<string>>(new Set())
  return <>{(kids.get(dir) ?? []).map((e) => {
    const name = e.path.slice(dir ? dir.length + 1 : 0), on = open.has(e.path)
    return e.type === 'file' ? <button key={e.path} type="button" className={path === e.path ? 'on' : ''} onClick={() => onPick(e.path)}><FileText />{name}</button>
      : <div key={e.path}><button type="button" aria-expanded={on} onClick={() => setOpen((s) => { const n = new Set(s); if (on) n.delete(e.path); else n.add(e.path); return n })}>{on ? <FolderOpen /> : <Folder />}{name}</button>
        {on && <div className="tree-kids"><Branch dir={e.path} kids={kids} path={path} onPick={onPick} /></div>}</div>
  })}</>
}
const LANG: Record<string, string> = { cs: 'csharp', ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', rs: 'rust', py: 'python', cpp: 'cpp', cc: 'cpp', h: 'cpp', hpp: 'cpp', c: 'c', md: 'markdown', yml: 'yaml', yaml: 'yaml', xaml: 'xml', csproj: 'xml', props: 'xml', html: 'xml', vue: 'xml', svg: 'xml', toml: 'ini', ini: 'ini', sh: 'bash', kt: 'kotlin', rb: 'ruby' }
function Source({ text, path }: { text: string; path: string }) {
  const html = useMemo(() => {
    const ext = path.split('.').pop()!.toLowerCase(), lang = LANG[ext] ?? ext
    // highlight.js escapes the source text itself.
    return text.length < 200_000 && hljs.getLanguage(lang) ? hljs.highlight(text, { language: lang, ignoreIllegals: true }).value : null
  }, [text, path])
  const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
  return <div className="source"><pre className="gutter" aria-hidden>{Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</pre>{html !== null ? <pre dangerouslySetInnerHTML={{ __html: html }} /> : <pre>{text}</pre>}</div>
}
