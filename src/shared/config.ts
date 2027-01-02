/** Whose apps get their own tab in the sidebar, and where Repowharf itself lives. */
export const DEVELOPER = 'kirby2xx'
export const SELF_REPO = 'kirby2xx/repowharf'
export const isSelf = (repo: string) => repo.toLowerCase() === SELF_REPO

/** "vault-player" reads better as "Vault Player". Names with their own capitals stay as they are. */
export const title = (n: string) => (/[A-Z]/.test(n) ? n : n.split(/[-_]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' '))
