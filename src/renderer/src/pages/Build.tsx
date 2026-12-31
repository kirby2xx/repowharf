import { useEffect, useRef, useState } from 'react'
import { Check, ExternalLink, FolderOpen, Hammer, Plus, Square, Trash2, X } from 'lucide-react'
import type { Build as B, BuildStep } from '../../../shared/types'
import { act, ago, api, go, useApp, useEvent } from '../store'
import { Avatar, Button, Select, Toggle } from '../ui/bits'

const STATUS: Record<B['status'], string> = { fetching: 'Getting the source', ready: 'Ready to build', unsupported: 'Can’t build this one', awaiting: 'Waiting for your approval', running: 'Building', succeeded: 'Built', failed: 'Failed', cancelled: 'Cancelled' }

export function Builds({ id }: { id?: string }) {
  const builds = useApp((a) => a.builds)
  const [text, setText] = useState(''), [ref, setRef] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const open = builds.find((b) => b.id === id)
  const start = async () => {
    const m = /^(?:https?:\/\/github\.com\/)?([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(text.trim())
    if (!m) return setError('Enter it as owner/name, or paste a GitHub address.')
    setBusy(true); setError('')
    try { const r = await api('gh:repo', m[1]); go({ page: 'build', id: await api('build:start', r, ref.trim() || r.defaultBranch) }); setText('') } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  if (open) return <Detail key={open.id} b={open} />
  return (
    <div className="page">
      <h1>Build assistant</h1>
      <p className="lead">Turn a repository’s source code into a program on this PC. Repowharf works out the commands, shows them to you, and runs them only when you approve.</p>
      <form className="build-form" onSubmit={(e) => { e.preventDefault(); void start() }}>
        <input placeholder="owner/name or GitHub address" aria-label="Repository" value={text} onChange={(e) => setText(e.target.value)} />
        <input placeholder="Branch or tag (optional)" aria-label="Branch or tag" value={ref} onChange={(e) => setRef(e.target.value)} />
        <Button kind="primary" type="submit" icon={<Hammer />} busy={busy}>Get source</Button>
      </form>
      {error && <p className="bad">{error}</p>}
      <div className="dl-list">{builds.map((b) => (
        <article key={b.id} className="dl"><Avatar src={b.avatarUrl} name={b.repo} /><div className="dl-main"><div className="dl-title"><button type="button" className="link" onClick={() => go({ page: 'build', id: b.id })}>{b.repo}</button><span className="muted">{b.ref}</span></div>
          <div className="dl-meta"><span className={b.status === 'failed' ? 'bad' : b.status === 'succeeded' ? 'good' : ''}>{STATUS[b.status]}</span><span>{ago(b.createdAt)}</span></div></div>
          <Button onClick={() => go({ page: 'build', id: b.id })}>Open</Button></article>))}</div>
      <p className="muted">Works with .NET, Visual Studio, Rust, Node.js, Tauri, Go, CMake, Gradle, Maven and Python projects.</p>
    </div>
  )
}

function Detail({ b }: { b: B }) {
  const [plan, setPlan] = useState(0)
  const [steps, setSteps] = useState<BuildStep[]>([])
  const [log, setLog] = useState('')
  const [checking, setChecking] = useState(false)
  const box = useRef<HTMLPreElement>(null)
  const p = b.plans[plan], running = b.status === 'running' || b.status === 'awaiting'
  useEffect(() => { if (p) setSteps(p.steps) }, [plan, b.plans.length]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void api('build:log', b.id).then(setLog, () => {}) }, [b.id])
  useEvent('buildLog', (e) => { if (e.id === b.id) setLog((l) => (l + e.chunk).slice(-400_000)) })
  useEffect(() => { const e = box.current; if (e && e.scrollHeight - e.scrollTop - e.clientHeight < 260) e.scrollTop = e.scrollHeight }, [log])
  const missing = p?.tools.filter((t) => !t.version) ?? []
  const edit = (i: number, x: Partial<BuildStep>) => setSteps((s) => s.map((v, j) => (j === i ? { ...v, ...x } : v)))
  return (
    <div className="page">
      <div className="head"><div><h1>{b.repo.split('/')[1]}</h1><p className="muted">{b.ref}, {b.status === 'running' && b.step ? b.step : STATUS[b.status]}</p></div>
        <div className="row">
          <Button onClick={() => go({ page: 'repo', repo: b.repo })}>View repository</Button>
          {b.status !== 'fetching' && <Button icon={<FolderOpen />} onClick={() => act('build:reveal', b.id)}>Open folder</Button>}
          {!running && b.status !== 'fetching' && <Button kind="danger" icon={<Trash2 />} onClick={async () => { await act('build:remove', b.id); go({ page: 'build' }) }}>Delete</Button>}
        </div></div>
      {b.status === 'fetching' && <div className="bar busy"><span /></div>}
      {b.error && <div className="notice bad">{b.error}</div>}
      {b.artifacts.length > 0 && <section className="panel"><h2>Programs it made</h2><div className="rows">{b.artifacts.map((a) => (
        <div key={a}><span className="mono break">{a}</span>{/\.exe$/i.test(a) && <Button size="small" kind="primary" icon={<Plus />} onClick={async () => { const id = await act('build:addToLibrary', b.id, a); if (id) go({ page: 'library', app: id }) }}>Add to library</Button>}</div>))}</div></section>}
      {b.status === 'succeeded' && !b.artifacts.length && <div className="notice">The build finished, but it made no EXE or MSI. It may be a library or a website. Open the folder to look.</div>}
      {p && <section className="panel">
        <div className="head"><h2>Build steps</h2>{b.plans.length > 1 && <Select label="Project type" value={plan} onChange={setPlan} options={b.plans.map((x, i) => ({ value: i, label: `${x.label} (${x.manifest})` }))} />}</div>
        <p className="muted">Detected as {p.label} from <span className="mono">{p.manifest}</span>.{p.note && ` ${p.note}`}</p>
        <div className="tools">{p.tools.map((t) => <span key={t.command} className={t.version ? '' : 'missing'}>{t.version ? <Check /> : <X />}{t.name}{t.version ? <span className="muted">{/\d[\w.]*/.exec(t.version)?.[0]}</span> : <button type="button" className="link" onClick={() => act('app:openExternal', t.url)}>Get it<ExternalLink /></button>}</span>)}
          {missing.length > 0 && <Button size="small" busy={checking} onClick={async () => { setChecking(true); await act('build:recheck', b.id); setChecking(false) }}>Check again</Button>}</div>
        <ol className="steps">{steps.map((s, i) => <li key={i} className={s.enabled ? '' : 'off'}><Toggle label={`Run ${s.label}`} on={s.enabled} onChange={(v) => edit(i, { enabled: v })} /><label><span>{s.label}</span><input className="mono" spellCheck={false} value={s.command} disabled={running} onChange={(e) => edit(i, { command: e.target.value })} /></label></li>)}</ol>
        <div className="row">{b.status === 'running' ? <Button size="big" icon={<Square />} onClick={() => act('build:cancel', b.id)}>Stop build</Button>
          : <Button size="big" kind="primary" icon={<Hammer />} disabled={running || !steps.some((s) => s.enabled)} onClick={() => act('build:run', b.id, plan, steps)}>Review and build</Button>}
          {missing.length > 0 && <span className="muted">Needs {missing.map((t) => t.name).join(' and ')} first.</span>}</div>
      </section>}
      {log && <pre ref={box} className="log" aria-label="Build log" tabIndex={0}>{log.trimStart()}</pre>}
    </div>
  )
}
