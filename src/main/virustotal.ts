import { openAsBlob } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { net } from 'electron'
import { getSecret } from './db'
import { message, UserError } from './bus'
import type { VtReport } from '../shared/types'

const BASE = 'https://www.virustotal.com/api/v3'
const link = (sha: string) => `https://www.virustotal.com/gui/file/${sha}`
const key = () => {
  const k = getSecret('virustotal')
  if (!k) throw new UserError('Add a VirusTotal API key in Settings first.')
  return { 'x-apikey': k, Accept: 'application/json' }
}
const blank = (sha: string, status: VtReport['status'], msg?: string): VtReport =>
  ({ status, malicious: 0, suspicious: 0, engines: 0, link: link(sha), message: msg })

async function check(r: Response): Promise<void> {
  if (r.ok) return
  if (r.status === 401) throw new UserError('VirusTotal rejected the API key.')
  if (r.status === 429) throw new UserError('VirusTotal request limit reached. Free keys allow 4 a minute.')
  throw new UserError(`VirusTotal answered ${r.status}.`)
}

function fromStats(sha: string, s: Record<string, number>): VtReport {
  const malicious = s.malicious ?? 0, suspicious = s.suspicious ?? 0
  return {
    status: malicious + suspicious > 0 ? 'flagged' : 'clean', malicious, suspicious,
    engines: malicious + suspicious + (s.harmless ?? 0) + (s.undetected ?? 0), link: link(sha)
  }
}

/** Look a file up by its fingerprint. Only the SHA-256 is sent. */
export async function lookup(sha: string): Promise<VtReport> {
  try {
    const r = await net.fetch(`${BASE}/files/${sha}`, { headers: key() })
    if (r.status === 404) return blank(sha, 'unknown', 'VirusTotal has never seen this file.')
    await check(r)
    const report = fromStats(sha, ((await r.json()) as any).data.attributes.last_analysis_stats)
    return report.engines ? report : blank(sha, 'pending', 'VirusTotal is still scanning this file.')
  } catch (e) { return blank(sha, 'error', message(e)) }
}

/** Upload a file for scanning. Uploads are shared with VirusTotal's partners, so this only runs when the person asks. */
export async function upload(file: string, sha: string): Promise<VtReport> {
  const { size } = await stat(file)
  if (size > 650e6) throw new UserError('VirusTotal accepts files up to 650 MB.')
  let url = `${BASE}/files`
  if (size > 32e6) {
    const r = await net.fetch(`${BASE}/files/upload_url`, { headers: key() })
    await check(r)
    url = ((await r.json()) as any).data
    if (!/^https:\/\/([a-z0-9-]+\.)*virustotal\.com\//.test(url)) throw new UserError('VirusTotal returned an unexpected upload address.')
  }
  const form = new FormData()
  form.append('file', await openAsBlob(file), basename(file))
  const r = await fetch(url, { method: 'POST', headers: key(), body: form })
  await check(r)
  const id = ((await r.json()) as any).data.id as string
  for (let i = 0; i < 30; i++) {
    await new Promise((d) => setTimeout(d, 20_000))
    const a = await net.fetch(`${BASE}/analyses/${encodeURIComponent(id)}`, { headers: key() })
    if (a.status === 429) continue
    await check(a)
    const at = ((await a.json()) as any).data.attributes
    if (at.status === 'completed') return fromStats(sha, at.stats)
  }
  return blank(sha, 'pending', 'Still scanning. Open the VirusTotal page for the result.')
}
