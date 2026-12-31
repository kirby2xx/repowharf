import { app, type BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { db, getSecret, setSecret } from './db'
import { isWindows, runInstaller, signature, sys } from './proc'
import { releases } from './github'
import { developerApps } from './developer'

/** Started with --self-test by the GitHub build. Checks the packaged app on a real PC and exits with 0 or 1. */
export async function selfTest(w: BrowserWindow): Promise<void> {
  const out: string[] = []
  let bad = 0
  const check = async (name: string, f: () => Promise<unknown> | unknown, must = true) => {
    try { out.push(`ok    ${name}: ${String(await f())}`) } catch (e) { if (must) bad++; out.push(`${must ? 'FAIL ' : 'skip '} ${name}: ${(e as Error).message}`) }
  }
  const need = (v: unknown, m: string) => { if (!v) throw new Error(m); return v }
  await check('window draws', async () => {
    for (let i = 0; i < 40; i++) { if (await w.webContents.executeJavaScript("!!document.querySelector('.titlebar') && !!document.querySelector('.sidebar')")) return 'yes'; await new Promise((r) => setTimeout(r, 500)) }
    throw new Error('the interface never appeared')
  })
  await check('database', () => (db.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v)
  await check('encrypted secrets', () => { need(setSecret('selftest', 'hello'), 'encryption is unavailable'); need(getSecret('selftest') === 'hello', 'wrong value'); setSecret('selftest', null); return 'yes' })
  if (isWindows) {
    await check('signature reader', async () => (need(await signature(sys.powershell), 'no answer') as { text: string; ok: boolean }).text)
    await check('installer runner waits and returns the exit code', async () => { const c = await runInstaller(join(sys.reg, '..', 'cmd.exe'), '/c exit 7'); need(c === 7, `got ${c}`); return c })
  }
  await check('live GitHub API', async () => { const r = await releases('ShareX/ShareX'); const x = r.find((y) => y.recommendedId); return `${r.length} releases, would install ${x?.assets.find((a) => a.id === x.recommendedId)?.name}` }, false)
  await check('developer tab', async () => { const a = await developerApps(); need(a.length, 'no projects'); return a.map((x) => x.name).join(', ') }, false)
  await w.webContents.executeJavaScript("document.querySelectorAll('.nav button')[2].click()")
  await new Promise((r) => setTimeout(r, 6000))
  const to = process.env.HUB_SELF_TEST_OUT ?? app.getPath('temp')
  await check('picture', async () => { writeFileSync(join(to, 'self-test.png'), (await w.webContents.capturePage()).toPNG()); return 'saved' }, false)
  writeFileSync(join(to, 'self-test.txt'), out.join('\n') + '\n')
  app.exit(bad ? 1 : 0)
}
