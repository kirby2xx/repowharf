import { _electron } from 'playwright-core'
import { mkdtempSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { server, state, log } from './server.mjs'

const shots = process.env.SHOTS; if (shots) mkdirSync(shots, { recursive: true })
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const data = mkdtempSync(join(tmpdir(), 'hub-')), home = join(data, 'home'); mkdirSync(home)
const env = { ...process.env, HUB_TEST_API: `http://127.0.0.1:${server.address().port}`, HUB_TEST_DATA: join(data, 'profile'), LOCALAPPDATA: join(data, 'local') }
delete env.ELECTRON_RUN_AS_NODE
const open = () => _electron.launch({ args: ['--no-sandbox', ...(process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY}`, '--proxy-bypass-list=127.0.0.1'] : []), '.'], env, cwd: join(import.meta.dirname, '..') })
let app = await open(), w = await app.firstWindow()
const errors = []
const watch = () => { w.on('pageerror', (e) => errors.push(String(e))); w.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) errors.push(m.text()) }) }
watch(); app.process().stderr.on('data', (d) => { if (process.env.VERBOSE) process.stderr.write(d) })
const size = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 880))
await size()
let n = 0
const shot = async (name) => { if (!shots) return; await w.waitForTimeout(500); await w.screenshot({ path: join(shots, `${String(++n).padStart(2, '0')}-${name}.png`) }) }
const step = async (name, f) => { const t = Date.now(); try { await f(); console.log('ok  ', name, `${Date.now() - t}ms`) } catch (e) { console.log('FAIL', name, '\n', e.message.slice(0, 1500)); if (shots) await w.screenshot({ path: join(shots, `FAIL-${name.replace(/\W+/g, '-')}.png`) }); process.exitCode = 1 } }
const invoke = (c, ...a) => w.evaluate(([c, a]) => window.hub.invoke(c, ...a), [c, a])
const nav = (l) => w.locator('.nav').first().getByRole('button', { name: l }).click()
const st = async () => (await invoke('app:state')).data
const until = async (f, ms = 90000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out: ' + JSON.stringify((await st()).downloads.map((d) => [d.assetName, d.status, d.error, d.received]))); await w.waitForTimeout(150) } }

await step('discover shows live GitHub results', async () => { await w.locator('.featured-list button').nth(4).waitFor({ timeout: 30000 }); await w.locator('.grid .card-name').nth(6).waitFor(); await shot('discover') })
await step('search', async () => { const s = w.getByRole('searchbox'); await s.fill('ps3 emulator'); await s.press('Enter'); await w.locator('.card-name').first().waitFor(); assert.match(await w.locator('.card-name').allInnerTexts().then((x) => x.join()), /rpcs3/i); await shot('search') })
await step('language filter and load more', async () => { await w.getByLabel('Language').selectOption('C++'); await w.waitForTimeout(2500); assert.equal(await w.locator('.card').count() > 3, true) })
await step('repo page: readme, screenshots, recommended installer', async () => {
  await w.getByRole('searchbox').fill('https://github.com/ShareX/ShareX'); await w.keyboard.press('Enter')
  await w.locator('.md').waitFor(); await w.locator('.box .btn.primary').first().waitFor()
  assert.match(await w.locator('.box').innerText(), /ShareX-16\.1\.0-setup\.exe/); await w.waitForTimeout(2500); if (process.env.FIXTURE_IMAGE) assert.equal(await w.locator('.shots img').count(), 1); await shot('repo') })
await step('source browser', async () => { await w.getByRole('tab', { name: 'Source code' }).click(); await w.locator('.tree').getByRole('button', { name: /^ShareX$/ }).click(); await w.locator('.tree').getByRole('button', { name: 'Program.cs' }).click(); await w.locator('.source .hljs-keyword').first().waitFor(); await shot('code'); await w.getByLabel('Find a file').fill('.png'); await w.locator('.tree button').first().click(); await w.locator('.code-view img').waitFor() })
await step('releases tab and install options', async () => { await w.getByRole('tab', { name: 'Releases' }).click(); await w.locator('.assets').waitFor(); assert.equal(await w.locator('.assets .kind.win').count(), 2); await shot('releases'); await w.getByRole('button', { name: 'Install options' }).last().click(); await w.locator('.choice').nth(1).click(); await shot('options') })
await step('download: progress, pause, resume, verify, unpack', async () => {
  await app.evaluate(({ protocol, net }) => protocol.handle('https', async (r) => {
    const x = await net.fetch(r, { bypassCustomProtocolHandlers: true })
    if (!r.url.includes('/releases/download/')) return x
    return new Response(x.body.pipeThrough(new TransformStream({ async transform(c, t) { await new Promise((d) => setTimeout(d, c.length / 9000)); t.enqueue(c) } })), { status: x.status, headers: x.headers }) }))
  await w.locator('.modal').getByRole('button', { name: 'Install', exact: true }).click()
  await until(async () => (await st()).downloads[0]?.received > 18e6 || (await st()).downloads[0]?.status === 'done')
  const d = (await st()).downloads[0]; await shot('downloading')
  await invoke('dl:pause', d.id); await w.waitForTimeout(500); const p = (await st()).downloads[0]; console.log('       paused at', p.received, 'of', p.total, 'speed was', Math.round(d.speed / 1e5) / 10, 'MB/s, eta', d.eta && Math.round(d.eta)); assert.equal(p.status, 'paused', p.status); const got = p.received; assert.ok(got > 0 && got < p.total)
  await app.close(); app = await open(); w = await app.firstWindow(); watch(); await w.locator('.titlebar').waitFor(); await size()
  assert.equal((await st()).downloads[0].status, 'paused'); await invoke('dl:resume', d.id)
  await until(async () => { const x = (await st()).downloads[0]; if (x.status === 'failed') throw new Error(x.error); return x.status === 'done' }, 180000)
  const a = (await st()).library[0]; assert.match(a.versions[0].exe, /ShareX\.exe$/); assert.ok(existsSync(a.versions[0].exe)); assert.equal(a.versions[0].trusted, false) })
await step('nothing opens without approval', async () => { await nav('Library'); await shot('library'); await w.getByRole('button', { name: 'Open' }).first().click(); await w.locator('.ask').waitFor(); await shot('approval'); await w.locator('.modal').getByRole('button', { name: 'Cancel' }).click(); const a = (await st()).library[0]; assert.equal(a.lastLaunched, null); assert.equal(a.versions[0].trusted, false) })
await step('installer waits for approval', async () => {
  const r = (await invoke('gh:releases', 'ShareX/ShareX')).data[0], repo = (await invoke('gh:repo', 'ShareX/ShareX')).data
  await invoke('dl:start', { repo, tag: r.tag, publishedAt: r.publishedAt, asset: r.assets.find((a) => a.kind === 'exe'), action: 'install', exeMode: 'auto' })
  await w.locator('.ask').waitFor({ timeout: 120000 }); await shot('installer-approval'); assert.match(await w.locator('.modal').innerText(), /Run the ShareX installer/); await w.locator('.modal').getByRole('button', { name: 'Cancel' }).click()
  await until(async () => /not been run/.test((await st()).downloads.find((d) => /setup/.test(d.assetName)).note ?? '')) })
await step('update found, same kind of file chosen, both versions kept', async () => {
  state.latest = '17.0.0'; const id = (await st()).library[0].id
  assert.equal((await invoke('lib:checkUpdates')).data, 1); await w.locator('.apps .nav-label').first().click(); await w.locator('.btn.update').waitFor(); await shot('app-update')
  await w.locator('.btn.update').click(); await w.waitForTimeout(1500); await shot('dock')
  await until(async () => (await st()).library[0].versions.length === 2, 180000)
  const a = (await st()).library[0]; assert.equal(a.updateAvailable, false); assert.equal(a.versions.find((v) => v.id === a.activeVersion).assetName, 'ShareX-17.0.0-portable.zip')
  await shot('versions'); const old = a.versions.find((v) => v.tag === 'v16.1.0'); assert.equal((await invoke('lib:useVersion', id, old.id)).ok, true)
  const b = (await st()).library[0]; assert.equal(b.activeVersion, old.id); assert.equal(b.updateAvailable, false) })
await step('wrong fingerprint is refused and deleted', async () => {
  state.badHash = true; const r0 = (await invoke('gh:releases', 'ShareX/ShareX')).data; assert.ok(r0)
  const a = r0[0].assets.find((x) => x.kind === 'zip'); const repo = (await invoke('gh:repo', 'ShareX/ShareX')).data
  await invoke('dl:start', { repo, tag: 'v-bad', publishedAt: r0[0].publishedAt, asset: { ...a, sha256: '0'.repeat(64) }, action: 'save', exeMode: 'auto' })
  const d = await until(async () => { const x = (await st()).downloads.find((y) => y.tag === 'v-bad'); return x.status === 'failed' && x }, 180000); assert.match(d.error, /fingerprint/); assert.equal(d.file, null) })
await step('build assistant: detect, approve, run, add, open, close', async () => {
  await nav('Build'); await shot('build-home'); await w.getByLabel('Repository', { exact: true }).fill('test-owner/hello-build'); await w.getByRole('button', { name: 'Get source' }).click()
  await w.locator('.steps input').first().waitFor({ timeout: 30000 }); await shot('build-plan'); await w.getByRole('button', { name: 'Review and build' }).click(); await w.locator('.commands').waitFor(); assert.match(await w.locator('.commands').innerText(), /npm install\nnpm run dist/); await shot('build-approval')
  assert.equal((await st()).builds[0].status, 'awaiting'); await w.getByRole('button', { name: 'Run these commands' }).click()
  await w.getByText('Programs it made').waitFor({ timeout: 60000 }); await shot('build-done'); await w.getByRole('button', { name: 'Add to library' }).click(); await w.locator('.launch-row').waitFor()
  await w.locator('.launch-row').getByRole('button', { name: 'Open' }).click(); await w.locator('.modal').getByRole('button', { name: /^Open/ }).click(); await w.getByRole('button', { name: 'Close app' }).waitFor(); await w.locator('.launch-row').getByRole('button', { name: 'Open' }).waitFor({ timeout: 9000 }); assert.ok((await st()).library.find((a) => a.name === 'hello-build').runSeconds >= 2) })
await step('real C# project is detected', async () => { const repo = (await invoke('gh:repo', 'ShareX/ShareX')).data; const id = (await invoke('build:start', repo, 'develop')).data; const b = await until(async () => { const x = (await st()).builds.find((y) => y.id === id); return x.status !== 'fetching' && x }); assert.equal(b.status, 'ready', b.error); console.log('     ', b.plans.map((p) => p.label + ': ' + p.steps.map((s) => s.command).join(' ; ')).join(' | ')) })
await step('move button moves an app, on this drive and to another one', async () => {
  const near = join(data, 'Other Games'), far = `/dev/shm/hub-move-${process.pid}`; mkdirSync(near); mkdirSync(far)
  await invoke('set:update', { libraryFolders: [...(await st()).settings.libraryFolders, near, far] })
  const app0 = async () => (await st()).library.find((x) => x.name === 'hello-build'), a = await app0(), b = (await st()).library.find((x) => x.name === 'ShareX'), start = a.folder
  await nav('Library'); await w.getByRole('button', { name: 'Move hello-build' }).click(); await w.locator('.choice').nth(1).click(); await shot('move'); await w.locator('.modal').getByRole('button', { name: 'Move', exact: true }).click()
  await until(async () => (await app0()).folder === near); let x = await app0(); assert.ok(x.versions[0].exe.startsWith(near) && existsSync(x.versions[0].exe)); assert.equal(existsSync(a.versions[0].dir), false)
  assert.equal((await invoke('lib:move', b.id, far)).ok, true); const c = (await st()).library.find((q) => q.name === 'ShareX'); assert.equal(c.versions.length, 2); for (const v of c.versions) assert.ok(v.dir.startsWith(far) && existsSync(v.exe), v.exe); for (const v of b.versions) assert.equal(existsSync(v.dir), false)
  assert.equal((await invoke('lib:move', b.id, '/etc')).ok, false)
  mkdirSync(join(start, 'test-owner.hello-build', x.versions[0].tag), { recursive: true }); const r = await invoke('lib:move', a.id, start); assert.match(r.error, /already a folder/); assert.ok(existsSync((await app0()).versions[0].exe))
  const p = invoke('lib:launch', a.id); await w.waitForTimeout(500); if ((await st()).approvals.length) await invoke('approval:answer', (await st()).approvals[0].id, true); assert.equal((await p).ok, true); await until(async () => !(await app0()).running) })
await step('library delete button removes a build and its source', async () => {
  const s0 = await st(), a = s0.library.find((x) => x.name === 'hello-build'), b = s0.builds.find((x) => x.repo === a.repo), other = s0.library.find((x) => x.name === 'ShareX')
  assert.ok(existsSync(b.dir)); await nav('Library'); await shot('library-delete'); const del = w.getByRole('button', { name: 'Delete hello-build' })
  await del.click(); await w.locator('.ask').waitFor(); await shot('delete-ask'); await w.locator('.modal').getByRole('button', { name: 'Cancel' }).click(); await w.waitForTimeout(400); assert.ok(existsSync(a.versions[0].dir) && existsSync(b.dir))
  await del.click(); await w.locator('.modal').getByRole('button', { name: 'Delete' }).click(); await until(async () => !(await st()).library.some((x) => x.id === a.id)); await until(async () => !(await st()).builds.some((x) => x.id === b.id))
  assert.equal(existsSync(a.versions[0].dir), false); assert.equal(existsSync(b.dir), false); for (const v of other.versions) assert.ok(existsSync(v.dir)) })
await step('deleting the version in use switches to the other one', async () => {
  const a = (await st()).library.find((x) => x.name === 'ShareX'), cur = a.versions.find((v) => v.id === a.activeVersion), rest = a.versions.find((v) => v !== cur)
  await w.locator('.apps button').first().click(); await w.getByRole('button', { name: `Delete ${cur.tag}` }).click(); await w.locator('.ask').waitFor(); await w.locator('.modal').getByRole('button', { name: 'Delete' }).click()
  await w.getByRole('button', { name: 'Delete for good' }).click() // /dev/shm has no Recycle Bin
  await until(async () => (await st()).library[0].versions.length === 1); assert.equal((await st()).library[0].activeVersion, rest.id); assert.equal(existsSync(cur.dir), false); assert.ok(existsSync(rest.dir)); await shot('versions-after') })
await step('developer tab: newest version from a release or the download folder', async () => {
  await nav('By kirby2xx'); await until(async () => { const f = (await st()).fleet; return f.checkedAt && !f.checking }); await shot('developer')
  const apps = (await st()).fleet.apps, a = (n) => apps.find((x) => x.repo.name === n); assert.equal(apps.length, 4); assert.equal((await st()).fleet.error, null)
  assert.equal(a('Tandem').file.version, '2.1.0'); assert.equal(a('Tandem').file.name, 'Tandem-Setup.exe'); assert.ok(a('Tandem').file.blob)
  assert.equal(a('vault-player').file.version, '1.18.0'); assert.equal(a('slipway').file, null); assert.equal(a('repowharf').self, true); assert.ok(apps.every((x) => !x.update))
  const cards = await w.locator('.grid.dev .card').allInnerTexts(), c = (n) => cards.find((x) => x.includes(n)); assert.match(c('Repowharf'), /using it now/); assert.match(c('Slipway'), /once it has a Setup/); assert.doesNotMatch(c('Slipway'), /Install/); assert.match(c('Vault Player'), /1\.18\.0[\s\S]*Install/)
  const before = log.length; await invoke('fleet:look'); await invoke('fleet:open'); assert.equal(log.length, before, 'looking again asks GitHub nothing')
  const r = await invoke('dl:start', { repo: a('repowharf').repo, tag: 'v1', publishedAt: '', asset: { url: 'https://github.com/x', name: 'x.exe' }, action: 'install', exeMode: 'auto' }); assert.match(r.error, /already using/) })
await step('installing from a download folder checks Git’s fingerprint', async () => {
  const id = (await invoke('fleet:install', 'kirby2xx/Tandem')).data; await w.locator('.ask').waitFor({ timeout: 60000 }); const d = (await st()).downloads.find((x) => x.id === id); assert.equal(d.verified, true); assert.equal(d.tag, 'v2.1.0'); await w.locator('.modal').getByRole('button', { name: 'Cancel' }).click() })
await step('sign-in, stars and the Windows filter', async () => {
  await nav('Settings'); await w.getByLabel('Access token').fill('ghp_wrongwrongwrongwrong1234'); await w.locator('form').getByRole('button', { name: 'Sign in' }).click(); await w.getByRole('alert').waitFor(); assert.match(await w.getByRole('alert').innerText(), /did not accept/)
  await w.getByLabel('Access token').fill('ghp_testtesttesttesttest1234'); await w.locator('form').getByRole('button', { name: 'Sign in' }).click(); await w.getByText('Test Person').waitFor()
  await nav('Discover'); await w.getByText('Your stars').waitFor(); await w.getByRole('searchbox').fill('rustdesk'); await w.keyboard.press('Enter'); await w.locator('.card .good').first().waitFor(); await w.getByRole('switch').click(); const names = await w.locator('.card-owner').allInnerTexts(); assert.ok(names.length && names.every((x) => x === 'rustdesk'), names.join()); await shot('windows-filter'); await invoke('auth:signOut') })
await step('VirusTotal flag stops an install; a hostile ZIP cannot escape', async () => {
  const evil = readFileSync(join(import.meta.dirname, 'evil.zip')).toString('base64')
  await app.evaluate(({ protocol, net }, evil) => { globalThis.vt = 'flagged'; protocol.handle('https', (r) => {
    if (r.url.startsWith('https://www.virustotal.com/api/v3/files/')) return globalThis.vt === 'flagged' ? Response.json({ data: { attributes: { last_analysis_stats: { malicious: 5, suspicious: 1, harmless: 0, undetected: 60 } } } }) : new Response('{}', { status: 404 })
    if (r.url.includes('/evil.zip')) return new Response(Buffer.from(evil, 'base64'))
    return net.fetch(r, { bypassCustomProtocolHandlers: true }) }) }, evil)
  assert.equal((await invoke('set:vtKey', 'a'.repeat(64))).ok, true)
  const repo = (await invoke('gh:repo', 'test-owner/hello-build')).data, asset = { id: 1, name: 'evil.zip', size: Buffer.from(evil, 'base64').length, url: 'https://github.com/test-owner/hello-build/releases/download/v1/evil.zip', apiUrl: '', sha256: null, kind: 'zip' }
  const id = (await invoke('dl:start', { repo, tag: 'v1', publishedAt: '2025-01-01', asset, action: 'install', exeMode: 'auto' })).data
  const get = async () => (await st()).downloads.find((d) => d.id === id)
  await until(async () => (await get()).status === 'flagged'); await nav('Downloads'); await shot('flagged'); await w.getByRole('button', { name: 'Review and install' }).click(); await w.locator('.ask.flagged').waitFor(); await shot('flagged-approval'); await w.locator('.modal').getByRole('button', { name: 'Install anyway' }).click()
  const d = await until(async () => { const x = await get(); return x.status === 'failed' && x }); assert.match(d.error, /outside its folder/); assert.ok(!existsSync(join(data, 'local/Programs/Repowharf Apps/test-owner.hello-build/evil.txt'))); await invoke('set:vtKey', null) })
await step('bad input is refused', async () => {
  for (const [c, ...a] of [['gh:repo', '../../user'], ['app:nope'], ['auth:token', 'x'], ['set:vtKey', 'zz'], ['build:start', { fullName: 'a/b', avatarUrl: '', description: '' }, '--upload-pack=x'], ['gh:repo', 'test-owner/limited']]) { const r = await invoke(c, ...a); assert.equal(r.ok, false, c); console.log('      ', r.error) }
  const r = await invoke('dl:start', { repo: { fullName: 'a/b' }, tag: 'x', publishedAt: '', asset: { url: 'https://evil.example/x.exe', name: 'x.exe' }, action: 'install', exeMode: 'auto' }); assert.equal(r.ok, false) })
await step('settings and collapsed sidebar', async () => { await nav('Settings'); await shot('settings'); await w.getByLabel('Collapse sidebar').click(); await w.waitForTimeout(600); await nav('Downloads'); await shot('downloads-collapsed'); assert.equal((await st()).settings.sidebarCollapsed, true) })
await step('small window has no sideways overflow', async () => { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(940, 620)); for (const p of ['Discover', 'Library', 'Settings']) { await nav(p); await w.waitForTimeout(700); assert.ok(await w.evaluate(() => document.querySelector('.scroll').scrollWidth <= document.querySelector('.scroll').clientWidth + 1), p) } await nav('Discover'); await shot('small') })
assert.deepEqual(errors, [], 'page errors')
console.log('requests to the stand-in:', log.length)
await app.close(); server.close()
