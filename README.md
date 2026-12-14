# ApexOS

The shell every Apex app runs inside. One static origin, one service worker,
and `/apps/<slug>/` for each bundled app - so the suite installs once and works
offline.

## What is in here

| File | What it does |
| --- | --- |
| `index.html` | Status bar, icon grid, dock, app drawer, app window, power menu |
| `app.js` | Renders installed apps from `apex_installed_apps`; holds the 30-app catalogue |
| `registry.js` | Shared contract for Apex Store and Apex Settings: storage keys, cache names, BroadcastChannel messages |
| `styles.css` | Shell styling, wallpapers, layout modes |
| `sw.js` | Caches the shell and the first-party suite; a missing app page falls back only to that app |
| `apex-login.js` | The one sign-in for the whole suite: full-screen gate, Firebase Auth over REST |
| `manifest.json`, `icon-*.png` | Install identity for the OS itself |
| `shared/` | `apex-core.js`, `apex-net.js`, `apex-local.js` and `apex-ui.css`: the layer the suite apps share |
| `apps/` | The first-party suite: chat, feed, wallet, files and server settings |
| `pocketbase/` | Schema migration, setup script and guide for the self-hosted server |
| `src-tauri/`, `capacitor.config.json` | Desktop (Tauri v2) and mobile (Capacitor) wrappers around the same files |
| `tools/` | `build.mjs` (writes the bundle) and `serve.mjs` (local server, `--pb` proxies PocketBase) |
| `.github/workflows/bundle-apex.yml` | Clones every app repo into `dist/apps/<slug>/` and deploys to Cloudflare Pages |

There is no build step and no dependency for the web app. Open `index.html` on
any static server; the shell asks the browser for a service worker and degrades
to online-only if it refuses.

## The first-party suite

Five apps ship inside this repo and are already in `sw.js`:

| App | Path | Data |
| --- | --- | --- |
| Apex Chat | `/apps/chat/` | rooms and messages, cached in IndexedDB |
| Apex Feed | `/apps/feed/` | posts, photos, videos, likes and replies |
| Apex Vault & Ledger | `/apps/wallet/` | internal credits, escrow, receipts |
| Apex Files | `/apps/files/` | uploads to PocketBase storage |
| Apex Server Settings | `/apps/server/` | the one place the server URL is chosen |

All five read one server address (`apex_server_url`), one session
(`apex_pb_session`) and one local cache. Without the server they show the last
copy they hold and say so; writes that can wait go to an outbox. They are not
offline-first miracles: likes, replies, uploads and funding need the server, and
the toast says that instead of pretending.

## Running it on your own machine

```bash
./pocketbase/setup.sh          # downloads PocketBase, applies the schema
./pocketbase serve --http=0.0.0.0:8090
node tools/serve.mjs --pb      # static suite on :3000, /api proxied to :8090
```

Then open `http://127.0.0.1:3000/`. On a phone on the same hotspot, open the
computer's LAN address and set it in `/apps/server/`. `pocketbase/README.md`
has the rules table, the field list and what each collection allows.

## Desktop and mobile wrappers

`src-tauri/` is a Tauri v2 app that loads the same `dist/` tree; `package.json`
holds the Tauri and Capacitor commands. `capacitor.config.json` points Capacitor
at `dist/` with the app id `dev.apex.os`. Neither wrapper has been built here:
the Rust toolchain and the Android SDK are not part of this repo's checks, so
treat both as scaffolding until you run them once on your machine.

## How the pieces agree

- `registry.js` is byte-identical in the shell, `Apex-Store` and `Apex-Settings`.
- Installing in the Store writes `apex_installed_apps` and broadcasts
  `APP_INSTALLED` on `apex-os-apps`; this shell re-renders without a reload.
- Theme and layout changes arrive on `apex-settings` and apply immediately.
- Every app path in `app.js` matches a repo in the workflow roster; adding an
  app means editing both.

## One sign-in for the whole suite

`apex-login.js` is a single dependency-free script. It shows a full-screen
sign-in until there is a session, keeps the ID token in `localStorage` under
`apex-auth-session`, and exposes `ApexLogin.session()`, `.token()`,
`.signOut()` and `.onChange()`. The key is the same one `Apex-Auth` uses, so a
sign-in on any page covers every app on the origin.

- The shell loads it in `<head>`, so the desktop never paints before the gate.
- The workflow copies it into every `dist/apps/<slug>/` folder and adds one
  `<script>` tag to that app's `index.html`, so every bundled app sits behind
  the same door without touching its repo.
- The power menu shows the signed-in email and signs out on tap.
- If the Firebase console has email/password switched off, or the device is
  offline with no earlier session, the gate offers "Open with local data only"
  for that tab instead of locking you out. That is a convenience, not security.
- The gate card says so in plain words: local-only is a session in that tab,
  and every app opened inside ApexOS shares this origin's saved data.

Demand for that convenience has a limit worth stating: a local-only session and
a real account use the same storage, so anything you save in local-only mode
lives next to what a signed-in session writes.

This file is the canonical copy: it is served at the suite root as
`/apex-login.js`, and the workflow copies it into every app folder.

## Deploying

The workflow needs three secrets: `APEX_REPOS_TOKEN`, `CLOUDFLARE_API_TOKEN`
and `CLOUDFLARE_ACCOUNT_ID`. It refuses to deploy a partial bundle - if any app
in the roster fails to clone, the run fails.

- `APEX_REPOS_TOKEN` must be a fine-grained PAT with **read access to every
  repo in the roster**, not just one. A token scoped to a single repo fails
  with `remote: Invalid username or token` on the rest.
- It deploys to the Pages project named in `env.PAGES_PROJECT`
  (`apexoperatingsystem`), which also serves the shell at its `pages.dev`
  address. If that project's own Git integration is left on, every push to
  this repo deploys the shell alone and can overwrite the bundled `/apps/`
  tree; turn automatic deployments off there once the workflow is green.

## Missing pages and headers

`404.html` sits at the root of the deploy, so Cloudflare Pages answers an
unknown path with status 404 instead of serving the shell with status 200. Do
not add a catch-all rewrite (`/* /index.html 200`), or that behaviour returns.
`_headers` sets `X-Content-Type-Options`, `Referrer-Policy` and
`Permissions-Policy` on every response.

## Where the plan lives

`Apex` holds the map: what exists, what is missing, the free-tier limits and the
copilot contract. It holds documents only.

## Previously

Before this repo took the shell, it carried an earlier window-manager shell
(`app.js` with dock/windows/recents, plus `agent.js`). Those files are intact in
Git history at commit `feec2f1`:

```bash
git show feec2f1:app.js > /tmp/old-shell.js
git show feec2f1:agent.js > /tmp/old-agent.js
```
