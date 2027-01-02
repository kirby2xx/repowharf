import { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import type { ApprovalRequest, Events } from '../shared/types'

export function emit<K extends keyof Events>(name: K, payload: Events[K]): void {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('event', name, payload)
}

/** An error whose message is written for the person using the app. */
export class UserError extends Error {
  constructor(message: string, readonly code?: string) { super(message) }
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/* Every path that runs a downloaded program, an uninstaller or a build command waits on ask(). */
type Choice = 'yes' | 'alt' | 'no'
const waiting = new Map<string, { req: ApprovalRequest; done: (c: Choice) => void }>()
export const approvals = () => [...waiting.values()].map((w) => w.req)
const push = () => emit('state', { approvals: approvals() })

export function askChoice(req: Omit<ApprovalRequest, 'id'>): Promise<Choice> {
  const id = randomUUID()
  return new Promise((done) => {
    waiting.set(id, { req: { ...req, id }, done })
    push()
    const w = BrowserWindow.getAllWindows()[0]
    if (w && !w.isFocused()) w.flashFrame(true)
  })
}
export const ask = async (req: Omit<ApprovalRequest, 'id' | 'alt'>) => (await askChoice(req)) === 'yes'
export function answer(id: string, ok: boolean, alt?: boolean): void {
  const w = waiting.get(id)
  if (!w) return
  waiting.delete(id)
  push()
  w.done(ok !== true ? 'no' : alt === true && w.req.alt ? 'alt' : 'yes')
}
