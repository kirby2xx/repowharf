import { useState, type ReactNode } from 'react'
import { FolderPlus, X } from 'lucide-react'
import type { DeviceCode, Settings as S, UpdateMode } from '../../../shared/types'
import { act, api, toast, useApp, useEvent } from '../store'
import { Avatar, Button, Select, Toggle } from '../ui/bits'
import { addFolder } from '../ui/Install'
import { useSelfUpdate } from '../App'

const set = (p: Partial<S>) => act('set:update', p)
const Row = ({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) => <div><span><strong>{title}</strong>{note && <span className="muted">{note}</span>}</span>{children}</div>

export function Settings() {
  const s = useApp((a) => a.settings), rate = useApp((a) => a.rate), version = useApp((a) => a.version), self = useSelfUpdate()
  return (
    <div className="page narrow">
      <h1>Settings</h1>
      <Account />
      <section className="panel"><h2>Library folders</h2><div className="rows">
        {s.libraryFolders.map((f) => <div key={f}><span className="mono break">{f}</span>
          {f === s.defaultFolder ? <span className="tag good">Default</span> : <><Button size="small" onClick={() => set({ defaultFolder: f })}>Make default</Button>
            <Button size="small" kind="quiet" icon={<X />} aria-label="Remove from list" title="Remove from this list. Apps already there stay installed." onClick={() => set({ libraryFolders: s.libraryFolders.filter((x) => x !== f) })} /></>}</div>)}
        <Row title="Saved files" note={<span className="mono break">{s.downloadsFolder}</span>}><Button size="small" onClick={async () => { const f = await act('set:pickFolder', 'Choose where saved files go'); if (f) void set({ downloadsFolder: f }) }}>Change</Button></Row>
      </div><Button icon={<FolderPlus />} onClick={addFolder}>Add folder</Button></section>
      <section className="panel"><h2>Downloads</h2><div className="rows">
        <Row title="Prefer" note="When a release offers both."><Select label="Prefer" value={s.preferredAsset} onChange={(v) => set({ preferredAsset: v })} options={[{ value: 'installer', label: 'Installers' }, { value: 'portable', label: 'Portable versions' }]} /></Row>
        <Row title="Downloads at once"><Select label="Downloads at once" value={s.concurrency} onChange={(v) => set({ concurrency: v })} options={[1, 2, 3, 4, 5].map((v) => ({ value: v, label: String(v) }))} /></Row>
      </div></section>
      <section className="panel"><h2>Updates</h2><div className="rows">
        <Row title="When an app has an update" note="Installers always wait for you to press Install."><Select<UpdateMode> label="When an app has an update" value={s.updateMode} onChange={(v) => set({ updateMode: v })} options={[{ value: 'notify', label: 'Tell me' }, { value: 'download', label: 'Download, then ask' }, { value: 'install', label: 'Install automatically' }]} /></Row>
        <Row title="Check"><Select label="Check" value={s.updateIntervalHours} onChange={(v) => set({ updateIntervalHours: v })} options={[{ value: 1, label: 'Every hour' }, { value: 6, label: 'Every 6 hours' }, { value: 24, label: 'Every day' }, { value: 0, label: 'Only when I ask' }]} /></Row>
        <Row title="Include pre-releases" note="Beta and test versions."><Toggle label="Include pre-releases" on={s.includePrerelease} onChange={(v) => set({ includePrerelease: v })} /></Row>
        <Row title="Show Windows notifications"><Toggle label="Show Windows notifications" on={s.notifications} onChange={(v) => set({ notifications: v })} /></Row>
      </div></section>
      <VirusTotal />
      <section className="panel"><h2>About Repowharf</h2><div className="rows"><Row title={`Version ${version}`} note={self.u.status === 'error' ? self.u.error : self.u.status === 'none' ? 'You have the newest version.' : 'Updates come from Repowharf’s own releases. Your library and settings stay.'}>
        <Button kind={self.hot ? 'primary' : 'plain'} icon={self.icon} disabled={!self.run} onClick={self.run}>{self.text}</Button></Row></div></section>
      <p className="muted">Not made by or connected with GitHub, Inc.{rate && ` ${rate.remaining.toLocaleString()} of ${rate.limit.toLocaleString()} GitHub requests left this hour.`}</p>
    </div>
  )
}

function Account() {
  const account = useApp((a) => a.account), clientId = useApp((a) => a.settings.githubClientId)
  const [token, setToken] = useState(''), [busy, setBusy] = useState(''), [error, setError] = useState(''), [code, setCode] = useState<DeviceCode | null>(null), [cid, setCid] = useState(clientId)
  useEvent('device', (e) => { setCode(null); if (e.ok) toast('good', 'Signed in to GitHub.'); else setError(e.error ?? 'Sign-in failed.') })
  const run = async (name: string, f: () => Promise<unknown>) => { setBusy(name); setError(''); try { await f() } catch (e) { setError((e as Error).message) } finally { setBusy('') } }
  if (account) return (
    <section className="panel"><h2>GitHub account</h2><div className="rows"><div><Avatar src={account.avatarUrl} name={account.login} /><span><strong>{account.name ?? account.login}</strong><span className="muted">{account.login}{account.persisted ? '' : ', until you close the app'}</span></span><Button onClick={() => act('auth:signOut')}>Sign out</Button></div></div></section>
  )
  return (
    <section className="panel"><h2>GitHub account</h2>
      <p className="muted">Optional. Signing in raises the request limit from 60 to 5,000 an hour, and adds your stars, private repositories and the Windows download filter.</p>
      <form className="field" onSubmit={(e) => { e.preventDefault(); void run('token', async () => { await api('auth:token', token); setToken('') }) }}>
        <label htmlFor="token">Access token</label>
        <div className="row"><input id="token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_…" /><Button kind="primary" type="submit" busy={busy === 'token'} disabled={!token.trim()}>Sign in</Button><Button onClick={() => act('app:openExternal', 'https://github.com/settings/personal-access-tokens/new')}>Create one</Button></div>
        <span className="muted">Encrypted with your Windows account and sent only to GitHub.</span>
      </form>
      <div className="row"><Button busy={busy === 'cli'} onClick={() => run('cli', () => api('auth:cli'))}>Use my GitHub CLI sign-in</Button></div>
      <details><summary>Sign in with a code in your browser</summary>
        <p className="muted">GitHub needs an app registration for this. Register an OAuth app with Device Flow turned on, then paste its client ID.</p>
        {code ? <div className="device"><strong className="mono">{code.userCode}</strong><p>Enter this code on GitHub. This page updates when you finish.</p><div className="row"><Button kind="primary" onClick={() => { void navigator.clipboard?.writeText(code.userCode).catch(() => {}); void act('app:openExternal', code.verificationUri) }}>Copy code and open GitHub</Button><Button onClick={() => { void act('auth:deviceCancel'); setCode(null) }}>Cancel</Button></div></div>
          : <div className="row"><input aria-label="OAuth client ID" placeholder="Client ID" value={cid} onChange={(e) => setCid(e.target.value)} /><Button busy={busy === 'device'} onClick={() => run('device', async () => { await api('set:update', { githubClientId: cid.trim() }); setCode(await api('auth:deviceStart')) })}>Get a code</Button><Button onClick={() => act('app:openExternal', 'https://github.com/settings/applications/new')}>Register an app</Button></div>}
      </details>
      {error && <p className="bad" role="alert">{error}</p>}
    </section>
  )
}
function VirusTotal() {
  const has = useApp((a) => a.hasVtKey), auto = useApp((a) => a.settings.vtAutoCheck)
  const [key, setKey] = useState('')
  return (
    <section className="panel"><h2>VirusTotal</h2>
      <p className="muted">Optional. Looks up each download’s fingerprint with about 70 antivirus engines. The file itself is never uploaded unless you ask.</p>
      {has ? <div className="rows"><Row title="Check every download"><Toggle label="Check every download" on={auto} onChange={(v) => set({ vtAutoCheck: v })} /></Row><Row title="API key" note="Saved and encrypted"><Button size="small" onClick={() => act('set:vtKey', null)}>Remove</Button></Row></div>
        : <form className="row" onSubmit={async (e) => { e.preventDefault(); await act('set:vtKey', key); setKey('') }}><input type="password" autoComplete="off" aria-label="VirusTotal API key" placeholder="API key" value={key} onChange={(e) => setKey(e.target.value)} /><Button kind="primary" type="submit" disabled={!key.trim()}>Save key</Button><Button onClick={() => act('app:openExternal', 'https://www.virustotal.com/gui/my-apikey')}>Get a free key</Button></form>}
    </section>
  )
}
