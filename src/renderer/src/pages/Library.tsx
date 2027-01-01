import { useState } from 'react'
import { ArrowUpCircle, FolderInput, FolderOpen, FolderPlus, Play, RefreshCw, Square, Trash2 } from 'lucide-react'
import type { LibraryApp, UpdatePolicy } from '../../../shared/types'
import { addFolder } from '../ui/Install'
import { act, ago, day, go, played, toast, useApp, useLoad, api } from '../store'
import { Button, Cover, Modal, ModalHead, Select } from '../ui/bits'

export async function checkAll(id?: number) {
  const n = await act('lib:checkUpdates', id)
  if (n !== undefined) toast(n ? 'good' : 'info', n ? `${n} ${n === 1 ? 'update' : 'updates'} found.` : 'Everything is up to date.')
}
export function LaunchButton({ a, big }: { a: LibraryApp; big?: boolean }) {
  if (a.missing && !a.running) return <Button size={big ? 'big' : undefined} icon={<RefreshCw />} title="Its files were removed outside Repowharf" onClick={() => go({ page: 'repo', repo: a.repo })}>Install again</Button>
  return a.running ? <Button size={big ? 'big' : undefined} icon={<Square />} onClick={() => act('lib:stop', a.id)}>Close app</Button>
    : <Button kind="primary" size={big ? 'big' : undefined} icon={<Play />} disabled={a.moving} onClick={() => act('lib:launch', a.id)}>Open</Button>
}
const word = (a: LibraryApp) => (a.versions.some((v) => v.installerFile) ? 'Uninstall' : 'Delete')
const DeleteButton = ({ a }: { a: LibraryApp }) =>
  <Button kind="quiet" className="delete" icon={<Trash2 />} aria-label={`${word(a)} ${a.name}`} title={a.running ? `Close ${a.name} first` : word(a)} disabled={a.running || a.moving} onClick={() => act('lib:uninstall', a.id)} />
function MoveButton({ a, text }: { a: LibraryApp; text?: string }) {
  const [open, setOpen] = useState(false)
  const setup = a.versions.some((v) => v.installerFile)
  return <>
    <Button kind={text ? 'plain' : 'quiet'} size={text ? 'small' : undefined} icon={<FolderInput />} busy={a.moving} disabled={a.running || setup} aria-label={text ? undefined : `Move ${a.name}`}
      title={setup ? 'Its own installer put it here, so it can’t be moved. Uninstall it, then install it again in the new folder.' : a.running ? `Close ${a.name} first` : 'Move to another folder'} onClick={() => setOpen(true)}>{text}</Button>
    <Modal open={open} onClose={() => setOpen(false)} label={`Move ${a.name}`}><MoveBody a={a} onClose={() => setOpen(false)} /></Modal>
  </>
}
function MoveBody({ a, onClose }: { a: LibraryApp; onClose: () => void }) {
  const folders = useApp((s) => s.settings.libraryFolders)
  const [to, setTo] = useState(folders.find((f) => f !== a.folder) ?? '')
  return <><ModalHead title={`Move ${a.name}`} onClose={onClose} />
    <div className="choices">{folders.map((f) => <button key={f} type="button" disabled={f === a.folder} className={`choice ${f === to ? 'on' : ''}`} onClick={() => setTo(f)}><span className="mono">{f}</span>{f === a.folder && <span className="muted">It’s here now</span>}</button>)}</div>
    <div className="modal-foot"><Button icon={<FolderPlus />} style={{ marginRight: 'auto' }} onClick={async () => { const f = await addFolder(); if (f && f !== a.folder) setTo(f) }}>Choose another folder</Button>
      <Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!to || to === a.folder} onClick={() => { void act('lib:move', a.id, to); onClose() }}>Move</Button></div></>
}
export function Library() {
  const apps = useApp((a) => a.library)
  const [text, setText] = useState('')
  const [sort, setSort] = useState<'recent' | 'name' | 'updates'>('recent')
  const [busy, setBusy] = useState(false)
  if (!apps.length) return (
    <div className="page"><div className="empty tall"><h1>Your library is empty</h1><p>Install something from Discover and it appears here, ready to open and update.</p><Button kind="primary" onClick={() => go({ page: 'discover' })}>Find an app</Button></div></div>
  )
  const list = apps.filter((a) => a.repo.toLowerCase().includes(text.toLowerCase())).sort((a, b) =>
    sort === 'name' ? a.name.localeCompare(b.name) : sort === 'updates' ? +b.updateAvailable - +a.updateAvailable : (b.lastLaunched ?? b.addedAt).localeCompare(a.lastLaunched ?? a.addedAt))
  return (
    <div className="page">
      <div className="head"><h1>Library</h1><div className="row">
        <input placeholder="Filter" aria-label="Filter library" value={text} onChange={(e) => setText(e.target.value)} />
        <Select label="Sort by" value={sort} onChange={setSort} options={[{ value: 'recent', label: 'Last opened' }, { value: 'name', label: 'Name' }, { value: 'updates', label: 'Updates first' }]} />
        <Button icon={<RefreshCw />} busy={busy} onClick={async () => { setBusy(true); await checkAll(); setBusy(false) }}>Check for updates</Button></div></div>
      <div className="grid lib">{list.map((a) => {
        const v = a.versions.find((x) => x.id === a.activeVersion)
        return (
          <article key={a.id} className="card app">
            <button type="button" className="card-open" aria-label={a.name} onClick={() => go({ page: 'library', app: a.id })}><Cover repo={a.repo} avatar={a.avatarUrl} /></button>
            <div className="card-text"><span className="card-tools"><MoveButton a={a} /><DeleteButton a={a} /></span><span className="card-name">{a.name}</span><span className="card-owner">{a.missing ? 'Not on this PC any more' : v?.tag ?? 'Not installed'}</span>
              <div className="row"><LaunchButton a={a} />{a.updateAvailable && <Button icon={<ArrowUpCircle />} className="update" onClick={() => act('lib:update', a.id)}>Update</Button>}</div></div>
          </article>
        )
      })}</div>
    </div>
  )
}

export function AppPage({ id }: { id: number }) {
  const a = useApp((s) => s.library).find((x) => x.id === id)
  const dl = useApp((s) => s.downloads).find((d) => d.repo === a?.repo && ['queued', 'downloading', 'verifying', 'scanning', 'installing'].includes(d.status))
  const [choose, setChoose] = useState(false)
  const [busy, setBusy] = useState(0)
  if (!a) return <Library />
  const v = a.versions.find((x) => x.id === a.activeVersion)
  return (
    <div className="page repo">
      <header className="hero"><Cover repo={a.repo} avatar={a.avatarUrl} size="hero" /><div className="hero-text"><h1>{a.name}</h1><p>{a.description}</p></div></header>
      <div className="launch-row">
        <LaunchButton a={a} big />
        {a.updateAvailable && <Button size="big" className="update" busy={!!dl} icon={<ArrowUpCircle />} onClick={() => act('lib:update', a.id)}>{dl ? 'Updating' : `Update to ${a.latestTag}`}</Button>}
        <dl><div><dt>Last opened</dt><dd>{a.lastLaunched ? ago(a.lastLaunched) : 'Never'}</dd></div><div><dt>Time used</dt><dd>{a.runSeconds ? played(a.runSeconds) : 'None yet'}</dd></div><div><dt>Version</dt><dd>{v?.tag ?? 'None'}</dd></div></dl>
      </div>
      <section className="panel">
        <h2>Versions</h2>
        <div className="rows">{a.versions.map((x) => (
          <div key={x.id}><span><strong>{x.tag}</strong><span className="muted">{x.source === 'build' ? 'Built on this PC' : `Released ${day(x.publishedAt)}`}, installed {ago(x.installedAt)}</span></span>
            {x.id === a.activeVersion ? <span className="tag good">In use</span> :
              <Button size="small" busy={busy === x.id} onClick={async () => { setBusy(x.id); await act('lib:useVersion', a.id, x.id); setBusy(0) }}>Use this version</Button>}
              <Button size="small" kind="quiet" icon={<Trash2 />} className="delete" aria-label={`Delete ${x.tag}`} title="Delete this version" onClick={() => act('lib:removeVersion', a.id, x.id)} />
          </div>))}</div>
        <p className="muted">{a.kind === 'portable' ? 'Each version has its own folder, so settings an app saves beside itself stay with that version.' : 'Switching version runs that version’s installer again.'} <button type="button" className="link" onClick={() => go({ page: 'repo', repo: a.repo, tab: 'releases' })}>Get another version</button></p>
      </section>
      <section className="panel">
        <h2>Options</h2>
        <div className="rows">
          <div><span><strong>Program</strong><span className="muted mono break">{v?.exe ?? 'None chosen'}</span></span><Button size="small" onClick={() => setChoose(true)}>Change</Button></div>
          <div><span><strong>Updates</strong><span className="muted">{a.checkedAt ? `Checked ${ago(a.checkedAt)}` : 'Not checked yet'}</span></span>
            <Select<UpdatePolicy> label="Updates" value={a.updatePolicy} onChange={(p) => act('lib:setPolicy', a.id, p)} options={[{ value: 'default', label: 'Same as Settings' }, { value: 'notify', label: 'Tell me' }, { value: 'download', label: 'Download, then ask' }, { value: 'install', label: 'Install automatically' }, { value: 'off', label: 'Never check' }]} />
            <Button size="small" busy={busy === -1} onClick={async () => { setBusy(-1); await checkAll(a.id); setBusy(0) }}>Check now</Button></div>
          <div><span><strong>Folder</strong><span className="muted mono break">{v?.dir || 'Unknown'}</span></span><Button size="small" icon={<FolderOpen />} onClick={() => act('lib:reveal', a.id)}>Open</Button><MoveButton a={a} text="Move" /></div>
        </div>
      </section>
      <div className="row"><Button onClick={() => go({ page: 'repo', repo: a.repo })}>View repository</Button><Button kind="danger" icon={<Trash2 />} onClick={() => act('lib:uninstall', a.id)}>{word(a)}</Button></div>
      <Modal open={choose} onClose={() => setChoose(false)} label="Choose program"><Programs a={a} onClose={() => setChoose(false)} /></Modal>
    </div>
  )
}
function Programs({ a, onClose }: { a: LibraryApp; onClose: () => void }) {
  const list = useLoad(`exe:${a.id}`, () => api('lib:candidates', a.id))
  const v = a.versions.find((x) => x.id === a.activeVersion)
  return <><ModalHead title={`Which program opens ${a.name}?`} onClose={onClose} />
    <div className="choices">{list.data?.map((p) => <button key={p} type="button" className={`choice ${p === v?.exe ? 'on' : ''}`} onClick={async () => { await act('lib:setExe', a.id, p); onClose() }}><span className="mono break">{p.slice(v!.dir.length + 1)}</span></button>)}
      {list.data && !list.data.length && <p className="muted">No programs were found in its folder.</p>}</div>
    <div className="modal-foot"><Button onClick={async () => { await act('lib:browseExe', a.id); onClose() }}>Browse for it</Button></div></>
}
