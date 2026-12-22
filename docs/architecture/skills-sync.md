# Sharing skills across computers

When the person turns on **Same on all my computers** in Settings → Skills, Matter keeps their `~/.agents/skills` folder the same across their paired computers. The switch travels with the skills, so turning it on or off on one computer brings the others along when they connect. Turning it off leaves every skill file where it is.

```mermaid
flowchart LR
    here["SkillsSync (computer A)"]
    folderA["~/.agents/skills<br/>+ .matter-skills-sync"]
    storeA["&lt;home&gt;/skills-sync.json"]
    routes["POST /computer/sync/skills/manifest<br/>GET · POST /computer/sync/skills/item"]
    there["SkillsSync (computer B)"]
    folderB["~/.agents/skills"]
    here <--> folderA
    here <--> storeA
    here -- "paired computer session, over Tailscale" --> routes
    routes <--> there
    there <--> folderB
```

## Rules

- **Whole skill folders, regular files only.** Each skill is synced by its folder name in `~/.agents/skills`. A folder without a regular `SKILL.md` stays local. A skill that is a link, contains a link, exceeds 10 MiB or 500 files, or uses a name or case-colliding path another OS cannot hold is held back, left untouched on its computer, and reported to Settings → Skills with its reason.
- **Newer change wins by hybrid logical clock.** Every skill copy, removal and switch change carries `[ms, counter, computerId]` (`src/contract/synced-items.ts`). Local changes are detected by content hash against `<home>/skills-sync.json`, so edits with old file times still win and sequential edits across skewed clocks stay ordered. A new or changed skill takes its newest file time, clamped to now and after its last shared version, so a change made while Matter was closed or sharing was off keeps its place; an unchanged one keeps its version. The content hash includes each script’s executable bit. Matching hashes adopt the higher version without transferring files.
- **Removals stay removed.** Removing a local-only copy leaves other computers alone. A shared copy can then return. Removing a shared skill stores a tombstone (`hash: null`) with a newer version. Tombstones never expire by age (Matter keeps the 5,000 newest removals), so a computer offline for months removes deleted skills when it reconnects. Re-creating a skill under the same name mints a newer version and revives it.
- **One can stay here.** An empty `.only-on-this-computer` (`ONLY_HERE_FILE`) in a skill's folder holds it back as `onlyHere`, whoever wrote it. If it was shared, the scan records its removal for the other computers while the copy here stays. Without the file it is shared again as a new change. The switch is on a skill's page while sharing is off too, and on the cards once the person has another computer, since turning sharing on at either one copies the skills of both at once. This stops copying, not access: a paired computer can still open the skill in Settings.
- **In doubt, a skill comes back.** No removal is recorded for a skill that went while sharing was off, for a skills folder that is missing, or when two or more shared skills all go at once: Matter forgets them, and other computers send them back.
- **A swap checks what it moved.** Replacing or removing a skill moves the old folder aside, then checks it again. A save that landed meanwhile puts it back.
- **Empty folders don't sync.** A bundle holds files only.
- **Paired computers only, across Matter releases.** Sync routes live under `/computer/sync/skills/*`, accept only a paired computer's session (`device.computer`), never a phone or shell caller, and version their own `protocol` field independently of `sameMatter`. Whoever holds the outbound session initiates and exchanges both directions in one pass, so one-way pairings still sync both ways. In a chain A–B–C, changes pass through B with their original version; nothing relays.
- **Bounded bodies, verified before writing, swapped whole.** Manifests are capped at 2 MiB / 10,000 entries and gzipped skill bundles at 12 MiB on the wire and ~10.25 MiB decompressed. Every incoming relative path, case-collision check, prefix conflict check and SHA-256 digest is verified before touching disk. Bundles stage in `~/.agents/.matter-skills-sync/` (same filesystem, outside `~/.agents/skills`), re-check that the local skill did not change since scan, and swap uninterruptibly. POSIX executable bits travel in metadata and are preserved untouched on Windows.
- **Light detection and bounded pace.** Scans compare a per-skill stat digest first and hash only folders that moved. Turning sharing on creates the skills folder if needed. A debounced folder watcher runs only while sharing is on; scans also run at startup, switch-on, when Settings → Skills lists skills, after Matter removes or imports a skill, and when a computer connects. A five-minute check picks up changes across one-way pairings. While sharing is off, the computer sends an empty list to discover whether the other computer turned sharing on. On a fresh home this waits for the first interval or a visit to Skills. No request is held open.
- **Accepted limit.** When the same skill is edited on two computers while apart, the newer whole copy wins and the other edit is overwritten without asking.

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| `<home>/skills-sync.json` cannot be read | Sharing pauses untouched (`SKILLS_SYNC_UNREADABLE`), incoming sync routes answer 503, and Settings → Skills shows the problem. |
| A paired computer runs an older Matter without sync routes (404 while `GET /computer` answers) or an incompatible sync protocol (409) | Lists that computer in `unshared` with reason `needsUpdate`. |
| A paired computer is asleep, offline, or has Remote access off (503) | Skips it quietly; never lists it in `unshared` and catches up when it connects. |
| A skill holds a link, exceeds 10 MiB or 500 files, has a non-portable or case-colliding name, or cannot be read | Leaves it untouched on disk, excludes it from sync in both directions, and reports it in `heldBack`. |
| A skill changes locally between scan and apply | Refuses to overwrite or delete it (`changedLocally`); the next scan mints a fresh version for the local edit. |
| A phone, unpaired caller, or shell bearer hits a sync route | Refuses 403 (phone) or 404 (`NOT_PAIRED_HEADER` for unpaired). |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Reusable LWW version and reconciliation rules | `src/contract/synced-items.ts` |
| Wire protocol, limits and portable path checks | `src/contract/skills-sync.ts`, `src/contract/computer-paths.ts` |
| Stored state (`<home>/skills-sync.json`) | `src/home/skills-sync.ts` |
| Scanning, hashing, bundle framing, atomic swap and watcher | `src/server/skills-sync-files.ts` |
| Sync orchestration and peer exchange | `src/server/skills-sync.ts`, `src/server/computers.ts`, `src/server/served-routes.ts` |
| Switch, local-only notices and removal confirmation | `src/renderer/settings/SkillSharing.tsx`, `SkillsSettings.tsx`, `SkillPage.tsx` |
| Page contract and IPC | `src/contract/skills.ts`, `src/contract/channels.ts`, `src/server/skills-handlers.ts`, `src/server/window-pushes.ts` |
