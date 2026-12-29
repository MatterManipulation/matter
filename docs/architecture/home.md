# The home

Everything Matter keeps lives in one folder, its [home](../glossary.md#home) (`~/.matter` or `MATTER_HOME`): quarks, conversations, settings, secrets, and downloaded Matter versions. The [loader](../glossary.md#loader) checks the home's format before Electron writes anything, and main checks again before opening any store.

```text
~/.matter/                    or wherever MATTER_HOME points
├── home.json                 integer format (7)
├── migrating.json            pending or committed migration record
├── backups/<snapshot>/       pre-migration v1 restore snapshot
├── home.lock                 exclusive SQLite lock for the running Matter
├── installed.json            installed quarks, sources, enabled flags
├── permissions.json          allowed actions & Matter permissions
├── devices.json  computers.json  computer.json   paired devices & peers (0600)
├── *.json                    preferences, appearance, person, schedules, marketplaces, feeds, door, mcp
├── packages/<hash>/          content-addressed built quark packages
├── quarks/<id>/              per-quark private data (opaque to Matter)
├── secrets/<installation>/   per-secret files (0600)
├── agent/                    transcript.jsonl, sessions, helpers, quark agents, attachments, images
├── linked/<device>/<tree>/   remote helper trees started by peer computers
├── workshop/  development/   editable quarks and immutable dev snapshots
├── kit/<sha>/  bin/          extracted kit and matter / matter-quark launchers
├── app/                      downloaded Matter versions (<version>/) and sibling installer-<version>/ dirs
├── claude-sdk/<version>/     Claude SDK cache (outside HOME_FORMAT)
├── processes.json            ledger of owned child processes
├── logs/  cache/             runtime logs and rebuildable cache (scratch, Codex directory)
└── electron/                 Chromium browser data (window areas, drafts, outbox) & matter-window.json
```

```mermaid
flowchart TB
    start["Matter starts"] --> read["Read home.json"]
    read -->|"a format code here opens"| open["Open the home"]
    read -->|"missing, empty folder"| make["Stamp the chosen code's format"]
    make --> open
    read -->|"below the public floor"| before["Refuse unchanged:<br/>from before the public release"]
    read -->|"missing in a nonempty folder"| none["Refuse unchanged:<br/>files but no home.json"]
    read -->|"no code here opens it,<br/>or unreadable"| refuse["Refuse unchanged"]
```

## Rules

- **Strict format gate; no Alpha converters.** `home.json` holds one integer (`HOME_FORMAT` = 7, also the frozen public floor `FIRST_PUBLIC_HOME_FORMAT`). Empty homes are stamped via atomic hard-link (`stampHome`) before Electron writes so the first of two racing starts wins; nonempty folders without `home.json` (`HOME_NO_FORMAT`), below format 7 (`HOME_BEFORE_RELEASE`), or outside `[MIN_HOME_FORMAT, HOME_FORMAT]` (`HOME_FORMAT_MISMATCH`) are refused unchanged ([updates](updates.md#an-install-from-before-the-public-release)).
- **Pending migrations restore before any store opens.** When `migrating.json` is pending with a valid v1 snapshot in `backups/<snapshot>/`, a shell-started server under a loader acquires `home.lock`, reaps prior processes, validates the full inventory and every blob hash before any live write, restores declared roots in place, writes the original `home.json` durably last, and removes `migrating.json` after. Snapshots are never modified so interrupted restores retry safely; non-shell callers refuse (`HOME_MIGRATION_PENDING`), and committed records never restore ([updates](updates.md#frozen-from-the-first-public-release)).
- **One Matter per home.** Before opening any store, Matter holds `home.lock` via an exclusive SQLite transaction (`node:sqlite`), which the OS releases on crash or kill so locks never go stale. A second Matter waits 2 s before failing `HOME_IN_USE`.
- **One owning service per file, strict schemas.** Every persisted file is owned by an Effect service whose schema rejects unknown keys (`onExcessProperty: "error"`), except `home.json`/`migrating.json` (forward-compatible top-level keys) and `transcript.jsonl` (skips damaged lines). Format 7 shapes and sparse defaults are pinned by `tests/home-format-7.test.ts` and `tests/golden-vectors.test.ts`.
- **Atomic, durable, serialized writes.** `HomeFiles` serializes writes per path: whole-file updates write a temp file, `fsync`, rename, and `fsync` the parent directory (`transcript.jsonl` appends flush on turn-end and whole rewrites). Owners persist before updating memory—except revoking an allowed action, which takes effect immediately in memory and quark processes before saving so an open confirmation cannot slip through. Quit drains all queued writes.
- **Orphan reaping by PID and start time.** `processes.json` records `{ pid, started, ends }` synchronously on child start and exit, written whole and renamed but never flushed: a program waits for its record to start, the record outlives a crash of Matter, and a power cut ends every recorded process. A ledger a power cut damaged (not JSON) reads as none; another format is refused. At startup, after format admission, Matter ends only processes whose OS start identity still matches; leaderless groups drop and uncheckable PIDs stay recorded ([What runs where](processes.md)).
- **Opaque quark data, caches, and browser data.** Quarks own `<home>/quarks/<id>/` opaquely. `claude-sdk/` ([Engines and drivers](agent-engines.md)) and `cache/` are rebuildable caches outside `HOME_FORMAT`. `electron/` holds Chromium browser storage and `matter-window.json` ([lifecycle](lifecycle.md)); it is never migrated by home migrations.

## How it fails

- **Unsupported, missing, or unwritable home (`HOME_BEFORE_RELEASE`, `HOME_NO_FORMAT`, `HOME_FORMAT_MISMATCH`, `HOME_NOT_MADE`):** Refuses unchanged before opening any store (offering **Get Matter** where a newer Matter can help).
- **Home in use (`HOME_IN_USE`):** Refuses without opening stores or reaping processes.
- **Pending migration outside shell (`HOME_MIGRATION_PENDING`) or restore failure (`HOME_RESTORE_FAILED`):** Non-shell callers and validation errors leave live files untouched; mid-restore failures leave `migrating.json` and the snapshot intact to retry.
- **Unreadable critical file (`installed.json`, `permissions.json`, `devices.json`, `computers.json`, `schedules.json`, `notifications.json`, `app-servers.json`, preferences):** Left untouched and fails closed (no quarks run or secrets collected without `installed.json`; all permissions off without `permissions.json`; pairing/connections blocked without `devices.json`/`computers.json`). Never overwritten with defaults.
- **Unreadable regenerable/UI file (`door.json`, `computer.json`, `appearance.json`, `onboarding.json`, `person.json`, `agent/<engine>/options.json`):** `door.json`, `computer.json`, and `options.json` regenerate cleanly; UI files use defaults and overwrite only on the next user choice.
- **Write failure (`HOME_FILE_WRITE_FAILED`):** Temp file removed; disk and memory unchanged (except a revoked permission stays off in memory).

## Where it lives

- **Path, format gate, stamping, lock:** `src/home/home-path.ts`, `src/home/home-format.ts`, `src/home/home.ts`, `src/home/home-lock.ts`
- **Migration record & v1 restorer:** `src/home/migrating.ts`, `src/home/restore.ts`
- **Atomic file I/O & process ledger:** `src/home/home-files.ts`, `src/home/file.ts`, `src/sdk/files.ts`, `src/home/processes.ts`
- **Services & core stores:** `src/home/services.ts`, `src/home/registry.ts`, `src/home/permissions.ts`, `src/home/transcript.ts`, `src/home/secrets.ts`
- **Frozen format-7 & restore-v1 suites:** `tests/home-format-7.test.ts`, `tests/golden-vectors.test.ts`
