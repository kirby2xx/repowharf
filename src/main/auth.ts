import { net } from 'electron'
import { db, getSecret, getSettings, setSecret } from './db'
import { clearCache, whoAmI } from './github'
import { emit, message, UserError } from './bus'
import { capture } from './proc'
import type { Account, DeviceCode } from '../shared/types'

/** Put the client ID of your own GitHub OAuth app here to ship "Sign in with a code" ready to use. */
export const BUILT_IN_CLIENT_ID = ''

let account: Account | null = null
export const getAccount = () => account

function save(a: Account | null): void {
  account = a
  db.prepare("DELETE FROM settings WHERE key = 'account'").run()
  if (a?.persisted) db.prepare("INSERT INTO settings VALUES ('account', ?)").run(JSON.stringify(a))
  clearCache()
  emit('state', { account })
}

export function restore(): void {
  const r = db.prepare("SELECT value FROM settings WHERE key = 'account'").get() as { value: string } | undefined
  if (r && getSecret('github')) account = JSON.parse(r.value)
}

export async function signInWithToken(raw: string): Promise<Account> {
  const token = String(raw).trim()
  if (!/^[\x21-\x7e]{20,400}$/.test(token)) throw new UserError('That does not look like a GitHub token.')
  const who = await whoAmI(token)
  const a: Account = { ...who, persisted: setSecret('github', token) }
  save(a)
  return a
}

export async function signInWithCli(): Promise<Account> {
  const token = await capture('gh', ['auth', 'token', '--hostname', 'github.com'])
  if (!token) throw new UserError('GitHub CLI is not installed, or it is not signed in. Run "gh auth login" first.')
  return signInWithToken(token)
}

export function signOut(): void { cancelDevice(); setSecret('github', null); save(null) }

/* OAuth device flow: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow */
let flow: { cancelled: boolean } | null = null
export function cancelDevice(): void { if (flow) flow.cancelled = true; flow = null }

async function post(url: string, body: Record<string, string>) {
  const r = await net.fetch(url, {
    method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  if (!r.ok) throw new UserError(r.status === 404 ? 'GitHub does not recognise that client ID.' : `GitHub answered ${r.status}.`)
  return (await r.json()) as Record<string, string>
}

export async function startDevice(): Promise<DeviceCode> {
  cancelDevice()
  const client_id = getSettings().githubClientId.trim() || BUILT_IN_CLIENT_ID
  if (!client_id) throw new UserError('Add the client ID of a GitHub OAuth app first.')
  const d = await post('https://github.com/login/device/code', { client_id, scope: 'public_repo' })
  if (d.error) throw new UserError(d.error_description ?? d.error)
  const mine = (flow = { cancelled: false })
  void (async () => {
    let wait = Number(d.interval) || 5
    const until = Date.now() + Number(d.expires_in) * 1000
    try {
      while (!mine.cancelled && Date.now() < until) {
        await new Promise((r) => setTimeout(r, wait * 1000))
        if (mine.cancelled) return
        const t = await post('https://github.com/login/oauth/access_token', {
          client_id, device_code: d.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
        })
        if (t.access_token) {
          if (mine.cancelled) return
          await signInWithToken(t.access_token)
          return emit('device', { ok: true })
        }
        if (t.error === 'slow_down') wait = Number(t.interval) || wait + 5
        else if (t.error !== 'authorization_pending') throw new UserError(t.error === 'access_denied' ? 'The sign-in was declined on GitHub.' : t.error_description ?? t.error)
      }
      if (!mine.cancelled) throw new UserError('The code expired. Start again to get a new one.')
    } catch (e) { emit('device', { ok: false, error: message(e) }) }
  })()
  return { userCode: d.user_code, verificationUri: 'https://github.com/login/device', expiresIn: Number(d.expires_in) }
}
