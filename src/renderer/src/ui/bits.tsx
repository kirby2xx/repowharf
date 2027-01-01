import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronDown, LoaderCircle, Star, X } from 'lucide-react'
import type { RepoSummary } from '../../../shared/types'
import { ago, compact, go, useApp, useInstalled, type ApiError } from '../store'

export function Button({ kind = 'plain', size, icon, children, busy, className = '', ...p }:
  ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'plain' | 'quiet' | 'danger'; size?: 'big' | 'small'; icon?: ReactNode; busy?: boolean }) {
  return (
    <button type="button" className={`btn ${kind} ${size ?? ''} ${children ? '' : 'square'} ${className}`} {...p} disabled={p.disabled || busy}>
      {busy ? <LoaderCircle className="spin" /> : icon}{children}
    </button>
  )
}

/** Artwork for a repository: a contribution-style grid that is the same every time for the same name. */
export function Cover({ repo, avatar, size = 'card' }: { repo: string; avatar?: string; size?: 'card' | 'hero' | 'tile' }) {
  let h = 2166136261
  for (const c of repo.toLowerCase()) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  const rand = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return (h >>> 0) / 4294967296 }
  const hue = 238 + Math.floor(rand() * 78)
  const cols = size === 'hero' ? 46 : 20, rows = size === 'hero' ? 11 : 9
  const cells: ReactNode[] = []
  const phase = rand() * 6, wave = 0.25 + rand() * 0.45
  for (let x = 0; x < cols; x++) for (let y = 0; y < rows; y++) {
    const v = (Math.sin(x * wave + phase + y * 0.5) + 1) / 2 * 0.75 + rand() * 0.45 - 0.35
    if (v > 0.08) cells.push(<rect key={`${x}-${y}`} x={x * 12 + 1} y={y * 12 + 1} width="10" height="10" rx="2.5" fill={`hsl(${hue} 72% ${38 + v * 34}%)`} opacity={Math.min(0.85, v)} />)
  }
  return (
    <div className={`cover cover-${size}`} style={{ background: `linear-gradient(150deg, hsl(${hue} 46% 24%), hsl(${hue + 18} 42% 13%))` }} aria-hidden>
      <svg viewBox={`0 0 ${cols * 12} ${rows * 12}`} preserveAspectRatio="xMidYMid slice">{cells}</svg>
      {avatar !== undefined && <Avatar src={avatar} name={repo} />}
    </div>
  )
}
export function Avatar({ src, name }: { src: string; name: string }) {
  const [bad, setBad] = useState(false)
  useEffect(() => setBad(false), [src])
  return bad || !src ? <span className="avatar letter">{(name.split('/').pop() ?? name)[0]?.toUpperCase()}</span>
    : <img className="avatar" src={src} alt="" loading="lazy" onError={() => setBad(true)} />
}

/** Repository cards that also show which of them are already on this PC. */
export function Cards({ items, ready, children }: { items: RepoSummary[]; ready?: Record<string, boolean>; children?: ReactNode }) {
  const library = useApp((a) => a.library), here = useInstalled(items)
  return <>{items.map((r) => <RepoCard key={r.id} r={r} windows={ready?.[r.fullName]}
    installed={!!here[r.fullName]?.sure || library.some((a) => !a.missing && a.repo.toLowerCase() === r.fullName.toLowerCase())} />)}{children}</>
}
function RepoCard({ r, windows, installed }: { r: RepoSummary; windows?: boolean; installed: boolean }) {
  return (
    <button type="button" className="card" onClick={() => go({ page: 'repo', repo: r.fullName, summary: r })}>
      <Cover repo={r.fullName} avatar={r.avatarUrl} />
      <span className="card-text">
        <span className="card-name">{r.name}</span>
        <span className="card-owner">{r.owner}</span>
        <span className="card-desc">{r.description || 'No description.'}</span>
        <span className="card-meta">
          <span><Star />{compact(r.stars)}</span>
          {r.language && <span>{r.language}</span>}
          {installed ? <span className="good">Installed</span> : windows ? <span className="good">Windows download</span> : <span title="Last change">{ago(r.pushedAt)}</span>}
        </span>
      </span>
    </button>
  )
}
export const CardSkeletons = ({ n }: { n: number }) => <>{Array.from({ length: n }, (_, i) => <div key={i} className="card skeleton" />)}</>

export function Problem({ error, retry }: { error: ApiError; retry?: () => void }) {
  return (
    <div className="empty">
      <h3>{error.message}</h3>
      <div className="row">
        {retry && <Button onClick={retry}>Try again</Button>}
        {(error.code === 'rate' || error.code === 'auth') && <Button kind="primary" onClick={() => go({ page: 'settings' })}>Open sign-in</Button>}
      </div>
    </div>
  )
}

export function Modal({ open, onClose, children, label, wide }: { open: boolean; onClose: () => void; children: ReactNode; label: string; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement | null
    ref.current?.querySelector<HTMLElement>('[data-autofocus], button, input')?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
      if (e.key !== 'Tab' || !ref.current) return
      const f = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, textarea, a[href]')]
      if (!f.length) return
      const i = f.indexOf(document.activeElement as HTMLElement)
      if (e.shiftKey ? i <= 0 : i === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus() }
    }
    addEventListener('keydown', key, true)
    return () => { removeEventListener('keydown', key, true); before?.focus() }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}
          onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
          <motion.div ref={ref} role="dialog" aria-modal aria-label={label} className={`modal ${wide ? 'wide' : ''}`}
            initial={{ scale: 0.96, y: 10 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.98, opacity: 0 }} transition={{ type: 'spring', stiffness: 460, damping: 34 }}>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
export const ModalHead = ({ title, onClose }: { title: string; onClose: () => void }) =>
  <div className="modal-head"><h2>{title}</h2><Button kind="quiet" icon={<X />} aria-label="Close" onClick={onClose} /></div>

export function Select<T extends string | number>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <span className="select">
      <select aria-label={label} value={value} onChange={(e) => onChange(options[e.target.selectedIndex].value)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select><ChevronDown />
    </span>
  )
}
export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)}><motion.span layout transition={{ type: 'spring', stiffness: 600, damping: 36 }} /></button>
}
export function Tabs<T extends string>({ value, onChange, tabs, id }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: string }[]; id: string }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} type="button" role="tab" aria-selected={t.value === value} onClick={() => onChange(t.value)}>
          {t.label}{t.value === value && <motion.span className="tab-line" layoutId={`tab-${id}`} transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
        </button>
      ))}
    </div>
  )
}
export const Bar = ({ v, busy }: { v: number; busy?: boolean }) =>
  <div className={`bar ${busy ? 'busy' : ''}`} role="progressbar" aria-valuenow={Math.round(v * 100)}><span style={{ transform: `scaleX(${busy ? 1 : v})` }} /></div>
