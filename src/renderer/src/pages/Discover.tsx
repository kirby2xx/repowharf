import { useEffect, useMemo, useState } from 'react'
import { Star } from 'lucide-react'
import type { RepoSummary, SearchQuery } from '../../../shared/types'
import { api, compact, go, useApp, useLoad, type ApiError } from '../store'
import { Button, CardSkeletons, Cover, Problem, RepoCard, Select, Toggle } from '../ui/bits'

const TOPICS = [
  { label: 'Emulators', topic: 'emulator' }, { label: 'Game launchers', topic: 'game-launcher' }, { label: 'Game mods', topic: 'modding' },
  { label: 'Media', topic: 'media-player' }, { label: 'Customise Windows', topic: 'windows-customization' }, { label: 'Utilities', topic: 'windows-app' },
  { label: 'Productivity', topic: 'productivity windows' }, { label: 'Developer tools', topic: 'developer-tools windows' }
]
const LANGUAGES = ['', 'C#', 'C++', 'C', 'Rust', 'Go', 'TypeScript', 'JavaScript', 'Python', 'Java', 'Kotlin', 'Dart', 'Zig']
const since = (days: number) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
const query = (q: Partial<SearchQuery>): SearchQuery => ({ text: '', language: '', topic: '', sort: 'stars', page: 1, ...q })

export function Discover({ q, topic }: { q?: string; topic?: string }) {
  const account = useApp((a) => a.account)
  return (
    <div className="page">
      <div className="chips">
        <button type="button" className={!q && !topic ? 'on' : ''} onClick={() => go({ page: 'discover' })}>Home</button>
        {TOPICS.map((t) => <button key={t.topic} type="button" className={topic === t.topic ? 'on' : ''} onClick={() => go({ page: 'discover', topic: t.topic })}>{t.label}</button>)}
      </div>
      {q || topic ? <Results key={`${q}|${topic}`} q={q ?? ''} topic={topic ?? ''} /> : (
        <>
          <Featured />
          {account && <Mine />}
          <Shelf title="Made for Windows" q={query({ text: 'windows in:description stars:>3000 NOT activator', topic: 'windows' })} n={8} />
          <Shelf title="Updated this week" q={query({ text: `stars:>2000 pushed:>${since(7)}`, topic: 'desktop-app', sort: 'updated' })} n={4} />
        </>
      )}
    </div>
  )
}

function Featured() {
  const { data, error, retry } = useLoad('featured', () => api('gh:search', query({ text: `stars:>5000 pushed:>${since(30)}`, topic: 'windows' })))
  const [at, setAt] = useState(0)
  const items = data?.items.filter((r) => r.description).slice(0, 5) ?? []
  const r = items[at]
  if (error) return <Problem error={error} retry={retry} />
  return (
    <section className="featured">
      <button type="button" className="featured-main" disabled={!r} onClick={() => r && go({ page: 'repo', repo: r.fullName, summary: r })}>
        {r && <><Cover key={r.id} repo={r.fullName} avatar={r.avatarUrl} size="hero" />
          <span className="featured-text"><strong>{r.name}</strong><span>{r.description}</span>
            <span className="card-meta"><span><Star />{compact(r.stars)}</span>{r.language && <span>{r.language}</span>}<span>by {r.owner}</span></span></span></>}
      </button>
      <div className="featured-list">
        {items.map((x, i) => (
          <button key={x.id} type="button" className={i === at ? 'on' : ''} onMouseEnter={() => setAt(i)} onFocus={() => setAt(i)} onClick={() => go({ page: 'repo', repo: x.fullName, summary: x })}>
            <Cover repo={x.fullName} avatar={x.avatarUrl} size="tile" /><span><strong>{x.name}</strong><span>{x.owner}</span></span>
          </button>
        ))}
      </div>
    </section>
  )
}
function Mine() {
  const { data } = useLoad('starred', () => api('gh:mine', 'starred'))
  return data?.length ? <section><h2>Your stars</h2><div className="grid">{data.slice(0, 8).map((r) => <RepoCard key={r.id} r={r} />)}</div></section> : null
}
function Shelf({ title, q, n }: { title: string; q: SearchQuery; n: number }) {
  const { data, error, loading, retry } = useLoad(title, () => api('gh:search', q))
  return <section><h2>{title}</h2>{error ? <Problem error={error} retry={retry} /> : <div className="grid">{loading ? <CardSkeletons n={4} /> : data!.items.slice(0, n).map((r) => <RepoCard key={r.id} r={r} />)}</div>}</section>
}

function Results({ q, topic }: { q: string; topic: string }) {
  const account = useApp((a) => a.account)
  const [language, setLanguage] = useState('')
  const [sort, setSort] = useState<SearchQuery['sort']>(topic ? 'stars' : 'best')
  const [only, setOnly] = useState(false)
  const [items, setItems] = useState<RepoSummary[]>([])
  const [ready, setReady] = useState<Record<string, boolean>>({})
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<ApiError | null>(null)
  const [turn, setTurn] = useState(0)
  const key = `${language}|${sort}`
  useEffect(() => { setItems([]); setPage(1) }, [key])
  useEffect(() => {
    let live = true
    setBusy(true); setError(null)
    api('gh:search', { text: q, language, topic, sort, page }).then((r) => {
      if (!live) return
      setTotal(r.total)
      setItems((old) => (page === 1 ? r.items : [...old, ...r.items.filter((x) => !old.some((o) => o.id === x.id))]))
      if (account) api('gh:windowsReady', r.items.map((x) => x.fullName)).then((w) => live && setReady((o) => ({ ...o, ...w })), () => {})
    }, (e) => live && setError(e)).finally(() => live && setBusy(false))
    return () => { live = false }
  }, [q, topic, key, page, turn]) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => (only ? items.filter((r) => ready[r.fullName]) : items), [items, only, ready])
  const label = q ? `Results for “${q}”` : TOPICS.find((t) => t.topic === topic)?.label ?? topic
  return (
    <section>
      <div className="head"><div><h1>{label}</h1><p className="muted">{busy && !items.length ? 'Searching GitHub' : `${total.toLocaleString()} repositories`}</p></div>
        <div className="row">
          <label className="inline" title={account ? '' : 'Sign in with GitHub to use this filter'}>Has a Windows download
            <Toggle label="Only show repositories with a Windows download" on={only} onChange={(v) => (account ? setOnly(v) : go({ page: 'settings' }))} /></label>
          <Select label="Language" value={language} onChange={setLanguage} options={LANGUAGES.map((l) => ({ value: l, label: l || 'Any language' }))} />
          <Select label="Sort by" value={sort} onChange={setSort} options={[{ value: 'best', label: 'Best match' }, { value: 'stars', label: 'Most stars' }, { value: 'updated', label: 'Recently updated' }]} />
        </div>
      </div>
      {error ? <Problem error={error} retry={() => setTurn((t) => t + 1)} /> : (
        <>
          <div className="grid">{shown.map((r) => <RepoCard key={r.id} r={r} windows={ready[r.fullName]} />)}{busy && <CardSkeletons n={8} />}</div>
          {!busy && !shown.length && <div className="empty"><h3>{only && items.length ? 'None of these ship a Windows download' : 'Nothing matched'}</h3><p>{only && items.length ? 'Load more results, or turn the filter off.' : 'Try fewer words, another spelling or any language.'}</p></div>}
          {!busy && items.length > 0 && items.length < Math.min(total, 1000) && <div className="center"><Button onClick={() => setPage((p) => p + 1)}>Show more</Button></div>}
        </>
      )}
    </section>
  )
}
