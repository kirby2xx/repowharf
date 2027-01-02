# Repowharf

**[Download the newest version](https://github.com/kirby2xx/repowharf/releases/latest)**

A launcher and download manager for GitHub projects, for Windows 10 and 11 (64-bit). Not affiliated with GitHub, Inc.

## Run and package

    npm install
    npm run dev        # run from source
    npm run dist       # make release/Repowharf-Setup-<version>.exe

## Where things are

| Path | What it does |
| --- | --- |
| `src/shared/types.ts` | Every request between the window and the engine |
| `src/shared/assets.ts` | Recognises Windows EXE, MSI and ZIP files and picks the best one |
| `src/main/github.ts` | GitHub API, cached in SQLite and refreshed by ETag |
| `src/main/downloads.ts` | Queue, pause and resume, speed, SHA-256 check |
| `src/main/library.ts` | Installing, versions, opening, uninstalling |
| `src/main/builds.ts` | Build assistant |
| `src/main/self.ts` | Updating Repowharf itself |
| `src/main/installed.ts`, `src/shared/installed.ts` | Finding apps that are already on this PC |
| `src/main/fleet.ts` | Checking and updating the developer's own apps, from releases or a `download` folder |
| `src/main/developer.ts` | The developer's own tab. Change whose apps it shows in `src/shared/config.ts` |
| `src/main/bus.ts` | `ask()`, which every launch, installer, uninstaller and build waits for |
| `src/renderer/src` | The React interface |

App data is in `%APPDATA%\Repowharf\repowharf.db`. Tokens and keys in it are encrypted with Windows DPAPI.

## Release a new version

1. Raise `version` in `package.json`.
2. Push to `main`.

GitHub Actions builds the installer on Windows, tests it, and publishes it as a release. Installed copies then offer it
through the update button in the sidebar. The repository has to stay public for that to work.

## Browser sign-in

"Sign in with a code" needs an OAuth app registered on GitHub with Device Flow on. Put its client ID in
`BUILT_IN_CLIENT_ID` in `src/main/auth.ts` to ship it ready to use. Access tokens and the GitHub CLI sign-in need no setup.

## Tests

`npm test` drives the app with Playwright on Linux. `test/server.mjs` stands in for the repository endpoints and needs
`FIXTURE_CLONE` (a clone of ShareX/ShareX) and `FIXTURE_SIZES` (a JSON map of release file sizes).
