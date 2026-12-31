import { useMemo, type MouseEvent } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { act, go } from '../store'

const BADGE = /(shields\.io|badge|\/workflows\/|codecov|opencollective|contrib\.rocks|star-history|ko-fi|buymeacoffee|discord(app)?\.com\/api|weblate|crowdin|travis|appveyor|sonarcloud|vercel\.svg|producthunt|trendshift|paypal|patreon|flagcdn|sponsors?\b)/i

export interface Rendered { html: string; images: string[] }

/** Turn repository Markdown into safe HTML with working image addresses, and list the pictures worth showing as screenshots. */
export function render(text: string, repo: string, ref: string, path = 'README.md'): Rendered {
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''
  const raw = `https://raw.githubusercontent.com/${repo}/${ref}/`, web = `https://github.com/${repo}/blob/${ref}/`
  const resolve = (u: string, base: string) => {
    if (/^(https?:)?\/\//i.test(u)) return u.replace(/^http:/i, 'https:').replace(/^\/\//, 'https://')
    try { return new URL(u.startsWith('/') ? u.slice(1) : dir + u, base).href } catch { return '' }
  }
  const html = /\.(md|markdown|mdx|mkd)$/i.test(path) || !path.includes('.') ? (marked.parse(text, { gfm: true, async: false }) as string)
    : `<pre>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`
  const box = DOMPurify.sanitize(html, {
    RETURN_DOM: true, FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'video', 'audio', 'iframe', 'link', 'source'], FORBID_ATTR: ['style', 'class', 'srcset', 'background'], ADD_ATTR: ['align']
  }) as HTMLElement
  for (const p of box.querySelectorAll('picture')) { const i = p.querySelector('img'); if (i) p.replaceWith(i) }
  for (const e of box.querySelectorAll('[id],[name]')) { const id = e.id || e.getAttribute('name'); e.removeAttribute('name'); e.id = `md-${id}` }
  const seen = new Map<string, number>()
  for (const h of box.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    const s = (h.textContent ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')
    const n = seen.get(s) ?? 0
    seen.set(s, n + 1)
    if (!h.id) h.id = `md-${s}${n ? `-${n}` : ''}`
  }
  const images: string[] = []
  for (const i of box.querySelectorAll('img')) {
    let u = resolve(i.getAttribute('src') ?? '', raw)
    const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:blob|raw)\/(.+?)(\?.*)?$/.exec(u)
    if (m) u = `https://raw.githubusercontent.com/${m[1]}/${m[2]}`
    if (!u.startsWith('https:') && !u.startsWith('data:image/')) { i.remove(); continue }
    i.src = u; i.loading = 'lazy'
    const w = Number(i.getAttribute('width')) || 999
    if (w >= 240 && !BADGE.test(u) && !/\.svg(\?|$)/i.test(u) && !/(logo|icon)[^/]*$/i.test(u) && !images.includes(u)) images.push(u)
  }
  for (const a of box.querySelectorAll('a')) {
    const h = a.getAttribute('href') ?? ''
    if (h.startsWith('#') || /^mailto:/i.test(h)) continue
    a.setAttribute('href', h ? resolve(h, web) : '')
  }
  for (const q of box.querySelectorAll('blockquote')) {
    const p = q.querySelector('p'), m = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/.exec(p?.textContent ?? '')
    if (!p || !m) continue
    p.innerHTML = p.innerHTML.replace(/^\s*\[!\w+\]\s*(<br>)?/, '')
    q.dataset.tone = m[1].toLowerCase()
  }
  return { html: box.innerHTML, images: images.slice(0, 14) }
}

export function Html({ html, className = '' }: { html: string; className?: string }) {
  const click = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    e.preventDefault()
    const h = a.getAttribute('href') ?? ''
    if (h.startsWith('#')) return document.getElementById(`md-${decodeURIComponent(h.slice(1)).toLowerCase()}`)?.scrollIntoView({ behavior: 'smooth' })
    const m = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/?$/.exec(h)
    if (m && !/^(sponsors|topics|orgs|features|apps|settings)\//.test(m[1])) return go({ page: 'repo', repo: m[1] })
    if (h) void act('app:openExternal', h)
  }
  const inner = useMemo(() => ({ __html: html }), [html])
  return <div className={`md ${className}`} onClick={click} dangerouslySetInnerHTML={inner} />
}
export function Markdown({ text, repo, refName, className }: { text: string; repo: string; refName: string; className?: string }) {
  const html = useMemo(() => render(text, repo, refName).html, [text, repo, refName])
  return <Html html={html} className={className} />
}
