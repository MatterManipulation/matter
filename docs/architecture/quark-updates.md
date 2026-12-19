# Quark updates and marketplaces

Matter checks each installed Git [quark](../glossary.md#quark) against its [marketplace](../glossary.md#marketplace) or repository and offers updates for review. Matter's official marketplace is a signed HTTPS listing that pins each quark to a reviewed commit—no Git required. Reviews display the version, permissions, and diff; nothing runs before the person accepts, and accepting builds only the exact commit reviewed.

```mermaid
sequenceDiagram
    participant Q as The quarks repository
    participant S as Matter's site
    participant I as Matter's installer
    participant P as The person
    Q->>Q: a pin moved, reviewed, merged
    Q->>S: each pinned commit's archive, once
    Q->>S: then the signed listing
    I->>S: the listing: one request, no archive
    Note over I: checks its signature,<br/>compares each pin with what is installed
    I-->>P: an update, on Matter's mark
    P->>I: Update…
    I->>S: that commit's archive
    Note over I: its size, sha256 and tree<br/>must be the pin's
    I-->>P: the review: version, permissions, diff
    P->>I: accepts
    Note over I: builds the reviewed commit,<br/>keeps its files
```

## Rules

- **One transport rule (`via`).** Every canonical Matter repository on GitHub routes through Matter's signed site transport; every other URL routes through Git. Non-canonical spellings of Matter repos (missing `.git`, altered case/scheme, `git@`) are refused (`MARKETPLACE_OFFICIAL_URL`), option-like Git URLs are refused before spawning (`GIT_URL_REFUSED`), and unlisted Matter repos install from nowhere (`SITE_REPOSITORY_UNKNOWN`).
- **Official branch installs require local opt-in.** Only when `<home>/test-builds.json` holds `{"follow": true}` (absent/unreadable fails closed) may an official quark repo (never `quarks.git`) with an explicit `ref` and no `list` route through Git. Turning opt-in off pauses update checks for that branch without reaching Git while keeping rebuilds working.
- **Official listings are signed and monotonic.** Verified with `LISTING_KEYS` (`marketplace-1` and offline `backup-1`, never Matter's release key) over `matter marketplace listing\n` + canonical JSON. `<home>/marketplace-listing.json` records the highest accepted UTC `issued` timestamp and refuses older listings (`MARKETPLACE_LISTING_OLDER`) without trusting the local clock, preventing replay/downgrade attacks.
- **Archives and pins verify against exact Git trees.** An official archive is kept, shown, or built only after its size, SHA-256, and unpacked Git tree match the listing's pin. Third-party list pins verify their commit's tree (`MARKETPLACE_PIN_MISMATCH`) unsigned. A stored Git source follows either `list: { url, ref? }` or `ref`, never both (`sourceFollows`), and keeps following its list even if removed from Settings.
- **Forward-compatible listings, isolated failures.** Unknown listing fields are dropped and entries validate independently; an unreadable entry or one needing a newer `kit` renders a single "Needs a newer Matter" tile without breaking the list or fetching code. A third-party list's broken repo fails only its own tile.
- **Scoped installer, exact commit builds, offline rebuilds.** Installing builds the exact reviewed commit exported from Git objects, never checked out ([Sharing a quark](../quark-contract.md#sharing-a-quark)). `Installer` scopes review copies, builds, and child processes so cancel or quit cleans them up (`BUILD_SLOTS` concurrent builds, never two of one quark/folder). Batch updates (`acceptUpdates`, `src/installer/reviews.ts`) build in provider-first dependency order; `matter.quarks.applyUpdates` forks each install in `QuarkChanges`'s lifetime so failures still publish if the caller disconnects, while awaiting every review before restarting Matter and holding restart on any build or start failure. Installed Git quarks keep tree-verified source tars in `<home>/cache/installed/<tree>.tar` for offline rebuilds; user-modified folder quarks track their `upstream` commit for updates.
- **Paced, race-free update checks.** Checks run at startup, hourly (`Poller`), and when Settings opens (throttled to 1 minute). Installing a quark restarts any in-flight check so a just-installed commit is never re-offered. Transient network errors (`OUT_OF_REACH`) keep prior offers; trust or listing errors replace them while installed quarks keep running.

## How it fails

- **Repository or site unreachable (`OUT_OF_REACH`):** Prior offers stay; bare Git cache is kept; retries on next check.
- **Git fetch refused or cache damaged:** Deletes the damaged bare copy so the next read fetches cleanly.
- **Archive/pin mismatch (`QUARK_ARCHIVE_MISMATCH`, `MARKETPLACE_PIN_MISMATCH`):** Discards download; shows and builds nothing.
- **Listing invalid, key unset, older timestamp, or newer format (`MARKETPLACE_UNTRUSTED`, `MARKETPLACE_KEY_NOT_SET`, `MARKETPLACE_LISTING_OLDER`, `MARKETPLACE_NEEDS_NEWER_MATTER`):** Reads none of the listing; installed quarks keep running.
- **Non-canonical official URL or unlisted quark (`MARKETPLACE_OFFICIAL_URL`, `MARKETPLACE_UNLISTED`):** Reaches nothing for bad URLs; keeps unlisted quarks running without marketplace updates.
- **Newer kit needed (`QUARK_NEEDS_NEWER_MATTER`):** Tile says "Needs a newer Matter" and fetches nothing.
- **Disk full (`QUARK_DISK_FULL`) or build fails for older kit (`QUARK_NEEDS_UPDATE`):** Installs nothing; Git tile disables install until a new commit appears.
- **Post-install start fails (`QUARK_START_FAILED`):** Keeps installed package and data untouched, showing the quark's reason.

## Where it lives

- **Installer, reviews, build queue:** `src/installer/installer.ts`, `src/installer/reviews.ts`, `src/installer/build-queue.ts`
- **Routing, site & Git transports, tar export:** `src/installer/repositories.ts`, `src/installer/site-transport.ts`, `src/installer/git-transport.ts`, `src/installer/quark-files.ts`, `src/installer/git.ts`
- **Signed listing, timestamp floor, shared types:** `src/installer/official-listing.ts`, `src/home/listing-floor.ts`, `src/sdk/marketplace-site.ts`
- **Marketplaces, third-party pins, offers:** `src/installer/marketplaces.ts`, `src/installer/list-pins.ts`, `src/installer/offers.ts`
- **Sources & user-modified upstream tracking:** `src/installer/sources.ts`, `src/installer/changed-quarks.ts`
