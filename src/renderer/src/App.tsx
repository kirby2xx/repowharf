import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { ArrowLeft, ArrowRight, ArrowUpCircle, Check, Compass, Download, Hammer, LayoutGrid, PanelLeft, RefreshCw, Rocket, Search, Settings as Cog, ShieldQuestion, X } from 'lucide-react'
import { act, back, bytes, dismiss, forward, go, left, toast, useApp, useRoute, useUi, type Route } from './store'
import { Avatar, Bar, Button, Modal } from './ui/bits'
import { DEVELOPER } from '../../shared/config'
import { Developer } from './pages/Developer'
import { Discover } from './pages/Discover'
import { Repo } from './pages/Repo'
import { AppPage, Library } from './pages/Library'
import { Downloads, LABEL } from './pages/Downloads'
import { Builds } from './pages/Build'
import { Settings } from './pages/Settings'

const NAV = [
  { page: 'discover', label: 'Discover', icon: Compass }, { page: 'library', label: 'Library', icon: LayoutGrid }, { page: 'developer', label: `By ${DEVELOPER}`, icon: Rocket }, { page: 'downloads', label: 'Downloads', icon: Download },
  { page: 'build', label: 'Build', icon: Hammer }, { page: 'settings', label: 'Settings', icon: Cog }
] as const

export function App() {
  const route = useRoute()
  useEffect(() => {
    const mouse = (e: MouseEvent) => { if (e.button === 3) back(); if (e.button === 4) forward() }
    const key = (e: KeyboardEvent) => { if (e.altKey && e.key === 'ArrowLeft') back(); if (e.altKey && e.key === 'ArrowRight') forward() }
    addEventListener('mouseup', mouse); addEventListener('keydown', key)
    return () => { removeEventListener('mouseup', mouse); removeEventListener('keydown', key) }
  }, [])
  const key = route.page === 'repo' ? `repo:${route.repo}` : route.page === 'library' ? `lib:${route.app ?? ''}` : route.page === 'build' ? `build:${route.id ?? ''}` : route.page
  return (
    <MotionConfig reducedMotion="user">
      <div className="shell">
        <TitleBar />
        <div className="middle">
          <Sidebar route={route} />
          <main><motion.div key={key} className="scroll" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.18 }}><View route={route} /></motion.div></main>
        </div>
        <Dock />
      </div>
      <Approvals /><Toasts />
    </MotionConfig>
  )
}
function View({ route: r }: { route: Route }) {
  switch (r.page) {
    case 'discover': return <Discover q={r.q} topic={r.topic} />
    case 'repo': return <Repo key={`${r.repo}${r.tab ?? ''}`} repo={r.repo} summary={r.summary} tab={r.tab} />
    case 'library': return r.app ? <AppPage id={r.app} /> : <Library />
    case 'developer': return <Developer />
    case 'downloads': return <Downloads />
    case 'build': return <Builds id={r.id} />
    case 'settings': return <Settings />
  }
}

function TitleBar() {
  const at = useUi((u) => u.at), n = useUi((u) => u.history.length), route = useRoute(), account = useApp((a) => a.account)
  const [text, setText] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (route.page === 'discover') setText(route.q ?? '') }, [route])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey && e.key.toLowerCase() === 'k') || (e.key === '/' && !(e.target as HTMLElement).closest('input, textarea, select'))) { e.preventDefault(); input.current?.select() } }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [])
  const submit = () => {
    const q = text.trim(), m = /^(?:https?:\/\/)?github\.com\/([\w-]+\/[\w.-]+)/i.exec(q)
    if (m) go({ page: 'repo', repo: m[1].replace(/\.git$/, '') })
    else if (q) go({ page: 'discover', q })
  }
  return (
    <header className="titlebar">
      <Logo />
      <Button kind="quiet" size="small" icon={<ArrowLeft />} aria-label="Back" disabled={!at} onClick={back} />
      <Button kind="quiet" size="small" icon={<ArrowRight />} aria-label="Forward" disabled={at >= n - 1} onClick={forward} />
      <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); submit() }}><Search /><input ref={input} type="search" placeholder="Search GitHub, or paste a repository address" aria-label="Search GitHub" value={text} onChange={(e) => setText(e.target.value)} /></form>
      <button type="button" className="who" onClick={() => go({ page: 'settings' })}>{account ? <><Avatar src={account.avatarUrl} name={account.login} />{account.login}</> : 'Sign in'}</button>
    </header>
  )
}
const Logo = () => <svg className="logo" viewBox="0 0 24 24" aria-label="Repowharf"><rect width="24" height="24" rx="7" fill="#8f6bff" /><path d="M12 4.6v6.2" stroke="#fff" strokeWidth="2.2" strokeLinecap="round"/><path d="M6 11.6v2.7a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4v-2.7" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" fill="none"/><circle cx="12" cy="12.2" r="2.3" fill="#15121e" stroke="#fff" strokeWidth="1.8"/></svg>

function Sidebar({ route }: { route: Route }) {
  const small = useApp((a) => a.settings.sidebarCollapsed), apps = useApp((a) => a.library), downloads = useApp((a) => a.downloads), builds = useApp((a) => a.builds), fleet = useApp((a) => a.fleet)
  const count: Partial<Record<Route['page'], number>> = {
    downloads: downloads.filter((d) => d.status !== 'done' && d.status !== 'failed').length, library: apps.filter((a) => a.updateAvailable).length, developer: fleet.apps.filter((a) => a.update).length, build: builds.filter((b) => b.status === 'running').length
  }
  const page = route.page === 'repo' ? 'discover' : route.page
  return (
    <motion.nav className={`sidebar ${small ? 'small' : ''}`} initial={false} animate={{ width: small ? 64 : 232 }} transition={{ type: 'spring', stiffness: 420, damping: 40 }}>
      <div className="nav">{NAV.map(({ page: p, label, icon: I }) => (
        <button key={p} type="button" className={p === page && !(route.page === 'library' && route.app) ? 'on' : ''} title={small ? label : undefined} aria-label={label} aria-current={p === page ? 'page' : undefined} onClick={() => go({ page: p })}>
          {p === page && <motion.span layoutId="nav" className="nav-bg" transition={{ type: 'spring', stiffness: 520, damping: 42 }} />}
          <I /><span className="nav-label">{label}</span>{!!count[p] && <span className="count">{count[p]}</span>}
        </button>))}</div>
      {apps.length > 0 && <div className="nav apps">{!small && <h2>Installed</h2>}{apps.map((a) => (
        <button key={a.id} type="button" title={a.name} className={route.page === 'library' && route.app === a.id ? 'on plain' : ''} onClick={() => go({ page: 'library', app: a.id })}>
          <Avatar src={a.avatarUrl} name={a.repo} /><span className="nav-label">{a.name}</span>{a.running ? <span className="dot run" title="Running" /> : a.updateAvailable ? <span className="dot" title="Update available" /> : null}
        </button>))}</div>}
      <UpdateButton small={small} />
      <button type="button" className="collapse" aria-label={small ? 'Expand sidebar' : 'Collapse sidebar'} title={small ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => act('set:update', { sidebarCollapsed: !small })}><PanelLeft /></button>
    </motion.nav>
  )
}

/** Always in the sidebar: check, then update, then restart. */
export function useSelfUpdate() {
  const u = useApp((a) => a.selfUpdate)
  switch (u.status) {
    case 'available': return { u, text: `Update to ${u.version}`, icon: <ArrowUpCircle />, hot: true, run: () => act('self:download') }
    case 'downloading': return { u, text: `Updating, ${Math.round(u.percent * 100)}%`, icon: <RefreshCw className="spin" />, hot: true, run: undefined }
    case 'ready': return { u, text: 'Restart to update', icon: <ArrowUpCircle />, hot: true, run: () => act('self:install') }
    case 'checking': return { u, text: 'Checking', icon: <RefreshCw className="spin" />, hot: false, run: undefined }
    case 'none': return { u, text: 'Up to date', icon: <Check />, hot: false, run: () => act('self:check') }
    default: return { u, text: 'Check for updates', icon: <RefreshCw />, hot: false, run: () => act('self:check') }
  }
}
function UpdateButton({ small }: { small: boolean }) {
  const { u, text, icon, hot, run } = useSelfUpdate()
  useEffect(() => { if (u.status === 'error' && u.error) toast('bad', u.error) }, [u.status, u.error])
  return <button type="button" className={`self ${hot ? 'hot' : ''}`} disabled={!run} aria-label={`Repowharf: ${text}`} title={small || !hot ? `Repowharf: ${text}` : undefined} onClick={run}>
    {u.status === 'downloading' && <span className="self-fill" style={{ transform: `scaleX(${u.percent})` }} />}{icon}<span className="nav-label">{text}</span></button>
}

function Dock() {
  const all = useApp((a) => a.downloads), route = useRoute()
  const d = all.find((x) => ['downloading', 'verifying', 'scanning', 'installing'].includes(x.status)) ?? all.find((x) => x.status === 'queued')
  const more = all.filter((x) => ['downloading', 'queued', 'verifying', 'scanning', 'installing'].includes(x.status)).length - 1
  return (
    <AnimatePresence>
      {d && route.page !== 'downloads' && (
        <motion.button type="button" className="dock" initial={{ height: 0 }} animate={{ height: 58 }} exit={{ height: 0 }} transition={{ type: 'spring', stiffness: 420, damping: 40 }} onClick={() => go({ page: 'downloads' })}>
          <Avatar src={d.avatarUrl} name={d.repo} />
          <span className="dock-main"><span><strong>{d.repo.split('/')[1]} {d.tag}</strong><span className="muted">{LABEL[d.status]}{more > 0 ? `, ${more} more` : ''}</span></span><Bar v={d.total ? d.received / d.total : 0} busy={!['downloading', 'queued'].includes(d.status)} /></span>
          {d.status === 'downloading' && <span className="dock-speed"><strong>{bytes(d.speed)}/s</strong><span className="muted">{left(d.eta)}</span></span>}
        </motion.button>)}
    </AnimatePresence>
  )
}

function Approvals() {
  const list = useApp((a) => a.approvals)
  const r = list[0]
  const answer = (ok: boolean, alt = false) => r && act('approval:answer', r.id, ok, alt)
  return (
    <Modal open={!!r} onClose={() => answer(false)} label={r?.title ?? ''} wide>
      {r && <div key={r.id}>
        <div className={`ask ${r.kind}`}><ShieldQuestion /><div><h2>{r.title}</h2><p>{r.body}</p></div></div>
        {r.commands && <pre className="commands">{r.commands.join('\n')}</pre>}
        <dl className="ask-facts">{r.facts.map((f, i) => <div key={i}><dt>{f.label}</dt><dd className={`${f.tone ?? ''} ${f.mono ? 'mono' : ''}`}>{f.value}</dd></div>)}</dl>
        <div className="modal-foot"><Button data-autofocus onClick={() => answer(false)}>Cancel</Button>{r.alt && <Button onClick={() => answer(true, true)}>{r.alt}</Button>}<Button kind={r.kind === 'uninstall' || r.kind === 'flagged' ? 'danger' : 'primary'} onClick={() => answer(true)}>{r.confirm}</Button></div>
      </div>}
    </Modal>
  )
}
function Toasts() {
  const list = useUi((u) => u.toasts)
  return <div className="toasts" aria-live="polite"><AnimatePresence>{list.map((t) => (
    <motion.div key={t.id} layout className={`toast ${t.tone}`} initial={{ opacity: 0, x: 40 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 40 }} transition={{ type: 'spring', stiffness: 460, damping: 38 }}>
      <span>{t.text}</span>{t.appId && <Button size="small" onClick={() => { go({ page: 'library', app: t.appId }); dismiss(t.id) }}>Show</Button>}<Button kind="quiet" size="small" icon={<X />} aria-label="Dismiss" onClick={() => dismiss(t.id)} /></motion.div>))}</AnimatePresence></div>
}
