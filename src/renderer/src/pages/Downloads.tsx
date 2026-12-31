import { ExternalLink, FolderOpen, Pause, Play, RotateCw, ShieldAlert, ShieldCheck, X } from 'lucide-react'
import type { Download } from '../../../shared/types'
import { act, bytes, go, left, useApp, useUi } from '../store'
import { Avatar, Bar, Button } from '../ui/bits'

export const LABEL: Record<Download['status'], string> = {
  queued: 'Waiting', downloading: 'Downloading', paused: 'Paused', verifying: 'Checking the file', scanning: 'Asking VirusTotal', flagged: 'Flagged by VirusTotal', installing: 'Installing', done: 'Finished', failed: 'Failed'
}
export function Graph({ values, h = 96 }: { values: number[]; h?: number }) {
  const max = Math.max(1, ...values) * 1.15, w = 900, n = 89
  const pts = values.map((v, i) => [w - (values.length - 1 - i) * (w / n), h - (v / max) * h])
  const line = pts.map((p) => p.map((x) => x.toFixed(1)).join(',')).join(' L')
  return <svg className="graph" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>{pts.length > 1 && <><path d={`M${pts[0][0]},${h} L${line} L${w},${h} Z`} className="area" /><path d={`M${line}`} className="stroke" /></>}</svg>
}
export function Downloads() {
  const all = useApp((a) => a.downloads), speeds = useUi((u) => u.speeds), hasKey = useApp((a) => a.hasVtKey)
  const now = all.filter((d) => d.status !== 'done' || (d.hold && d.file)), done = all.filter((d) => !now.includes(d))
  const speed = all.reduce((s, d) => s + (d.status === 'downloading' ? d.speed : 0), 0)
  return (
    <div className="page">
      <div className="head"><h1>Downloads</h1>{done.length > 0 && <Button onClick={() => act('dl:clearFinished')}>Clear finished</Button>}</div>
      {speeds.some(Boolean) && <section className="speed"><div><strong>{bytes(speed)}/s</strong><span className="muted">Now</span></div><div><strong>{bytes(Math.max(speed, ...speeds))}/s</strong><span className="muted">Peak</span></div><Graph values={speeds} /></section>}
      {!all.length && <div className="empty tall"><h3>Nothing downloading</h3><p>Files you install or save from a repository show their progress here.</p></div>}
      <div className="dl-list">{[...now, ...done].map((d) => <Row key={d.id} d={d} hasKey={hasKey} />)}</div>
    </div>
  )
}
function Row({ d, hasKey }: { d: Download; hasKey: boolean }) {
  const busy = ['verifying', 'scanning', 'installing'].includes(d.status), moving = ['downloading', 'queued', 'paused'].includes(d.status) || busy
  const canInstall = d.action === 'install' && d.file && (d.status === 'flagged' || d.status === 'done')
  return (
    <article className={`dl ${d.status}`}>
      <Avatar src={d.avatarUrl} name={d.repo} />
      <div className="dl-main">
        <div className="dl-title"><button type="button" className="link" onClick={() => go({ page: 'repo', repo: d.repo })}>{d.repo.split('/')[1]}</button><span className="muted">{d.tag}, {d.assetName}</span></div>
        {moving && <Bar v={d.total ? d.received / d.total : 0} busy={busy} />}
        <div className="dl-meta">
          <span className={d.status === 'failed' || d.status === 'flagged' ? 'bad' : ''}>{d.error ?? d.note ?? LABEL[d.status]}</span>
          {['downloading', 'paused'].includes(d.status) && <span>{bytes(d.received)} of {bytes(d.total)}</span>}
          {d.status === 'downloading' && <><span>{bytes(d.speed)}/s</span><span>{left(d.eta)}</span></>}
          {d.verified && <span className="good"><ShieldCheck />Matches GitHub’s fingerprint</span>}
          {d.sha256 && !d.verified && <span title={d.sha256}>GitHub published no fingerprint to check against</span>}
          {d.vt && <button type="button" className={`link ${d.vt.status === 'clean' ? 'good' : d.vt.status === 'flagged' ? 'bad' : ''}`} onClick={() => act('app:openExternal', d.vt!.link)}>
            {d.vt.status === 'flagged' ? <ShieldAlert /> : <ExternalLink />}{d.vt.status === 'clean' ? `VirusTotal: 0 of ${d.vt.engines} flagged it` : d.vt.status === 'flagged' ? 'Read the VirusTotal report' : d.vt.message ?? 'VirusTotal'}</button>}
          {hasKey && d.file && d.vt?.status === 'unknown' && <button type="button" className="link" title="Uploaded files are shared with VirusTotal’s security partners" onClick={() => act('dl:vtUpload', d.id)}>Upload it for a scan</button>}
        </div>
      </div>
      <div className="row">
        {canInstall && <Button kind="primary" onClick={() => act('dl:install', d.id)}>{d.status === 'flagged' ? 'Review and install' : 'Install'}</Button>}
        {(d.status === 'downloading' || d.status === 'queued') && <Button icon={<Pause />} aria-label="Pause" title="Pause" onClick={() => act('dl:pause', d.id)} />}
        {d.status === 'paused' && <Button icon={<Play />} aria-label="Resume" title="Resume" onClick={() => act('dl:resume', d.id)} />}
        {d.status === 'failed' && <Button icon={<RotateCw />} onClick={() => act('dl:resume', d.id)}>Try again</Button>}
        {d.file && <Button icon={<FolderOpen />} aria-label="Show in folder" title="Show in folder" onClick={() => act('dl:reveal', d.id)} />}
        {!busy && <Button kind="quiet" icon={<X />} aria-label={moving ? 'Cancel' : 'Remove from list'} title={moving ? 'Cancel' : 'Remove from list'} onClick={() => act('dl:remove', d.id)} />}
      </div>
    </article>
  )
}
