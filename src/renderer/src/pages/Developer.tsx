import { useMemo } from 'react'
import { ArrowUpCircle, Download, Play } from 'lucide-react'
import { DEVELOPER, isSelf } from '../../../shared/config'
import type { InstalledCopy, RepoSummary } from '../../../shared/types'
import { act, api, bytes, day, go, left, useApp, useLoad } from '../store'
import { Bar, Button, CardSkeletons, Cover, Problem } from '../ui/bits'
import { startInstall } from '../ui/Install'
import { LaunchButton } from './Library'
import { useSelfUpdate } from '../App'

/** First plain sentence or two of a README, for projects with no description on GitHub. */
export function blurb(readme: string): string {
  const p = readme.replace(/```[\s\S]*?```/g, '').split(/\n\s*\n/).map((x) => x.trim()).find((x) => x && !/^([#>|<!*\-+]|\[|\d+\.| {4})/.test(x)) ?? ''
  const text = p.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim()
  if (text.length <= 170) return text
  const cut = text.slice(0, 170), stop = cut.lastIndexOf('. ')
  return stop > 50 ? cut.slice(0, stop + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`
}
/** "vault-player" reads better as "Vault Player". Names with their own capitals stay as they are. */
const title = (n: string) => (/[A-Z]/.test(n) ? n : n.split(/[-_]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' '))
const newer = (a: string, b: string) => {
  const n = (s: string) => (/\d+(\.\d+)*/.exec(s)?.[0] ?? '').split('.').map(Number)
  const x = n(a), y = n(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

export function Developer() {
  const login = useApp((a) => a.account?.login ?? '')
  const apps = useLoad(`dev:${login}`, () => api('dev:apps'))
  const names = apps.data?.map((r) => r.fullName) ?? []
  const here = useLoad(names.length ? `here:${names.join()}` : null, () => api('dev:installed', names))
  return (
    <div className="page">
      <div className="head"><div><h1>Apps by {DEVELOPER}</h1>{apps.data && <p className="muted">{apps.data.length} {apps.data.length === 1 ? 'project' : 'projects'}, straight from GitHub</p>}</div>
        <Button onClick={() => act('app:openExternal', `https://github.com/${DEVELOPER}`)}>GitHub profile</Button></div>
      {apps.error ? <Problem error={apps.error} retry={apps.retry} /> : (
        <div className="grid dev">{apps.loading ? <CardSkeletons n={4} /> : apps.data!.map((r) => <DevCard key={r.id} r={r} copy={here.data?.[r.fullName]} />)}</div>
      )}
      {apps.data && !apps.data.length && <div className="empty"><h3>No public projects yet</h3></div>}
    </div>
  )
}

function DevCard({ r, copy }: { r: RepoSummary; copy?: InstalledCopy }) {
  const rel = useLoad(`rel:${r.fullName}`, () => api('gh:releases', r.fullName))
  const readme = useLoad(r.description ? null : `readme:${r.fullName}`, () => api('gh:readme', r.fullName).then((x) => ({ text: x?.text ?? '' })))
  const text = useMemo(() => r.description || blurb(readme.data?.text ?? ''), [r.description, readme.data])
  const app = useApp((a) => a.library).find((a) => a.repo.toLowerCase() === r.fullName.toLowerCase())
  const dl = useApp((a) => a.downloads).find((d) => d.repo === r.fullName && ['queued', 'downloading', 'verifying', 'scanning', 'installing'].includes(d.status))
  const version = useApp((a) => a.version), self = useSelfUpdate(), mine = isSelf(r.fullName)
  const best = rel.data?.find((x) => x.recommendedId && !x.prerelease) ?? rel.data?.find((x) => x.recommendedId)
  const asset = best?.assets.find((a) => a.id === best.recommendedId)
  const active = app?.versions.find((v) => v.id === app.activeVersion)
  const label = best && (/\d/.test(best.tag) ? best.tag : `Released ${day(best.publishedAt)}`)
  const install = best && asset && !mine && !app && (!copy || (!!copy.version && newer(best.tag, copy.version)))
  const line = mine ? `Version ${version}, you’re using it now` : active ? `${active.tag} installed` : copy ? `${copy.version ? `Version ${copy.version}` : 'Installed'} on this PC`
    : asset ? `${label}, ${bytes(asset.size)}` : rel.loading ? 'Looking for downloads' : rel.error ? rel.error.message : 'No Windows download yet'
  return (
    <article className="card app">
      <button type="button" className="card-open" aria-label={`About ${title(r.name)}`} onClick={() => go({ page: 'repo', repo: r.fullName, summary: r })}><Cover repo={r.fullName} avatar="" /></button>
      <div className="card-text">
        <span className="card-name">{title(r.name)}{r.private && <span className="tag">Private</span>}</span>
        <span className="card-owner">{line}</span>
        <span className="card-desc">{text || (readme.loading ? '' : 'No description yet.')}</span>
        {dl ? <div className="stack"><Bar v={dl.total ? dl.received / dl.total : 0} busy={dl.status !== 'downloading' && dl.status !== 'queued'} /><span className="muted">{dl.status === 'downloading' ? `${bytes(dl.speed)}/s, ${left(dl.eta)}` : 'Installing'}</span></div> : (
          <div className="row">
            {mine && <Button kind={self.hot ? 'primary' : 'plain'} icon={self.icon} disabled={!self.run} onClick={self.run}>{self.text}</Button>}
            {app && <LaunchButton a={app} />}
            {app?.updateAvailable && <Button className="update" icon={<ArrowUpCircle />} onClick={() => act('lib:update', app.id)}>Update</Button>}
            {!app && !mine && copy && <Button kind="primary" icon={<Play />} title={copy.exe} onClick={() => act('dev:open', r.fullName)}>Open</Button>}
            {install && <Button kind={copy ? 'plain' : 'primary'} className={copy ? 'update' : ''} icon={<Download />} onClick={() => startInstall(r, best, asset)}>{copy ? `Get ${best.tag}` : 'Install'}</Button>}
            {!mine && <Button onClick={() => go({ page: 'repo', repo: r.fullName, summary: r })}>Details</Button>}
          </div>)}
      </div>
    </article>
  )
}
