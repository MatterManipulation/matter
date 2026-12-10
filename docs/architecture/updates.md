# Matter's updates

Matter downloads its new versions in the background and runs the newest on the next start. The person checks now whenever they want, with **Check for updates** in Settings → About, under Version, which is also how a failed check or download is tried again. When one fails to start twice, the version before it runs if it opens the home as it is. One that needs another Electron or a newer loader comes as an installer. Another of the person's computers on an older release is updated from this one's Settings → Connections with one press: it checks for the release itself and restarts into it. With other computers added, Restart asks first which of them update too, in one sheet, and this computer restarts last. Nothing updates or restarts unasked. Quarks' updates are on [Quark updates and marketplaces](quark-updates.md).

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

The site port (`MatterSite`, `src/server/installer-layers.ts`) asks with no credential and returns Effects: its request shares the checking fiber.

The [loader](../glossary.md#loader), in the installed app, alone holds the release keys, and only in the shell. The server has a downloaded `latest.json`, the signed manifest, checked by the loader as a call of the desk (`update.verify`, `deskVerify`, `src/server/installer-layers.ts`): the shell answers the manifest or the loader's coded refusal, `UPDATE_UNTRUSTED` (`loaderCheck`, `src/updates/installer.ts`). With no desk connected the check ends where it is and says nothing. Checking the archive's bytes against a manifest so verified is the server's own code (`archiveCheck`, `src/updates/manifest.ts`). The loader checks the manifest again at each pick.

Before its good start, how a version stops decides what opens next:

| It stops because | Counts as a try | What opens next |
| --- | --- | --- |
| It failed or exited on its own | Yes | The loader opens Matter again |
| The person or the system asked it to quit while it was still starting | No | Nothing |
| It crashed | Yes | Nothing: the next open counts it |

## Rules

- **The loader runs the newest version that may run here, by one rule** (`unfit`, `src/updates/eligible.ts`), which the loader's two gates and a restart's ask alike. A version may run when:
  - its `latest.json` is signed by a key the loader trusts and names that version,
  - its `platform` is this one and its `electron` this app's Electron major,
  - its `minLoader` is at most this loader's `LOADER_VERSION`,
  - and the home's format, read from `home.json` on disk, is from its `minHomeFormat` to its `homeFormat`.

  Of those, the newest whose start record isn't unreadable or bad runs when it is newer than the app's own code. The app's own code obeys the same rule, with the formats it was built to open, and runs next; when it may not run here, the newest older download that may runs instead. Only when none may is the home refused.
- **A home no code here opens is refused before anything is written to it.** The loader decides before Electron gets a folder in the home (`openingHome`), and picks by the same rule after the lock (`choose`). Main checks again, by the rule, for the code running, before opening any store. The loader never converts a home.
- **A migration of the home under way is read, never passed over.** `<home>/migrating.json` (`src/home/migrating.ts`) must hold with `home.json`: `from` below `to`, the header at `from` or `to` while it says `"migrating"`, and at `to` once it says `"committed"`.
  - Pending, with its snapshot a real folder named directly inside a real `<home>/backups/`: every version but the one migrating (`by`) opens the home as `from`, so the loader can fall back to code that puts the snapshot back.
  - Pending, with no such snapshot (missing, a file, a link, or `backups/` a link): every version opens it as `to`, so only code that opens the new format runs, and older code never opens files the migration may already have changed.
  - Committed: no format changes, and the version in `by` has had its good start: the loader writes it so in its start record, and never marks it bad for the tries before it.
  - A record that can't be read, that doesn't hold with the header, or whose snapshot is no folder name refuses the start (`HOME_MIGRATION_UNREADABLE`). The loader only reads it; the app writes it.
- **Nothing is checked or removed before the good start.** Older versions go, and the first check runs, only once this version's window has connected: its connection was sent its snapshot. While a migration is pending, or its record can't be read or doesn't hold, nothing under `<home>/app/` is removed, renamed away, renamed over or truncated, whenever it was made: no version, installer, download or unpack, at a start, a check, a download or an unpack. Every call that changes what is there goes through one module that asks that first (`src/updates/app-files.ts`: `removeInApp`, `renameInApp`, `writeNewInApp`, `openDownload`), and `tests/app-folder-changes.test.ts` reads the source to keep it so. Two calls are outside it, each named there: the loader's own start record, which counts a version's tries during a migration too, and tar writing into the unpacking folder its own step made. A step that would need to take something away stops there and says so in the log.
- **A test build reaches only a Matter that follows test builds** ([Test builds](#test-builds)).
- **Matter's site may say nothing for 30 seconds, never longer.** Past that the check or the download has failed, and what arrived stays to resume.
- **Two Matters connect on the same release.** Each says its version before any socket (`GET /computer`); a ticket is refused between two releases that differ (`COMPUTER_OUTDATED`), and where a development run is one of them their builds decide, as the door's check does.
- **Another computer's press takes nothing but two versions.** It restarts this computer only while it runs the release the press read (`from`), only while the session that asked is still paired and let in once the check ends (read again before every answer: one unpaired meanwhile gets Matter's own 404, and one let in no more as Remote access was turned off the 503, and neither anything of this computer's updates), and only into exactly the one it names (`to`) once this computer's own check has it ready to restart into, and its manifest may run here by the loader's rule, on this home as it is on disk (`Updates.restartsInto`). It never installs, downloads from or is told an address by the asker. The asker sends it only for its own release or the one ready to restart into there (`Computers.update`), and only at the person's press.
- **Restart, with other computers added, asks first which update too.** Its sheet says what happens before anything does: the release, this computer restarting last with the agents working on it, and each other computer in a line of what a press would meet there (`Computers.pressFor`, read once as the sheet opens), ticked where a press would work, which the person can untick (`UpdateAllSheet`, `src/renderer/UpdateAllSheet.tsx`). Update, once every line is read, sends the press to each ticked computer, once, with the two releases read; this computer restarts by itself once every press says it restarts, else when the person presses Restart now, which works at any moment. Nothing is stored to press again, and nothing is pressed by itself: a computer left out, off or away is updated from its row, as before. An installer release keeps Install, the person's own act on each computer, and its line says so; a development run on either side is never asked.

## Test builds

A maintainer's Matter may follow test builds: branch code signed with the release keys and published as each platform's `test.json`, beside `latest.json` (`.github/workflows/test-build.yml`, [releasing](../releasing.md#test-builds)). Everyone else's Matter never reads it and shows nothing of it.

- **Following is a file written by hand.** `<home>/test-builds.json` holding `{"follow": true}` (`src/home/test-builds.ts`). A file that can't be read is logged and read as off.
- **Each feed takes only its own channel.** A manifest's signed `channel` must be the feed's: none at `latest.json`, `"test"` at `test.json` (`manifestChannel`, `src/updates/manifest.ts`). Anything else is refused `UPDATE_UNTRUSTED`, so a test build never passes as Stable. The loader reads no channel: it is a signed field passed over.
- **The newer of the two is taken.** A check that follows reads `test.json` after `latest.json` and takes the newer, Stable when they are the same version. A missing `test.json` is quiet, and one that can't be reached or trusted is logged and passed over. While following, Stable's signed manifest counts as a good read of the feed, as the version running is often newer than it.
- **There is always a Stable version to go back to.** When the version before the one running is a test build, the newest Stable version before it stays too (`keepRecent`).
- **Leave test builds restarts into Stable.** Settings → About shows "Following test builds" or "Running a test build" only while one holds (`UpdatesView.testBuilds`), with **Leave test builds** in Matter's own window. It writes following off, marks every version on disk whose verified manifest is a test build's bad, the one running among them (`markBadInApp`, `src/updates/app-files.ts`), and restarts as Restart does. A test build left behind is never said to have not started. While a migration of the home holds it is refused, `TEST_BUILDS_NOT_LEFT`, and nothing restarts.

## Frozen from the first public release

A code update never changes the loader, so what the first public loader does every install from that day keeps doing. Everything it reads, and how it reads it, never changes shape or meaning. The Alpha also freezes the v1 migration restorer, because an install that falls back to the Alpha must be able to undo a newer version's unfinished migration. `tests/golden-vectors.test.ts` and `tests/fixtures/restore-snapshot-v1/` hold literal files that every gate and the restorer must read forever.

| What | Held by |
| --- | --- |
| The boot entry, the app's `main` | `src/shell/boot.ts`, built as `dist/desktop/boot.cjs` (`package.json`'s `main`) |
| The home's root: `MATTER_HOME` when it is set and not empty, otherwise `~/.matter` for a packaged app and `~/.matter-dev` for one that isn't, resolved to an absolute path | `matterHome`, `src/home/home-path.ts` |
| The app's own version: the packaged app's `package.json` `version` (which `pnpm package` stamps), compared part by part as numbers with the downloaded versions | `ownVersion`, `src/updates/choose.ts`; `compareVersions`, `src/sdk/date-version.ts` |
| The downloaded entry file the loader runs: `<home>/app/<version>/code/dist/desktop/main.cjs`; a version without it is no candidate | `entryOf`, `src/updates/app-folder.ts`; `placedIn`, `src/updates/choose.ts` |
| The layout of `<home>/app/`: `<version>/` holding `code/`, `latest.json` written last, and `start.json`, and `installer-<version>/` | `src/updates/app-folder.ts` |
| `start.json`, read strictly: `{"state":"trying","tries":n}` (n from 1), `{"state":"good"}` or `{"state":"bad"}`, and nothing else; one with any other key, or that can't be read, is unreadable, and that version is never run and never taken for a failure | `startSchema`, `readStart`, `src/updates/app-folder.ts` |
| What the loader hands the code it runs, at `Symbol.for("matter.loader")`: `root`, `version`, `electron`, `loaderVersion`, `updates`, `trying`, `verify(text)`, `started()` (true once the good start is written and flushed, or no try was counted; the start's watch hears it only then, so a mark that failed can land at a later call; on Windows, and on a file system that can't flush a folder, as tmpfs and some FUSE and overlay mounts answer `EINVAL`, `ENOTSUP` or `EOPNOTSUPP`, the file is flushed but its folder isn't, so the rename's durability there is that system's) and `failed()` | `Loader`, `src/updates/loader.ts`; `flushFolder`, `src/updates/app-folder.ts` |
| The signed fields of `latest.json` and their bounds: `version` a `yyyy.mm.dd.hh`; `platform` 1 to 64 characters, compared exactly; `electron`, `minLoader`, `homeFormat` and `minHomeFormat` whole numbers 1 to 10,000, `minHomeFormat` at most `homeFormat`; `archive`'s `url` (an http or https URL as the URL parser reads it, the space around it and tabs and line breaks in it dropped, `urlSchema`, `src/sdk/url-schema.ts`), `size` (a whole number from 1 to `Number.MAX_SAFE_INTEGER`: Matter downloads at most 2 GiB, `DOWNLOAD_MAX_BYTES`, and a larger file is still read, its release offered as its installer or the download page) and `sha256` (64 lowercase hex). The whole document is at most 16 KiB. Any other field is signed and passed over | `manifestSchema`, `releaseFileSchema`, `MANIFEST_MAX_BYTES`, `src/updates/manifest.ts` |
| What signatures are over: the `matter latest.json\n` prefix and canonical JSON (every object's keys sorted, `JSON.stringify` of the rest; a property whose value is `undefined` left out and an `undefined` in an array written `null`, which only a document signed from code can hold) of every field but `signatures`. A name given twice is read as `JSON.parse` reads it, the last, and that is what is verified | `canonical`, `src/signatures.ts`; `SIGNED_AS`, `src/updates/manifest.ts` |
| Ed25519, and the `signatures` map: 1 to 8 entries by key ID, each a 64-byte signature in padded standard base64; one known ID verifying trusts it, a known ID that doesn't refuses it whole, an unknown ID is passed over whatever it holds; a single `signature` is no signature | `verifyDocument`, `src/signatures.ts`; `verifyManifest`, `src/updates/manifest.ts` |
| The manifest and Matter's own marketplace listing share that one canonical form and that one signature rule, each under its own prefix (`matter latest.json\n`, `matter marketplace listing\n`) and its own keys (`RELEASE_KEYS`, `LISTING_KEYS`): a signature on one is never one on the other | `signDocument`, `verifyDocument`, `src/signatures.ts`; `LISTING_SIGNED_AS`, `src/sdk/marketplace-site.ts` |
| The two Alpha public keys, `release-1` and `backup-1`, in every Alpha loader | `RELEASE_KEYS`, `src/updates/release-keys.ts` |
| The eligibility rule, its order of reasons (platform, the home, Electron, loader), and the format each version opens a home as | `unfit` and `formatFor`, `src/updates/eligible.ts` |
| The pick: the newest eligible download newer than the app's own, then the app's own, then the newest eligible older download; the two-failed-starts rule (`FAILED_STARTS`, 2) | `pick`, `src/updates/pick.ts`; `startWatch`, `src/updates/start-watch.ts` |
| The header of `home.json`, `{"format": n}`, other keys left unread; the public floor, format 7, below which a home is from before the public release, and whose words give that floor rather than a build's range, on purpose, as no Matter at all opens such a home; a nonempty folder without it, never stamped | `readHeader`, `FIRST_PUBLIC_HOME_FORMAT`, `src/home/home-format.ts` |
| The stamp: a new home (a missing or empty folder, or one holding only `home.json.<id>.new` stamps under way) gets `home.json` first, written beside it and linked in, the first stamp of two standing; a drive that can't link is refused | `stampHome`, `src/home/home-format.ts` |
| What the loader reads of `migrating.json`: `from`, `to`, `by` (a `yyyy.mm.dd.hh`), `phase`, and `snapshot`, other keys left unread. `phase` is `"migrating"` or `"committed"`: any other refuses the start, so a third can never be added, which is accepted because a loader that can't tell what a phase means must not guess which code may open the home. `from` is below `to`; the header is at `from` or `to` while pending, at `to` once committed | `readMigrating`, `src/home/migrating.ts`; `readHomeAt`, `src/updates/eligible.ts` |
| The snapshot's place and name: one name of 1 to 255 characters, not `.` or `..`, with no `/`, `\` or NUL, a real folder directly inside a real `<home>/backups/`, neither a link. Pending with it there, every version but `by` opens the home as `from`; with it not there, every version opens it as `to` | `snapshotThere`, `src/home/migrating.ts`; `readHomeAt` |
| A committed record: when the folder of the version in `by` holds a manifest that verifies for it, that version's `trying` start record is promoted to `good` (one already good, bad or unreadable stays as it is), and the app removes the record only after `started()` answers true | `pick`, `choose`, `src/updates/`; `Loader.started` |
| The refusal box's actions: Get Matter beside Quit only for a home no code here opens (`HOME_FORMAT_MISMATCH`), a migration record it can't read (`HOME_MIGRATION_UNREADABLE`) or a restore that can't be done (`HOME_RESTORE_FAILED`), Quit alone otherwise; exact refusal wording is not frozen | `refusalBox`, `src/shell/refusal.ts`; the refusal codes in `src/home/home-format.ts`, `src/home/migrating.ts`, `src/home/restore.ts`, `src/updates/choose.ts` |
| The download page's address, `https://mattermanipulation.com/#get`, which Get Matter opens, with `?home=<format>&opens=<min>-<max>` in its fragment for a home whose format no code here opens (and the download page alone for a missing backup, unreadable migration record or failed restore) | `downloadPage`, `MATTER_SITE`, `src/updates/site.ts`; `refusalBox` |
| That the download page keeps the previous release's installer beside the latest | the site (`site/src/pages/index.astro`, `#get`): not built yet |
| `restore.json` v1 inside `<home>/backups/<snapshot>/`: `version: 1`; `homeJson` (`base64` canonical padded base64 of the original `home.json` raw bytes, at most 64 KiB, and `mode & 0o777`); `roots` of non-overlapping home-relative paths, each one of `absent`, `file` (`sha256`, `size`, `mode & 0o777`), or `directory` (`mode & 0o777`, `directories: [{ path, mode }]` including empty folders, `files: [{ path, sha256, size, mode }]`); flat `blobs/<sha256>` payloads; no times, owners or attributes; unknown top-level keys ignored, nested fields strict, unknown version or kind refused | `src/home/restore.ts`; golden fixture `tests/fixtures/restore-snapshot-v1/` (`tests/golden-vectors.test.ts`) |
| Path and reserved-name rules, enforced identically on every platform: relative `/`-separated paths with no empty, `.` or `..` segments, no backslashes, control characters, Windows-illegal characters, trailing spaces or dots, or Windows reserved device names; no two entries equal after NFC and Unicode case-folding; reserved top-level names never a root or ancestor (`home.json`, `migrating.json`, `home.lock`, `backups/`, `app/`, `processes.json`, `logs/`, `electron/`, `cache/`) | `validateRelativePath`, `foldSegment`, `RESERVED_ROOTS`, `src/home/restore.ts` |
| The home restorer in `Home.layer`, before the exact-format check and before any store opens: read-only pre-check refusing without touching the disk; `home.lock` acquired and re-read under it; earlier recorded processes reaped through `processRecords` (a zero-length `processes.json` reads as no records; a non-empty unreadable one or any live process refuses restore); whole inventory, original `home.json`, live ancestors and every blob validated before any live write; absent roots removed first; abandoned temporary siblings swept before staging replacements; present roots restored in place by hash through synced temporary siblings in the same folder without following or keeping links (and same-entry root spelling put back on case-insensitive volumes); every restored file flushed after its final mode change and every folder of every root, bottom-up with its containing folders, flushed whether or not this run rewrote it; original `home.json` written durably last; `migrating.json` removed durably after that; snapshot never modified or consumed; repeatable after any crash or full disk. Only a server started by the shell under a loader restores (`ServerStart.shell` is a private boolean, not frozen; `HOME_MIGRATION_PENDING` for any other owner; `HOME_RESTORE_FAILED` when evidence is missing or invalid). A committed record never triggers a restore | `restoreHome`, `validateSnapshot`, `src/home/restore.ts`; `Home.layer`, `src/home/home.ts`; `claimHome`, `src/home/home-format.ts` |
| `processes.json`, read strictly (`onExcessProperty: "error"`) by both startup and the Alpha's restorer (`processRecords`) before restoring: JSON array of `{ pid, started, ends }` where `pid` is an integer `>= 2`, `started` is a non-empty platform-specific string (Linux: `<boot_id>:<tick>` from `/proc/sys/kernel/random/boot_id` and `/proc/<pid>/stat`; macOS: UTC `ps -o lstart=` in the `C` locale, `DDD MMM dd HH:MM:SS YYYY`; Windows: decimal 64-bit `FILETIME` from `GetProcessTimes`), and `ends` is `"process"`, `"group"`, or `"session"`. A zero-length file is read as no records (only an unflushed write cut short by a power cut leaves one, and a power cut already ended every recorded process); any non-empty file that does not parse refuses startup and restore | `recordsSchema`, `processRecords`, `src/home/processes.ts`; `restoreHome`, `src/home/restore.ts`; `tests/fixtures/home-format-7/processes.json` |
| Format 7's sparse preference defaults (`view-preferences.json` and `agent-preferences.json` drop any value equal to its default except `toolCalls`, so an absent key means format 7's default): `view-preferences.json` — `notify: "notification"`, `timeFormat: "system"`, `send: "enter"`, `toolCalls: "showAll"` (or `"zen"` when absent and `person.codes === false`), `wrapCode: false`, `shortcuts: []`; `agent-preferences.json` — `agentChoices: []`, `resume: true`, `fallback: "wait"`, `quickAnswers: undefined`, `favourites: []`. Rule: a later version that changes any default must first write the old default into homes that have no value for that key | `DEFAULT_PREFERENCES`, `toolCallsShown`, `sparsePreferences`, `src/sdk/preferences.ts`; pinned in `tests/golden-vectors.test.ts` |

`LOADER_VERSION` (`src/updates/eligible.ts`) is the loader's own version: a new app may raise it, and it rises with every change to the trusted keys ([releasing](../releasing.md#the-release-keys)). The shell's restoring notice wording and private server-to-shell `{ type: "restoring" }` message ([lifecycle](lifecycle.md)) are not frozen.

The Alpha ships only this reading and restoring half, with no migration writer in production code. The snapshot maker, scoped root handle, migration registry and chain resolver, post-migration verification, commit gate, migrating notice and snapshot retention belong to the newer version that introduces a format change and are frozen by nothing in the Alpha. Any future migrating version writing a v1 snapshot must follow this contract:

- **Scope and chain:** before `"committed"` is durable on disk, modify nothing an older version reads outside the roots declared in its snapshot; write one snapshot, one pending `migrating.json` and one final `home.json` format bump across a multi-step chain; start quarks only after `"committed"` is durable; and migrate only when started by Matter's shell under a loader.
- **Process ledger:** a migrating version writes `processes.json` in the format-7 shape (`[{ pid, started, ends }]` with `"process" | "group" | "session"`) until `"committed"` is durable on disk, because the Alpha's restorer reads it strictly after a failed migration.
- **Scratch and browser-kept folders:** `cache/` (Node's compile cache, which the shell points every server process at, and copies of quark sources Matter fetches again when they are gone) is scratch, rebuilt on demand. `electron/` is **not** scratch: it holds the person's data kept by Chromium's browser storage for this home (window areas, drafts, the outbox of waiting messages, and waiting files), never migrated by a home migration and never declared as a root. Every start writes both, and the restorer leaves both as it finds them. Both are reserved names: the restoring server writes its own compile cache under `cache/` while it restores.
- **Publication order:** write and flush the complete snapshot (`blobs/*`, `restore.json`, and their folders), then publish and flush `migrating.json`, then make the first live change. The pending `migrating.json`, the raised `home.json` and the committed `migrating.json` are each published whole: written and flushed as a sibling file in the home, renamed into place, and the home's folder flushed. A `home.json` truncated and rewritten in place leaves, if the writer dies midway, a home every version refuses as unreadable, with a valid pending record and snapshot beside it.
- **Paths inside a directory root:** `roots[].path` is relative to the home; `directories[].path` and `files[].path` are relative to their own directory root, never to the home (under the root `settings`, the file `settings/stored.json` is listed as `stored.json`; listed as `settings/stored.json` it is restored at `settings/settings/stored.json`).
- **Moves and directory roots:** declare a move as the whole source directory plus the first originally absent ancestor of the destination (declaring only one file inside an absent directory would recreate its parent as `0700` instead of its original mode). A directory root's inventory must be complete (every descendant listed), and every directory whose mode matters must appear in `directories`; implicit ancestors are restored as `0700`.
- **Modes, times, casing, links and SQLite:** modes (`mode & 0o777`) are restored on POSIX only and no times, owners or attributes are kept; a migration never renames by case alone; a tree holding a link (symlink, junction, FIFO, socket or device) is outside v1 and the writer must refuse before changing anything; and a SQLite database is captured as its whole quiescent file family together (main file with `-wal` and `-shm` if present, with no open writer).
- **Encoding and durability:** `homeJson.base64` must be canonical padded base64 of at most 64 KiB; nested fields in `restore.json` are strict while unknown top-level keys are ignored. On a file system that cannot flush a folder (Windows, or mounts answering `EINVAL`, `ENOTSUP` or `EOPNOTSUPP`), the power-cut guarantee for directory entries is the file system's.

## Why it is shaped this way

- **One press per other computer, before the socket, and one sheet for all at Restart.** A release closes the socket between two computers, so the version and the press travel on routes beside the ticket's, read tolerantly for good: they are the first words two Matters of different releases say. Restart sends the same press to the computers the person ticks, and this computer restarts last, as T3 Code's "Update everything" restarts its own app last, so the person stays in control. Turned down: a screenless loader and carrying a release between computers, since every computer Matter runs on has a screen, and updating without a press. ([decision](../decisions.md#restart-updates-the-other-computers-the-person-ticks))
- **Eligibility, not equality.** A version says what it needs (platform, Electron, loader, the home formats it opens) and every gate asks one rule of it against the home as it is on disk, so a release can need a newer app, or open an older home, without a loader that shipped deciding differently. Cost: the rule and the signed fields can never change.
- **Two release keys, either trusted, and rotation by installer.** A lost or leaked key is replaced by a release signed by a key installed loaders still trust and carrying the new set, which reaches them as an installer, since `minLoader` rises with the set. Turned down: a signed rotation document the loader fetches and remembers, which adds state and a fetch to code that can never be fixed.
- **A small loader, with Matter's code downloaded on top.** Matter has no code signing yet, so the installed app stays a shell: an update on the same Electron needs no new app, and a failed update can fall back while the home format is unchanged. Turned down: replacing the app on each update. Cost: a release that needs another Electron comes as an installer. ([decision](../decisions.md#matter-downloads-its-code-on-top-of-the-installed-app))

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| Leave test builds while a migration of the home holds | A notice: "Matter couldn't leave test builds" | Turns following off, marks nothing and doesn't restart; the person presses it again once the migration has committed |
| A new version doesn't start, twice | Settings → About, under Version: "Matter X didn't start, so you're on the previous version" | Marks it bad and runs the version before if that one opens the home as it is |
| No check has read the feed and trusted it for a week (offline, or a change of release keys this install slept through) | Settings → About and the mark's menu: "Matter hasn't been able to check for updates for a week", with Open download page | Keeps running and checking. The week counts from the last check that read and trusted the feed, one whose release is no older than the version running, kept in `<home>/update-feed.json`, or this home's first check (`FEED_QUIET_MS`, `check.ts`). A record of it that can't be read says the notice at once, and the next good check writes it anew |
| The site stops sending partway through a download | Settings → About, under Version: "Matter X couldn't be downloaded", with Check for updates beside it | Gives up after 30 s without a byte, keeps what arrived, and resumes from it at the next check: an hour later, or at once when the person presses Check for updates |
| The other computer can't take the press | Its row, in place of Update: why, and what to do at that computer (it takes no updates, it's too old to be asked, the release needs a new app there, its disk is full, the release didn't start there) | Shows no button that can't work |
| That computer refuses the press | Its row: "Still on X", with why (nothing ready to update to, or the release would refuse its home, said before anything stopped) | Nothing stopped there; the row reads again as it stands after five minutes |
| No answer comes, or it doesn't come back, or the release didn't start there | Its row: "Updating…" for five minutes, then as it stands (Not reachable, or what stops a press there now) | Tries it again on the reach's own pace; never guesses a refusal or a restart |

## An install from before the public release

An app installed before the public release keeps its own loader, which checks `latest.json`'s single `signature` against the pre-release key. Every manifest the public release signs has `signatures` instead, by other keys, so that loader refuses it (`UPDATE_UNTRUSTED`) before downloading anything, and the install stays on the version it has. Its person installs the public release's app, which brings the new loader, and opens it on a new home: the old one is refused unchanged as from before the public release.

1. Quit Matter.
2. Move the old home aside and keep it: `~/.matter` on macOS and Linux, `%USERPROFILE%\.matter` on Windows, or the folder selected by `MATTER_HOME`.
3. Install the public release's app.
4. Open it on an empty home.

What the update rehearsal proves on each system, and what it doesn't, is in [Releasing Matter](../releasing.md#the-first-releases-update-and-restore).

## Reference

<details>
<summary><b>More rules a change must keep</b></summary>

- **A code update never changes the loader** (`src/shell/boot.ts`): only a new app does. Only it carries the release keys (`release-keys.ts`).
- **The bytes unpacked are the bytes checked:** the archive's size and sha256, then the same open file unpacked (`src/updates/updates.ts`).
- **A version that stops before its good start twice is marked bad** (`FAILED_STARTS`, `pick.ts`). A quit the person or the system asked for doesn't count (`start-watch.ts`).
- **A manifest's files must be at exactly the URL a release writes** (`releaseUrl`, `site.ts`), binding them to this platform and version.
- **Install opens exactly the installer the person saw** (`Updates.take`).

</details>

<details>
<summary><b>More of why it is shaped this way</b></summary>

- **The keys live only in the loader,** so a downloaded version can't change which keys the next is checked with. Cost: a new key reaches people only with a new app. ([decision](../decisions.md#the-release-key-lives-only-in-the-loader)) The server asks the loader through the desk, so a server with no desk (a terminal start, later) checks no update: it never holds the key. ([decision](../decisions.md#the-server-starts-from-data-alone))
- **Updates are one service, and quit is the end of its scope.** The hourly check runs on the pace quarks use (`Poller`), on the clock tests drive. Ending the scope stops a download where it is, and an unpack too: it writes to a folder of its own, so a cut one leaves only that folder, which the next start removes, and the download it unpacked stays to unpack at the next check. Only its move into place is one step. ([decision](../decisions.md#a-quit-cuts-an-unpack-and-a-launch-during-a-quit-opens-matter-after-it)) Turned down: a loop main paced with a second timer and an abort signal passed by hand. Cost: checks begin only when main says Matter started well. ([decision](../decisions.md#matters-updates-are-one-service-whose-scope-is-their-life))
- **A silent site fails the download instead of holding it.** Before, a server that stopped sending held the check for good, and no later check could start. Turned down: a deadline on the whole download, which a slow connection would hit. Cost: a connection that pauses for 30 s loses that try, and the next one resumes. ([decision](../decisions.md#a-download-fails-after-30-seconds-of-silence))
- **A new Electron installs with one button.** Matter checks the installer like code and opens it as it quits. Turned down: a helper that outlived Matter swapping the app. Cost: on a Mac the person drags the app into Applications, and Linux keeps the download page. ([decision](../decisions.md#a-new-electron-comes-as-an-installer-matter-opens))

</details>

<details>
<summary><b>More ways it fails</b></summary>

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| No code here opens the home's format | "Matter couldn't start": why, the home named, its format and the formats this Matter opens, and Get Matter, which opens the download page with those in its fragment (`#get?home=9&opens=7-7`), beside Quit (`refusalBox`, `src/shell/refusal.ts`). Get Matter shows only where a newer Matter could help: here, for a migration record this loader can't read, and for a failed restore (`HOME_RESTORE_FAILED`); every other refusal offers Quit alone | Refuses before writing to the home. Never guesses, converts or deletes |
| A release no longer opens this home's format, which is older than it opens | Settings → About, the mark's menu and the agent's words: "Matter X is out, but this Matter can't update to it by itself", with Open download page (`outOfReach`) | Downloads nothing of it and offers no installer, as no app of it would open this home |
| A release can't open this home because the home is newer, or the home can't be read | Nothing | Downloads nothing of it, offers no installer, and logs why |
| A manifest or archive doesn't check | Nothing | Ignores the manifest and logs why. Removes a downloaded archive it can't trust |
| The site doesn't answer the check for 30 s | Settings → About, under Version: "Matter couldn't reach its site" | Logs it. The next check tries again. |
| The installer can't be read as Install opens it | "Matter couldn't open the new version's installer" | Refuses it (`UPDATE_UNTRUSTED`), removes it, opens Matter again. The next check downloads it again. |
| The disk is full | Settings → About says so under Version (`noSpace`) | Logs it. The next check tries again. |
| A newer installer arrived after the person saw one | `UPDATE_CHANGED`: "Choose it again." | Opens nothing |

</details>

<details>
<summary><b>The loader at startup</b></summary>

Before Electron is ready, and all at once, `src/shell/boot.ts` checks the home before any write, then takes its single-instance lock, so a second launch hands over before anything is counted or marked. It then picks a version (`choose`, `src/updates/choose.ts`) and runs its `dist/desktop/main.cjs`, handing it the `Loader` (`src/updates/loader.ts`): the root main uses, the version, the Electron major, the loader's own version, whether it takes updates, whether this start is a try (`trying`), the signature check (`verify`), and `started` and `failed`. `started` answers whether the good start is on disk (the start record is written and flushed before it says true), so a migration's record that waits on it is removed only after a durable `good`. The shell keeps the checks and hands the server only the data (`ServerStart.loader`). Only a packaged app switches. A development run and `electron .` run the checkout they were started from.

A version counts its starts in `start.json` until main reports its good start: its window loaded, its quarks loading. The loader runs a version before it can report anything. A start that stops before its good start opens Matter again (`relaunch`). The next pick finds `FAILED_STARTS` (2) tries, marks the version bad and picks the one before (`pick.ts`). Electron's `process.exit` and `app.exit` are wrapped, since they end with no event. A crash opens nothing, and the next open counts it. A quit asked for (`before-quit`, or a window's `session-end` at a Windows logout) doesn't count and opens nothing. Matter's own failed start counts however it then quits, but for a home another Matter holds (`HOME_IN_USE`: a server from a terminal, or the last Matter still stopping), which says nothing of the version and spends no try. A start record that can't be read is never taken for a failure.

</details>

<details id="home-formats-at-an-update">
<summary><b>Home formats at an update</b></summary>

A version opens the homes from its `minHomeFormat` to its `homeFormat`, and the loader reads the home's format from `home.json` on disk, never from its own constant. The first public release writes format 7, which is the public floor for good (`FIRST_PUBLIC_HOME_FORMAT`): an older home is refused unchanged as from before the public release, and a nonempty folder without `home.json` as that, and the refusal tells the person how to start new by moving it aside. The loader never converts a home. The format is on [The home](home.md).

</details>

<details>
<summary><b>Checking and downloading</b></summary>

`Updates` (`src/updates/updates.ts`) is a service in main. It holds where updates stand and gives it as a view. Once main says Matter started well (`startedWell`), it removes older versions and checks any installer on disk, once. From then a check (`src/updates/check.ts`) runs an hour after each one ends (`CHECK_EVERY_MS`, on `Poller`), and when the person presses **Check for updates** (`matter.updates.check`, `Updates.checkNow`), the action at the end of the update's row while Matter takes updates and has no version ready: with one ready, the row is its Restart's alone, which runs the newest on disk, and a newer one is found by the next check, hourly or after the restart. Each check says "Checking for updates…" from its start, so the last one's answer never stands while it runs, and one that ends having said nothing new (no desk to ask, or cut by a quit) leaves what was said before it. A check asked for while one runs joins it, so a press is never a second check, and the next comes an hour after the one pressed ends: a press is never a faster pace. A press says "Checking for updates…" once its wait has lasted (`useShownWait`), and what the check finds, a download, in its place as it comes; it ends on what the row says, and after a failure the same press tries again.

```mermaid
flowchart LR
    S[Started well] --> H[Older versions go]
    H --> C[Check]
    C -->|nothing newer| W[Wait an hour]
    C -->|newer| D[Download]
    D -->|whole| U[Check whole, unpack, place]
    D -->|30 s of silence| F[Failed: the part stays]
    U --> W
    F --> W
    W --> C
```

A check reads `<site>/updates/<platform>/latest.json`, then the archive it names. The archive downloads in the background to `<home>/app/<version>.partial` and resumes from there (`src/updates/download.ts`). It is checked whole against the verified manifest's size and sha256, then unpacked from the same open file to a folder of its own, and moved into place whole with its manifest.

The site may say nothing for 30 seconds (`STALL_MS`), before its answer and between a body's bytes. Past that the read has failed.

Quit ends the service's scope. That stops a download, which resumes next time, and an unpack, which the next check does again from the download kept: it first reads the release's manifest from Matter's site again, so offline it waits until the site answers, and then asks it for none of the archive; it marks nothing failed, so a quit never holds Matter for its update. A launch while Matter quits opens Matter again once the quit has ended ([the quit](lifecycle.md)). A version on disk ready to run is read once Matter has started well, when the desk is there to ask the loader, and stays ready whatever later checks find. It is offered as **Restart** unless a newer installer is ready, which is offered as **Install** instead (`readyNow`).

Each time the loader picks, it checks the version's signed `latest.json` again, never the placed files: those were checked as one archive before they were unpacked (`choose.ts`). A check downloads only a release whose `platform` is this one, nothing of one that can't open this home, and nothing older than a version ready or an installer kept, so a site serving an older signed release again never replaces a newer one. A downloaded version whose code isn't all there (no `code/dist/desktop/main.cjs`) is never picked, no try of it is counted, and it is never offered as ready nor restarted into: the loader's pick, what is ready and the restart gate ask one check (`codeComplete`, `src/updates/app-folder.ts`). After a good start, the versions older than the one running go, but the one before it, and nothing while a migration of the home holds.

</details>

<details>
<summary><b>Versions and releases</b></summary>

Matter's version is the UTC date and hour its build was made, `yyyy.mm.dd.hh`, compared part by part as numbers, as the kit's is (`src/sdk/date-version.ts`). `pnpm package` stamps it into the app's `package.json`, or `MATTER_VERSION` when given, so a build made after a release is newer than it. A development run is never packaged, so it carries the hour it started, as `pnpm dev` built it then (`ownVersion`, `src/updates/choose.ts`): Settings → About shows it, and Matter's endpoint names itself by the running version to every agent that connects.

`pnpm release` packs and signs each built platform's code folder at its stamp and uploads it beside the downloads, with the platform's installer. The site's Worker serves them at `/updates/`. A version's files never change, so a key already there with other bytes is refused. `pnpm release:key` makes a key pair under a key ID ([the release keys](../releasing.md#the-release-keys)).

</details>

<details>
<summary><b>Updating another computer</b></summary>

Each computer says who it is to a paired device before any socket, `GET /computer`: `{ id, name, build, version, release, platform }`, the version Settings → About shows, whether it is a release's (`Updates.release`: a development run's or a checkout's is the hour it started) and its system. A reader ignores a field it doesn't know and takes a missing one as a Matter from before it was said, which is older than any that says one (`decodeSaid`, `src/server/computers.ts`). A ticket is bought only between two Matters that `sameMatter` lets connect.

A row that stands outdated asks its server which side is older (`matter.computers.behind`, `Computers.behind`): neither, where a development run is one of them; this computer, whose row opens Settings → About at its version; or the other, whose `GET /computer/update` says what its Settings shows of its updates and how many of its agents are working (`RemoteUpdate`, `src/server/remote-update.ts`), from which the row reads what a press would meet (`pressOf`). One that says no release is too old to be asked; one that says its release has the route, so a 404 there is a gateway's in front of it (not reachable) unless it carries Matter's own word that this computer isn't paired (unpaired, in the agent's read too). A read that fails, as the row stands outdated or as Update reads again, drops what the last one said, so no Update is offered from it, and that word is the row's standing at once (`behindFailed`). The words are `standingWords`' (`src/contract/computers.ts`): its row, its windows' away line, home's line and Matter's agent read them alike.

Update reads it again, then asks with the agents working there, each helper working or asking there for another computer's agent among them (`workingOf`) ("studio restarts into Matter 2026.11.21.01, and what runs there stops. 3 agents are working on it now.", `updateAsk`; the first sentence always, as an agent may start between the read and the yes), Cancel first. A yes posts `{ from, to }` to `POST /computer/update` (`Computers.update`): that computer refuses `changed` while it runs another release than `from`; else it checks now (`Updates.checkNow`, which may download the release first) and restarts only when `restartsInto(to)` holds, answering `{ restarts: true }` before it does, or why not (`notReady`, `otherFormat`) with what it says of its updates. While it restarts its `GET /computer` answers 503, which the asker reads as not reachable and tries again on its own backoff, so it connects again soon after the release is up. The press waits for an answer at most five minutes (`UPDATING_MS`); none by then, or a gateway's 404, 502, 503 or 504 in front of it, is its own outcome (`unanswered`): whether it restarts is unknown, and nothing presses again by itself. A press stands asked, accepted or refused (`Pressed`, `src/renderer/shell/computers.ts`): connected beats everything ("Updated"); "Still on X" comes only from that computer's own refusal; asked or accepted reads "Updating…" whatever the reach says meanwhile, a download there outlasting its minute's retry included; after the five minutes the row reads as the computer stands (`rowStanding`). A restart is taken once: a second press while it restarts answers as the first.

Restart, where other computers are added and the update ready is a restart, opens one sheet first (`asksFirst`, `UpdateAllSheet`): "Update to Matter <release>" and "This computer restarts last, and what runs here stops.", with its agents working now as its server counts them for another computer (`matter.computers.working`, `RemoteUpdate.said`), then a line for each other computer, never naming the release again: "Checking" with Matter's dots while its read is out; ticked, "Updates and restarts, and what runs there stops." with the agents working there when any (`whatStops`, the words of the row's own question); or, not tickable, what stops a press there ("Already up to date.", "Not connected.", "Off here.", "A development run: nothing to update from here.", "It needs a new app there: install it at that computer.", and the row's other reasons). Update is off until every line is read, and fixes the choice: each ticked computer gets the press (`Computers.update` takes the release ready here as `to` as well as this one's), and an unticked one says "Not asked: update it from its row.". From then each line says "Updating…", "Still on X." with why, "No answer: update it from its row if it didn't." or why it couldn't be asked, and the buttons are Close and Restart now, which restarts this computer at any moment. Once every press says its computer restarts, this computer restarts by itself; any other end stays on the sheet until the person presses Restart now. A restart refused here (the update shown is no longer the one ready) says "This computer didn't restart:" with why, in place, with Close. The other computer runs a press in a fiber of its own, not the request's, so one whose asker restarts or goes after the press arrived still checks and restarts there while its session is paired; an answer that never comes reads as no answer, never as done.

A page that isn't a computer's own window (a phone, a paired browser, another computer's window showing its Settings) offers that computer's **Restart** in Settings → About too, where the update ready there is a restart. A press asks at once with Update's line under "Restart Matter on studio?" (`restartAsk`), Cancel first, and the agents working there join its words once read (`matter.updates.working`, the count `RemoteUpdate.said` gives), so a slow connection never leaves the press unanswered; a yes asks that computer `matter.updates.restart` with the one version shown, which restarts only while `restartsInto` holds for it and never installs (`useRestartThere`, `src/renderer/Updates.tsx`). The row says "Matter is restarting…" until that computer says that version isn't ready any more, as it does once back on it; a refusal gives the button back and says why. An install there stays the computer's own act ("Update from Matter on studio."), and the mark's menu on such a page still says so for a restart too.

An agent reads where this computer's update stands, in Settings → General's words, in `matter_computers`' `updates`, in every mode. Checking now is the person's alone for now: `matter_computers` is a read, which every mode allows by its name, so it takes nothing that acts.

`matter_computer_update` is the same press for an agent, on the person's card with the same words, carrying the two releases its card read: one that changed meanwhile is updated nowhere (`COMPUTER_UPDATE_CHANGED`). A refusal is `COMPUTER_UPDATE_REFUSED`, in the row's words, and no answer `COMPUTER_UPDATE_UNANSWERED`, which points at `matter_computers`.

</details>

<details>
<summary><b>A version built for another Electron or a newer loader</b></summary>

A version whose `electron` isn't this app's, or whose `minLoader` is above this loader's, is offered as its platform's installer when it opens this home, checked again by the same rule when Matter starts with it on disk, once its download is whole and before it is offered, and when Install takes it (`installerOpensHome`): one the home has moved past stays on disk unoffered, and Install refuses it (`UPDATE_OTHER_HOME`) and offers it no more, `latest.json`'s `app` (`src/updates/installer.ts`): a disk image on a Mac, the NSIS installer on Windows. Linux takes none and keeps the download page (`INSTALLER_EXTENSIONS`, `site.ts`). `app` stays out of the loader's schema, which every app built with it keeps, and is read from the text the loader verified.

The installer downloads as an archive does, is checked, and moves into `<home>/app/installer-<version>/` with the signed `latest.json` written beside it last. After a restart both are checked again before Install shows. The greatest installer kept stays.

**Restart** starts Matter again, and the loader runs the newest checked version on disk, as quitting and opening it would. A newer signed version than the one shown is fine. **Install** pins the exact installer the person saw (`Updates.take`), refused when it isn't the one ready. No check replaces or removes it once taken.

Quit and Apply share one way out (`quitOwner`, `src/shell/end-matter.ts`). The first quit hides Matter's windows, then asks the server to stop and waits for its process to exit, then disposes the shell, with the handoff as it stood then ([the quit](lifecycle.md)). Once it began Apply does nothing. Install hands the shell the file with the size and sha256 it was reviewed with, as data (`Handoff`, `src/contract/desk.ts`). After both have stopped, the shell checks the file against them once more (`checkToOpen`) and hands it to the system with `shell.openPath`, so nothing of Matter's outlives it. The installer is opened only when the server's process exited by itself, its stop settled in order (exit 0). A server that exited at its own bound, or whose group a Quit asked again after ten seconds ended, may have left a process running: the installer isn't opened, and Matter's log says so and why. One that changed isn't opened: the person is told, in the box a failed start uses, and once they answer it Matter opens again, and that start removes the installer, as it does any that doesn't check; a Quit asked again after ten seconds ends Matter with the box unanswered. Windows' one-click installer installs and reopens Matter on its own. On a Mac the person drags the new app into Applications.

On Windows, main holds a named mutex (`src/shell/running-mark.ts`). The installer waits on it for up to 10 s (`scripts/installer.nsh`). If main is still running, the person may close it; that also closes processes under the installation folder. Otherwise an outside agent’s bridge, Matter.exe run as Node, can stay open and reconnect after installation. The home is trusted against the person's own account, as the loader already trusts it.

</details>
