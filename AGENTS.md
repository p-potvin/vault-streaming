# Agent notes — vault-streaming

Read `docs/STATE.md` first (Owner: agents) and update it before you stop. Company rules: vaultwares-docs
`instructions/HOW_WE_WORK.md`: open a PR for every change; on this repo, merge your own after the 5-minute wait.

Workstation sessions: start at `%USERPROFILE%\Desktop\Github Repos\vaultwares-docs\instructions\ROUTER.md`, and add
the ledger entry last (`agent-ledger\scripts\record-agent-change.ps1`). Cloud sessions can't reach either; STATE.md
is enough.

- **Public repo:** neutral words only in commits, PRs, branch and file names, comments and docs (HOW_WE_WORK §7).
- **Debrid goes through vault-debrid** (this PC, port 8801; `src/debrid/client.js`): never call a debrid service or an indexer
  directly. Its `/v1/watch/…` addresses play for whoever has them: never log or publish one (`src/app-log.js` shortens them).
- **Tailnet only:** the web server (8722) is reachable only from 100.64.0.0/10 (Windows firewall rule) and needs
  `VW_WEB_TOKEN`; this PC's front door (`web/service/front-door.js`) drops everything outside the tailnet. Loosening either is an ask-first.
- **Runnables, not scheduled tasks:** the web server is the VaultStreamingWeb runnable; restart it from the Runnables
  window or the runner API (`127.0.0.1:8760`), never by re-enabling the old task.
- **GUI tests** (Playwright `_electron`) run with `VAULT_STREAMING_E2E=1 VAULT_STREAMING_USER_DATA=<scratch copy>`,
  never the operator's real data; delete the copy after (it holds keys).
- **Version** lives only in `package.json`: `node scripts/sync-version.js X.Y.Z`, then `node tests/test_version.js`.
