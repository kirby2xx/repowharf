import { useEffect, useMemo } from 'react'
import { ArrowUpCircle, Download, Play, RefreshCw } from 'lucide-react'
import { DEVELOPER, title } from '../../../shared/config'
import type { FleetApp } from '../../../shared/types'
import { act, ago, api, bytes, go, left, useApp, useLoad } from '../store'
import { Avatar, Bar, Button, CardSkeletons, Cover, Problem } from '../ui/bits'
import { Markdown } from '../ui/Markdown'
import { ApiError } from '../store'
import { useSelfUpdate } from '../App'

/** First plain sentence or two of a README, for projects with no description on GitHub. */
export function blurb(readme: string): string {
  const p = readme.replace(/```[\s\S]*?```/g, '').split(/\n\s*\n/).map((x) => x.trim()).find((x) => x && !/^([#>|<!*\-+]|\[|\d+\.| {4})/.test(x)) ?? ''
  const text = p.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim()
  if (text.length <= 170) return text
  const cut = text.slice(0, 170), stop = cut.lastIndexOf('. ')
  return stop > 50 ? cut.slice(0, stop + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`
}

const open = (a: FleetApp) => go({ page: 'repo', repo: a.repo.fullName, summary: a.repo })

/** The developer's own apps: what has an update, what is current, and what isn't on this PC. */
export function Developer() {
  const f = useApp((a) => a.fleet), self = useSelfUpdate(), login = useApp((a) => a.account?.login)
  useEffect(() => { void act('fleet:open') }, [login])
  useEffect(() => { const look = () => void act('fleet:look'); addEventListener('focus', look); return () => removeEventListener('focus', look) }, [])
  const busy = f.apps.filter((a) => a.step), now = busy.find((a) => a.step !== 'queued')
  const ready = f.apps.filter((a) => a.update && !a.step), selfReady = self.u.status === 'available'
  const updates = f.apps.filter((a) => a.update || a.step || a.error), rest = f.apps.filter((a) => !updates.includes(a))
  const count = ready.length + (selfReady ? 1 : 0)
  const headline = now ? `Updating ${title(now.repo.name)}` : count ? `${count} ${count === 1 ? 'update' : 'updates'} ready` : f.checking && !f.apps.length ? 'Checking GitHub'
    : f.apps.some((a) => a.error) ? 'Some apps need a look' : f.apps.some((a) => a.here && !a.self) ? 'Everything is up to date' : `Apps by ${DEVELOPER}`
  const all = () => act('fleet:update', [...ready, ...(selfReady ? f.apps.filter((a) => a.self) : [])].map((a) => a.repo.fullName))
  return (
    <div className="page">
      <div className="head">
        <div><h1 aria-live="polite">{headline}</h1><p className="muted">{f.checking ? 'Checking' : f.checkedAt ? `Checked ${ago(f.checkedAt)}` : 'Not checked yet'}, <button type="button" className="link" onClick={() => act('app:openExternal', `https://github.com/${DEVELOPER}`)}>github.com/{DEVELOPER}</button></p></div>
        <div className="row">
          <Button icon={<RefreshCw />} busy={f.checking} disabled={busy.length > 0} onClick={() => act('fleet:check')}>Check again</Button>
          {count > 0 && <Button kind="primary" icon={<ArrowUpCircle />} disabled={f.checking} onClick={all}>{count === 1 ? 'Update' : 'Update all'}</Button>}
        </div>
      </div>
      {f.error && (f.apps.length ? <div className="notice">{f.error}</div> : <Problem error={new ApiError(f.error, /limit/.test(f.error) ? 'rate' : undefined)} retry={() => act('fleet:check')} />)}
      {updates.length > 0 && <section aria-label="Updates"><div className="dl-list">{updates.map((a) => <UpdateRow key={a.repo.id} a={a} />)}</div></section>}
      {!f.apps.length && f.checking && <div className="grid dev"><CardSkeletons n={4} /></div>}
      <Group label="Up to date" apps={rest.filter((a) => a.here)} />
      <Group label="Not on this PC" apps={rest.filter((a) => !a.here && a.file)} />
      <Group label="No installer on GitHub yet" apps={rest.filter((a) => !a.here && !a.file)} />
    </div>
  )
}
const Group = ({ label, apps }: { label: string; apps: FleetApp[] }) => apps.length
  ? <section><h2>{label}</h2><div className="grid dev">{apps.map((a) => <DevCard key={a.repo.id} a={a} />)}</div></section> : null

function UpdateRow({ a }: { a: FleetApp }) {
  const f = a.file, name = title(a.repo.name), blocked = useApp((s) => s.fleet.checking)
  const line = a.step === 'queued' ? 'Waiting its turn' : a.step === 'downloading' ? `Downloading ${f?.version}, ${Math.round(a.progress * 100)}% of ${bytes(f?.size ?? 0)}`
    : a.step === 'installing' ? a.admin ? 'Installing. Windows will ask for permission.' : `Installing ${f?.version}`
      : a.update ? `${a.have} to ${f!.version}, ${bytes(f!.size)}${a.open ? ', open now' : ''}` : a.have ? `Version ${a.have}` : 'Not on this PC'
  return (
    <article className="dl fleet">
      <Avatar src="" name={name} />
      <div className="dl-main">
        <div className="dl-title"><button type="button" className="link" onClick={() => open(a)}>{name}</button></div>
        {a.step && <Bar v={a.progress} busy={a.step === 'installing'} />}
        <div className="dl-meta"><span>{line}</span>{a.error && <span className="bad" role="alert">{a.error}</span>}</div>
        {a.update && !a.step && f!.notes.trim() && <details><summary>What’s new</summary><Markdown text={f!.notes} repo={a.repo.fullName} refName={a.repo.defaultBranch} /></details>}
      </div>
      {!a.step && <div className="row">
        {a.exe && <Button icon={<Play />} onClick={() => act('pc:open', { fullName: a.repo.fullName, homepage: a.repo.homepage })}>Open</Button>}
        {a.update && <Button kind="primary" icon={<ArrowUpCircle />} disabled={blocked} onClick={() => act('fleet:update', [a.repo.fullName])}>{a.error ? 'Try again' : 'Update'}</Button>}
      </div>}
    </article>
  )
}

function DevCard({ a }: { a: FleetApp }) {
  const r = a.repo, version = useApp((s) => s.version), self = useSelfUpdate()
  const readme = useLoad(r.description ? null : `readme:${r.fullName}`, () => api('gh:readme', r.fullName).then((x) => ({ text: x?.text ?? '' })))
  const text = useMemo(() => r.description || blurb(readme.data?.text ?? ''), [r.description, readme.data])
  const dl = useApp((s) => s.downloads).find((d) => d.repo === r.fullName && ['queued', 'downloading', 'verifying', 'scanning', 'installing'].includes(d.status))
  const line = a.self ? `Version ${version}, you’re using it now` : a.done ? `Updated to ${a.done}` : a.here ? a.have ? `Version ${a.have}` : 'Installed'
    : a.file ? `${a.file.version ? `Version ${a.file.version}` : 'Newest version'}, ${bytes(a.file.size)}` : 'Shows up here once it has a Setup .exe or .msi'
  return (
    <article className="card app">
      <button type="button" className="card-open" aria-label={`About ${title(r.name)}`} onClick={() => open(a)}><Cover repo={r.fullName} avatar="" /></button>
      <div className="card-text">
        <span className="card-name">{title(r.name)}{r.private && <span className="tag">Private</span>}</span>
        <span className={`card-owner ${a.done ? 'good' : ''}`}>{line}</span>
        <span className="card-desc">{text || (readme.loading ? '' : 'No description yet.')}</span>
        {dl ? <div className="stack"><Bar v={dl.total ? dl.received / dl.total : 0} busy={dl.status !== 'downloading' && dl.status !== 'queued'} /><span className="muted">{dl.status === 'downloading' ? `${bytes(dl.speed)}/s, ${left(dl.eta)}` : 'Installing'}</span></div> : (
          <div className="row">
            {a.self && <Button kind={self.hot ? 'primary' : 'plain'} icon={self.icon} disabled={!self.run} onClick={self.run}>{self.text}</Button>}
            {!a.self && a.exe && <Button kind="primary" icon={<Play />} title={a.exe} onClick={() => act('pc:open', { fullName: r.fullName, homepage: r.homepage })}>Open</Button>}
            {!a.here && a.file && <Button kind="primary" icon={<Download />} onClick={() => act('fleet:install', r.fullName)}>Install</Button>}
            {!a.self && <Button onClick={() => open(a)}>Details</Button>}
          </div>)}
      </div>
    </article>
  )
}
