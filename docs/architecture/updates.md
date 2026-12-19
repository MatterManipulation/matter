# Matter's updates

Matter downloads new releases in the background and switches to the newest verified version on the next start. **Updates** under Matter's mark and **Check for updates** in Settings → About open one shared sheet (`UpdateAllSheet`, `update-plan.ts`) for Matter, quarks, and agent programs across connected computers, showing live agent impact and continuation behavior before acting. Releases needing a newer Electron or loader download as installers. Paired computers also keep their own Update in Settings → Connections. See [Quark updates and marketplaces](quark-updates.md) and [Engines and drivers](agent-engines.md).

```mermaid
sequenceDiagram
    participant M as Matter's server
    participant S as Matter's site
    participant D as The home's app folder
    participant L as The loader
    M->>S: read latest.json, each hour
    S-->>M: the signed manifest
    M->>L: verify it, a call of the desk
    L-->>M: the manifest, or its refusal
    M->>S: download the archive
    M->>D: archive checked whole, unpacked
    Note over M,L: the person restarts
    L->>D: pick the newest checked version
    L->>M: runs it
    alt its window loads, its quarks load
        M->>D: its good start
    else it stops before that, twice
        L->>D: at the next pick, mark it bad
        L->>M: runs the version before
    end
```

## Rules

- **Only the loader holds release keys.** Code updates never change the [loader](../glossary.md#loader) (`src/shell/boot.ts`); only an app installer does. The server verifies `latest.json` via the desk (`update.verify`), and the loader re-verifies on every pick; without a desk, checks stop quietly.
- **One eligibility and pick rule (`unfit`, `pick`).** A version qualifies only if its signed `latest.json` verifies for that version, matches `platform` and `electron` major, has `minLoader <= LOADER_VERSION`, and `[minHomeFormat, homeFormat]` covers `home.json`. The loader picks the newest eligible non-bad download newer than the app's own code, else the app's own code, else the newest eligible older download; only if none qualify is the home refused before any write.
- **Two failed starts mark a version bad.** Before its good start (first window socket receives its snapshot), an exit or crash counts as a try (`FAILED_STARTS` = 2); user/system quits and `HOME_IN_USE` never count. At two tries, the loader marks it bad and falls back to the prior eligible version.
- **No `<home>/app/` mutation before good start or during migration.** Pruning and update checks start only after the good start. While `migrating.json` is pending or unreadable, all `<home>/app/` mutations stop (`src/updates/app-files.ts`, guarded by `tests/app-folder-changes.test.ts`).
- **Checked bytes are the unpacked/opened bytes.** Archives and installers must match the exact platform/version URL (`releaseUrl`), size, and SHA-256; downloads fail after 30 s of silence (`STALL_MS`) and keep `.partial` to resume. Installers pin the shown file (`Updates.take`) and re-verify after server exit 0 before `shell.openPath`.
- **Paired-computer updates stay explicit and self-verified.** Two Matters connect only on the same release (`GET /computer`). Remote update sends `{ from, to }`; the target checks pairing and `from`, runs its own signed check, and restarts only if `restartsInto(to)` holds under the loader's rule.
- **The computer showing Updates restarts last.** The shared sheet updates computers, reviewed quarks (in provider-first dependency order), and independent CLI lanes in parallel (serializing shared package managers like Homebrew or npm per computer), awaits all installations, restarts selected remote computers in parallel, then re-verifies and restarts the local release (`Updates.restartsInto`). Any failure or missing reply holds the restart and leaves the sheet open; quarks needing a newer Matter stay installed and re-open for fresh review after restart. Older computers lacking settings start unticked and warn before restarting.

## Test builds

Maintainers opt into `<platform>/test.json` ([releasing](../releasing.md#test-builds)) via `<home>/test-builds.json` (`{"follow": true}`; absent/unreadable = off).

- **Channel isolation:** `latest.json` must omit `channel` and `test.json` must set `"test"`, else `UPDATE_UNTRUSTED`.
- **Newer wins, Stable kept:** Checks take the newer feed (Stable on tie), and `keepRecent` keeps the newest prior Stable build.
- **Leave test builds:** Disables following, marks downloaded test builds bad, and restarts into Stable; refused during migration (`TEST_BUILDS_NOT_LEFT`).

## Frozen from the first public release

Code updates never replace the loader, and an Alpha fallback must undo a newer version's unfinished migration. Everything below is frozen and pinned by `tests/golden-vectors.test.ts` and `tests/fixtures/restore-snapshot-v1/`.

- **Boot, home root & layout:** Entry `dist/desktop/boot.cjs`; root is `MATTER_HOME` or `~/.matter` (packaged) / `~/.matter-dev` (dev). Versions are UTC `yyyy.mm.dd.hh` compared numerically; `<home>/app/<version>/` holds `code/dist/desktop/main.cjs` (required candidate), `latest.json` (written last), and `start.json`, alongside sibling `<home>/app/installer-<version>/`.
- **`start.json` & loader handoff:** Strict `{"state":"trying","tries":n>=1}`, `{"state":"good"}`, or `{"state":"bad"}` (unreadable/extra keys disqualify without counting a try). `Symbol.for("matter.loader")` exposes `{ root, version, electron, loaderVersion, updates, trying, verify(text), started(), failed() }`; `started()` returns true only after `start.json` flushes.
- **Signed `latest.json` & keys:** <= 16 KiB; `version`, `platform` (1–64 chars), `electron`, `minLoader`, `homeFormat`, `minHomeFormat` (1–10,000, `min <= format`), `archive.{url,size,sha256}` (other fields signed & ignored). Ed25519 over `matter latest.json\n` + canonical sorted-key JSON excluding `signatures` (1–8 key-ID entries; 1 known valid passes, 1 known invalid fails, unknown ignored). Alpha keys: `release-1`, `backup-1`; `LOADER_VERSION` rises whenever keys change ([releasing](../releasing.md#the-release-keys)).
- **Eligibility, `home.json`, refusal box:** `unfit` order (platform, home, Electron, loader), `pick` precedence, `FAILED_STARTS` = 2. `home.json` reads `{"format": n}` (extra keys ignored, floor `FIRST_PUBLIC_HOME_FORMAT` = 7, atomic hard-link stamp). **Get Matter** appears beside **Quit** only for `HOME_FORMAT_MISMATCH`, `HOME_MIGRATION_UNREADABLE`, and `HOME_RESTORE_FAILED`, opening `https://mattermanipulation.com/#get` (`?home=<f>&opens=<min>-<max>` on mismatch).
- **`migrating.json`:** `from < to`, `by` (`yyyy.mm.dd.hh`), `phase` (`"migrating"` | `"committed"`), `snapshot` (real dir directly under real `backups/`). Pending + snapshot -> non-`by` opens as `from`; pending without snapshot -> all open as `to`; committed -> promotes `by`'s `trying` to `good`.
- **`restore.json` v1, restorer & `processes.json`:** `version: 1`, `homeJson` (canonical padded base64 <= 64 KiB, `mode & 0o777`), non-overlapping `roots` (`absent` | `file` | `directory`), `blobs/<sha256>`, strict cross-platform path/NFC/case-fold uniqueness, reserved roots (`home.json`, `migrating.json`, `home.lock`, `backups/`, `app/`, `processes.json`, `logs/`, `electron/`, `cache/`) forbidden. Restorer validates everything and reaps strict `processes.json` (`[{ pid >= 2, started, ends }]`; 0-byte = empty) before live writes, writes `home.json` durably last, removes `migrating.json` after, and never mutates the snapshot.
- **Format 7 sparse preference defaults:** Omitted keys mean Format 7 defaults (`DEFAULT_PREFERENCES`, `src/sdk/preferences.ts`); future default changes must backfill existing homes first.

**Future migration-writer contract:** One snapshot, one pending `migrating.json`, and one `home.json` bump per chain; mutate nothing outside declared roots before `"committed"` is durable; start quarks only after commit; migrate only under shell + loader; keep format-7 `processes.json` until commit; never declare `cache/` or `electron/` as roots. Flush order: snapshot -> pending `migrating.json` -> live changes -> `home.json` -> committed `migrating.json`. Directory entries are root-relative with complete inventories; moves declare source dir + destination's first originally absent ancestor; refuse links/special files; capture SQLite (`main`, `-wal`, `-shm`) quiescent together.

## An install from before the public release

Pre-release loaders check a single `signature` against the pre-release key and refuse public `signatures` manifests (`UPDATE_UNTRUSTED`). To upgrade:

1. Quit Matter and move the old home aside (`~/.matter`, `%USERPROFILE%\.matter`, or `MATTER_HOME`).
2. Install and open the public release's app on an empty home.

See [Releasing Matter](../releasing.md#the-first-releases-update-and-restore) for the update/restore rehearsal.

## How it fails

- **Version fails twice:** Marked bad; loader runs prior eligible version; Settings → About reports it.
- **Feed untrusted/quiet 7 days:** Tracked in `<home>/update-feed.json`; warns with **Open download page** while checking continues.
- **30 s stall or disk full:** Keeps `.partial` to resume next check; tampered archives delete silently.
- **Incompatible home / installer tampered (`UPDATE_CHANGED`, `UPDATE_UNTRUSTED`):** Downloads nothing or refuses to open; corrupted installers delete on next start.
- **Peer refuses or times out (5 min) / leave test builds during migration (`TEST_BUILDS_NOT_LEFT`):** Peer never auto-retries; leaving test builds turns following off without marking or restarting.

## Where it lives

- **Loader, pick, eligibility, start watch:** `src/shell/boot.ts`, `src/updates/choose.ts`, `src/updates/pick.ts`, `src/updates/eligible.ts`, `src/updates/start-watch.ts`, `src/updates/loader.ts`
- **Manifests, Ed25519 signatures, keys:** `src/updates/manifest.ts`, `src/signatures.ts`, `src/updates/release-keys.ts`
- **`<home>/app/` & migration-safe ops:** `src/updates/app-folder.ts`, `src/updates/app-files.ts`, `tests/app-folder-changes.test.ts`
- **Update service, checks, downloads, installers:** `src/updates/updates.ts`, `src/updates/check.ts`, `src/updates/download.ts`, `src/updates/installer.ts`
- **Test builds, peers, shared Updates UI & quit handoff:** `src/home/test-builds.ts`, `src/server/computers.ts`, `src/server/remote-update.ts`, `src/renderer/UpdateAllSheet.tsx`, `src/renderer/Updates.tsx`, `src/renderer/update-plan.ts`, `src/shell/end-matter.ts`, `src/shell/running-mark.ts`
