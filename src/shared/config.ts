/** Whose apps get their own tab in the sidebar, and where Repowharf itself lives. */
export const DEVELOPER = 'kirby2xx'
export const SELF_REPO = 'kirby2xx/repowharf'
export const isSelf = (repo: string) => repo.toLowerCase() === SELF_REPO
