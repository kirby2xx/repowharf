import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

export const isWindows = process.platform === 'win32'
const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
/** System tools are called by full path so a downloaded file with the same name can't stand in for them. */
export const sys = {
  reg: join(system32, 'reg.exe'), msiexec: join(system32, 'msiexec.exe'), taskkill: join(system32, 'taskkill.exe'),
  powershell: join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}
/** cmd.exe normally looks in the current folder before PATH. This turns that off, so a repository can't shadow "npm" or "git". */
export const safeEnv = { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' }

/** Run a trusted command from the home folder and return its output, or null when it is missing or fails. */
export function capture(command: string, args: string[], opts: { shell?: boolean; env?: NodeJS.ProcessEnv; timeout?: number } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    let out = ''
    try {
      const p = spawn(command, args, { cwd: homedir(), windowsHide: true, shell: opts.shell, env: { ...safeEnv, ...opts.env }, timeout: opts.timeout ?? 20_000 })
      p.stdout.setEncoding('utf8').on('data', (d) => (out += d))
      p.stderr.setEncoding('utf8').on('data', () => {})
      p.on('error', () => resolve(null))
      p.on('close', (code) => resolve(code === 0 ? out.trim() : null))
    } catch { resolve(null) }
  })
}

/** Authenticode signature of a file: who signed it, or why it can't be relied on. */
export async function signature(file: string): Promise<{ text: string; ok: boolean } | null> {
  if (!isWindows || !existsSync(sys.powershell)) return null
  const out = await capture(sys.powershell, ['-NoProfile', '-NonInteractive', '-Command',
    '$s = Get-AuthenticodeSignature -LiteralPath $env:HUB_FILE; "$($s.Status)|$($s.SignerCertificate.Subject)"'], { env: { HUB_FILE: file } })
  if (!out) return null
  const [status, subject = ''] = out.split('|')
  const who = /(?:^|, )(?:CN|O)=("[^"]+"|[^,]+)/.exec(subject)?.[1].replace(/"/g, '')
  if (status === 'Valid') return { text: who ?? 'Signed', ok: true }
  return { text: status === 'NotSigned' ? 'Not signed' : `Signature problem: ${status}`, ok: false }
}

/** Run an installer and wait for it. PowerShell goes through the Windows shell, so SmartScreen and the admin prompt still appear. */
export function runInstaller(file: string, args: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const shell = existsSync(sys.powershell)
    const p = shell
      ? spawn(sys.powershell, ['-NoProfile', '-NonInteractive', '-Command',
          'try { $a = @{ FilePath = $env:HUB_FILE; PassThru = $true }; if ($env:HUB_ARGS) { $a.ArgumentList = $env:HUB_ARGS }; ' +
          '$p = Start-Process @a -ErrorAction Stop; $null = $p.Handle; $p.WaitForExit(); exit $p.ExitCode } catch { exit 1223 }'],
          { cwd: homedir(), windowsHide: true, env: { ...safeEnv, HUB_FILE: file, HUB_ARGS: args } })
      : spawn(file, args ? [args] : [], { cwd: homedir(), windowsVerbatimArguments: true, env: safeEnv })
    p.on('error', reject)
    p.on('close', (c) => resolve(c ?? -1))
  })
}
