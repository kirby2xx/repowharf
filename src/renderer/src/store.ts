import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Wanted } from '../../shared/installed'
import type { Api, AppState, Events, InstalledCopy, RepoSummary, Result } from '../../shared/types'

declare global {
  interface Window { hub: { invoke(c: string, ...a: unknown[]): Promise<Result<unknown>>; on(f: (n: string, p: never) => void): () => void } }
}
export class ApiError extends Error { constructor(m: string, readonly code?: string) { super(m) } }
export async function api<K extends keyof Api>(channel: K, ...args: Parameters<Api[K]>): Promise<ReturnType<Api[K]>> {
  const r = await window.hub.invoke(channel, ...args)
  if (!r.ok) throw new ApiError(r.error, r.code)
  return r.data as ReturnType<Api[K]>
}
/** Fire an action from a button. Failures become a message on screen. */
export function act<K extends keyof Api>(channel: K, ...args: Parameters<Api[K]>): Promise<ReturnType<Api[K]> | undefined> {
  return api(channel, ...args).catch((e) => { toast('bad', e.message); return undefined })
}

export type Route =
  | { page: 'discover'; q?: string; topic?: string } | { page: 'repo'; repo: string; summary?: RepoSummary; tab?: string }
  | { page: 'library'; app?: number } | { page: 'developer' } | { page: 'downloads' } | { page: 'build'; id?: string } | { page: 'settings' }
export interface Toast { id: number; tone: 'info' | 'good' | 'bad'; text: string; appId?: number }
interface Ui { app: AppState | null; history: Route[]; at: number; toasts: Toast[]; speeds: number[] }

let ui: Ui = { app: null, history: [{ page: 'discover' }], at: 0, toasts: [], speeds: [] }
const subs = new Set<() => void>()
const put = (p: Partial<Ui>) => { ui = { ...ui, ...p }; subs.forEach((f) => f()) }
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }
export const useUi = <T,>(pick: (u: Ui) => T): T => useSyncExternalStore(subscribe, () => pick(ui))
export const useApp = <T,>(pick: (a: AppState) => T): T => useUi((u) => pick(u.app!))
export const useRoute = () => useUi((u) => u.history[u.at])

const same = (a: Route, b: Route) => JSON.stringify({ ...a, summary: 0 }) === JSON.stringify({ ...b, summary: 0 })
export function go(r: Route): void {
  if (same(r, ui.history[ui.at])) return
  const h = [...ui.history.slice(0, ui.at + 1), r].slice(-60)
  put({ history: h, at: h.length - 1 })
}
export const back = () => ui.at > 0 && put({ at: ui.at - 1 })
export const forward = () => ui.at < ui.history.length - 1 && put({ at: ui.at + 1 })

let n = 0
export function toast(tone: Toast['tone'], text: string, appId?: number): void {
  const t = { id: ++n, tone, text, appId }
  put({ toasts: [...ui.toasts.filter((x) => x.text !== text), t].slice(-3) })
  setTimeout(() => dismiss(t.id), tone === 'bad' ? 9000 : 5500)
}
export const dismiss = (id: number) => put({ toasts: ui.toasts.filter((t) => t.id !== id) })

const listeners: { [K in keyof Events]?: Set<(p: Events[K]) => void> } = {}
export function useEvent<K extends keyof Events>(name: K, fn: (p: Events[K]) => void): void {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    const f = (p: Events[K]) => ref.current(p)
    const set = ((listeners[name] as Set<(p: Events[K]) => void> | undefined) ??= new Set() as never) as Set<(p: Events[K]) => void>
    set.add(f)
    return () => { set.delete(f) }
  }, [name])
}
export async function boot(): Promise<void> {
  window.hub.on((name, payload) => {
    if (name === 'state' && ui.app) put({ app: { ...ui.app, ...(payload as Partial<AppState>) } })
    if (name === 'toast') { const t = payload as Events['toast']; toast(t.tone, t.text, t.appId) }
    listeners[name as keyof Events]?.forEach((f) => f(payload as never))
  })
  put({ app: await api('app:state') })
  setInterval(() => {
    const s = ui.app!.downloads.reduce((a, d) => a + (d.status === 'downloading' ? d.speed : 0), 0)
    if (s || ui.speeds.some(Boolean)) put({ speeds: [...ui.speeds, s].slice(-90) })
  }, 1000)
}

/** Load something from the API whenever `key` changes. */
export function useLoad<T>(key: string | null, load: () => Promise<T>): { data: T | null; error: ApiError | null; loading: boolean; retry: () => void } {
  const [s, setS] = useState<{ key: string | null; data: T | null; error: ApiError | null }>({ key: null, data: null, error: null })
  const [turn, setTurn] = useState(0)
  const ref = useRef(load)
  ref.current = load
  useEffect(() => {
    if (key === null) return
    let live = true
    setS({ key, data: null, error: null })
    ref.current().then((data) => live && setS({ key, data, error: null }), (error) => live && setS({ key, data: null, error }))
    return () => { live = false }
  }, [key, turn])
  const current = s.key === key
  return { data: current ? s.data : null, error: current ? s.error : null, loading: key !== null && (!current || (!s.data && !s.error)), retry: useCallback(() => setTurn((x) => x + 1), []) }
}

/** Which of these projects are already on this PC. Looks again after installs and whenever the window comes back into focus. */
export function useInstalled(repos: Wanted[]): Record<string, InstalledCopy> {
  const [found, setFound] = useState<Record<string, InstalledCopy>>({})
  const [turn, setTurn] = useState(0)
  const changes = useApp((a) => a.library.map((x) => `${x.id}.${x.activeVersion}.${x.missing}`).join() + a.downloads.filter((d) => d.status === 'done').length)
  const names = repos.map((r) => r.fullName).join()
  useEffect(() => { const f = () => setTurn((t) => t + 1); addEventListener('focus', f); return () => removeEventListener('focus', f) }, [])
  useEffect(() => {
    if (!repos.length) return
    let live = true
    api('pc:installed', repos.map((r) => ({ fullName: r.fullName, homepage: r.homepage }))).then((x) => live && setFound(x), () => {})
    return () => { live = false }
  }, [names, changes, turn]) // eslint-disable-line react-hooks/exhaustive-deps
  return found
}
/** True when version text `a` is higher than `b`. */
export function newer(a: string, b: string): boolean {
  const n = (s: string) => (/\d+(\.\d+)*/.exec(s)?.[0] ?? '').split('.').map(Number), x = n(a), y = n(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

export const compact = (v: number) => Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v)
export function bytes(v: number): string {
  if (v < 1000) return `${Math.round(v)} B`
  const u = ['KB', 'MB', 'GB', 'TB']
  let i = -1
  do { v /= 1000; i++ } while (v >= 999.5 && i < 3)
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${u[i]}`
}
export function left(s: number | null): string {
  if (s === null) return ''
  if (s < 60) return `${Math.max(1, Math.round(s))} s left`
  if (s < 3600) return `${Math.round(s / 60)} min left`
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min left`
}
export function ago(iso: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000
  const f = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (s < 60) return 'just now'
  if (s < 3600) return f.format(-Math.floor(s / 60), 'minute')
  if (s < 86400) return f.format(-Math.floor(s / 3600), 'hour')
  if (s < 86400 * 30) return f.format(-Math.floor(s / 86400), 'day')
  if (s < 86400 * 365) return f.format(-Math.floor(s / 86400 / 30.4), 'month')
  return f.format(-Math.floor(s / 86400 / 365), 'year')
}
export const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
export const played = (s: number) => (s < 60 ? 'Under a minute' : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} hours`)
