# Quark updates and marketplaces

Matter checks each installed [quark](../glossary.md#quark) from Git for a newer commit in its [marketplace](../glossary.md#marketplace) or repository, and offers what it finds for review. Matter's own marketplace is a signed listing on Matter's site that pins each quark to a reviewed commit, read with no Git. An update installs only the commit the person reviewed.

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

A check compares commits and Git's tree IDs. Where a quark's tree changed, a Git quark's check reads that version's `quark.json` from Git; an official quark's reads the listing alone, which says its version and kit. A review lays out the quark's files, and nothing from them runs before the person accepts.

## Rules

- **Every spelling of Matter's own repositories is the listing's:** another spelling of one (no `.git`, another case, scheme or port, `git@github.com:`) is refused with the one to use (`MARKETPLACE_OFFICIAL_URL`), never rewritten and never reached through Git; and an address Git would read as one of its options is refused before any process starts (`GIT_URL_REFUSED`).
- **One rule picks how a repository is reached:** every repository of Matter's own on GitHub, its marketplace among them, through Matter's site as the signed listing pins it, and every other URL through Git (`via`, `src/installer/repositories.ts`). One the listing doesn't pin installs from nowhere (`SITE_REPOSITORY_UNKNOWN`), so a commit merged into a quark's repository reaches nobody until its pin moves.
- **Explicit branch installs of official quarks require local opt-in:** when `<home>/test-builds.json` holds `{ "follow": true }` (`src/home/test-builds.ts`; absent or unreadable fails closed), an official quark repository (`MatterManipulation/*`, never `quarks.git`) given an explicit Git `ref` and no `list` routes through Git and records `ref` without `list` (`recordedSource`, `src/installer/sources.ts`). Update checks follow that branch while opt-in stays on and stay put without reaching Git once it is off; rebuilds of an already-installed branch quark still route through Git, and `forget` drops both its site archive and Git cache. Official marketplace listing reads, `list: { url: OFFICIAL_MARKETPLACE.url }` installs, and official URLs without `ref` always stay on the signed site transport, and non-canonical spellings stay refused (`MARKETPLACE_OFFICIAL_URL`). A quark installed on a branch shows as a test branch rather than Matter's marketplace, with a switch back to Matter's marketplace in Settings; if a test branch raises a quark's `stored` version, switching back to the official pin won't open that data.
- **The listing is trusted only signed.** Its `signatures` map (by key ID: `marketplace-1`, the `quarks` repository's CI's, and `backup-1`, offline) is checked over the prefix `matter marketplace listing\n` and the canonical JSON of the rest (`src/signatures.ts`, `src/installer/official-listing.ts`). One trusted key that verifies is enough and one that fails refuses it whole; an ID Matter doesn't know is ignored. Never the release key. An entry is a pin only when the whole of it is what Matter reaches it by: its URL its repository's own (`officialRepositoryUrl`), its repository a name GitHub takes (at most 100 ASCII letters, digits, `.`, `-` and `_`), and its archive at the site's own address for that repository and commit; any other entry is one row this Matter can't read, never a pin, checked as the listing is read, so no later read, cached or not, meets one, and the official read builds each tile from its pin alone (`OfficialListing`), so no listed entry can reach Git.
- **No listing goes back:** each is stamped `issued`, whole UTC seconds when it was signed, and Matter keeps the newest it accepted in `<home>/marketplace-listing.json` (`src/home/listing-floor.ts`), out of the caches. One issued earlier is refused (`MARKETPLACE_LISTING_OLDER`), never compared with the computer's clock; a new home takes the first that verifies. So whoever holds the site or the marketplace's bucket can withhold the listing or an archive, never serve an older listing to take quarks back, and never ship a quark's code.
- **An archive is used only once checked:** its size and sha256 the listing's, and the files it unpacks to the pin's tree, before it is kept, shown or built (`makeSiteTransport`, `src/installer/site-transport.ts`). Only the commit the listing pins installs. Building an installed quark again (`fetchInstalled`) checks the tree alone when the listing no longer pins that commit: the tree was recorded when the person installed it, and the commit's archive is never replaced.
- **A listing from a later Matter reads:** unknown fields are dropped, `platforms` are open strings, and each entry is read on its own, so one this Matter can't read is one "Needs a newer Matter" row. A pin whose `kit` is newer shows its tile with "Needs a newer Matter" and fetches nothing; an installed quark whose new pin needs a newer kit keeps running and says "Update needs a newer Matter". A breaking change gets `/marketplace/v2/`, and v1 keeps being served.
- **A list's entry fails alone.** A repository a list names that can't be read shows its problem on its own tile; the list's other quarks show (`listedQuarks`, `src/installer/marketplaces.ts`).
- **A list's pin is exact:** a third-party list's pinned entry is read at its commit and its tree checked (`MARKETPLACE_PIN_MISMATCH`), unsigned; a URL is resolved once, by its review, and that commit and tree install. A stored Git source follows either `list: { url, ref? }` (with no `ref`, for Matter's official marketplace and third-party list pins) or `ref` (with no `list`, for direct Git, folder-marketplace and unpinned URL installs), never both, decided by one helper (`sourceFollows`, `src/home/registry.ts`). A quark installed from a list keeps following that list even after the person removes the list from their marketplaces. Update checks read each followed third-party list once per check (`src/installer/list-pins.ts`, `offers.ts`), skip lists pinned to a tag or commit, skip fetching the quark repository when the pin's tree is unchanged or its declared `kit` needs a newer Matter, and check the pin's tree when preparing an update (`reviews.ts`); if the list removes or unpins the quark, the check reports `MARKETPLACE_UNLISTED` (saying whether it was removed or changed to a plain address) and leaves the installed quark running, and if the list repository itself is gone, `GIT_REPO_NOT_FOUND` names the marketplace list's address.
- **Checks are paced:** as Matter starts, an hour after each one ended (`Poller`), and when Settings comes into view unless one ended within the minute (`check` and `checkFresh`, `src/installer/offers.ts`).
- **What an install took is never offered:** a store while a check reads interrupts that read and starts another, and the check waits for that one (`stored`, `src/installer/offers.ts`).
- **Installing builds exactly the reviewed commit** (`accept`, `src/installer/reviews.ts`). A quark from Git is written from Git's objects, never checked out ([Sharing a quark](../quark-contract.md#sharing-a-quark)).
- **A quark's page is read from its listed commit.** Its pictures precede its README, with a viewer that fits the picture or shows its original pixels. The page ends with the allowed actions from that commit's manifest; reading it prepares no installation. A manifest written for a newer kit contributes no allowed actions, since this Matter cannot interpret them.
- **A host out of reach keeps an update an earlier check found** (`OUT_OF_REACH`: `GIT_NETWORK`, `GIT_TIMEOUT`, `SITE_UNREACHABLE`). Any other failure, a listing refused among them, replaces the offer with its problem, and the installed quark keeps running.
- **Matter keeps each installed Git quark's files**, checked against their tree whenever they are read (`<home>/cache/installed/<tree>.tar`). One that doesn't match goes.
- **A quark the person changed stays tied to its original** (`upstream`, `src/installer/changed-quarks.ts`), which is checked for updates like any Git quark's.

## Why it is shaped this way

- **A marketplace is a Git repository.** Friends share by making marketplaces of their own, and work quarks stay in a company's own repository. Turned down: no sharing between Matters. Cost: a marketplace other than Matter's needs Git. ([decision](../decisions.md#a-marketplace-is-a-git-repository))
- **A marketplace can be a list of repositories, each one quark,** so each quark has a repository of its own and the list only names them. Cost: a read per listed repository. ([decision](../decisions.md#a-marketplace-can-be-a-list-of-repositories-each-one-quark))
- **Matter's own marketplace needs no Git**, since someone who doesn't code shouldn't need it. Its quarks keep Git's identity: only the transport differs. Cost: two transports behind one interface. ([decision](../decisions.md#official-quarks-come-from-matters-site-without-git))
- **"Official" means a reviewed, signed pin.** Matter's updates are signed so that whoever takes the site can't ship code; an unsigned listing would leave that door open through a quark's update. Its own key keeps the release key out of the `quarks` repository, and since the reader updates with Matter, it rotates with an ordinary release. The site serves files the publish wrote and reads nothing live, so it needs no token. Cost: a pin is moved, reviewed and published for every quark's release.
- **The installer is one service whose scopes are its lifetimes** (`Installer`, `src/installer/installer.ts`). A review holds its copy until it is accepted or closed, an agent's prepared install for as long as its request, a build its folder and its tools' processes until it ends, and Matter's end closes all of them. Turned down: a class that tracked every copy, build and install in sets and maps of its own to clean up at quit. Cost: storing a built package is main's change, reached through a port (`InstallerHost`, whose `commit` is `QuarkChanges`' and whose `build` is `buildQuark`, which a test of the installer's decisions answers from a build it kept, `keptBuild`; [decision](../decisions.md#the-installer-stores-through-the-change-lane-which-reads-its-progress-from-beneath-it)). ([decision](../decisions.md#the-installer-is-one-service-whose-scopes-are-its-lifetimes))
- **Matter keeps the files it installed,** so a rebuild after a Matter update needs no host. Cost: the home keeps a copy of every installed Git quark's files. ([decision](../decisions.md#rebuilds-after-an-update-work-offline-in-parallel-in-use-first))

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| A check can't reach a quark's repository | An update an earlier check found stays offered | Tries again at the next check |
| The quark's folder or branch is gone | The check's problem, in place of an update | Keeps the installed quark running |
| An archive's size, sha256 or files aren't its pin's | "The download doesn't match what the marketplace lists" | Keeps nothing of it, shows and builds nothing, `QUARK_ARCHIVE_MISMATCH` |
| The listing's signature doesn't check | "Matter's marketplace sent a listing it can't trust" | Reads none of it; installed quarks keep running, `MARKETPLACE_UNTRUSTED` |
| This Matter has no key set for the listing | "Matter's marketplace can't be read: its signing key isn't set in this Matter" | Asks the site nothing, `MARKETPLACE_KEY_NOT_SET` |
| A listing or a list of a later version | "This marketplace needs a newer Matter" | Reads none of it, `MARKETPLACE_NEEDS_NEWER_MATTER` |
| A listing signed before the newest one accepted | "Matter's marketplace sent an older listing than the one this Matter last read" | Reads none of it; installed quarks keep running, `MARKETPLACE_LISTING_OLDER` |
| An installed quark its listing no longer pins | "Matter's marketplace no longer lists" it | Keeps it as it is, with no updates from Matter's marketplace, `MARKETPLACE_UNLISTED` |
| Another spelling of one of Matter's repositories | "Matter's own quarks come only from Matter's marketplace" | Reaches nothing, `MARKETPLACE_OFFICIAL_URL` |
| A pin needs a newer kit | "Needs a newer Matter" on its tile, "Update needs a newer Matter" for one installed | Fetches nothing; an agent's install fails, `QUARK_NEEDS_NEWER_MATTER` |
| The disk fills while Matter writes a quark's files, prepares a folder's review copy, or stores its package | "The disk is full" | Installs nothing, `QUARK_DISK_FULL`; other filesystem failures at those steps are `QUARK_FILES_UNREADABLE` for a quark's files, `HOME_FILE_WRITE_FAILED` for writing the package |
| A marketplace install fails | Its own tile and page show the failure in place of the description, with what can be done there | Reads the installer's failure for that source, without a second window notice |
| A Git quark doesn't build for this Matter | "Needs an update for this Matter", without Ask Matter to fix it. Its tile offers no install until another commit is listed | `QUARK_NEEDS_UPDATE`; Reload or a later read finding another commit clears the tile. A folder keeps Ask Matter to fix it |
| An installed or updated quark fails to start | "<Title> installed, but didn't start" with the quark's own reason in its install notice | Keeps the installed package and its data untouched, `QUARK_START_FAILED` |

## Reference

<details>
<summary><b>Quark update checks</b></summary>

The installer publishes one set of offers to Matter’s mark, Settings → Quarks and each quark’s page. Rebuilding the recorded commit takes no update and does not trigger another check.

Taken together (`acceptUpdates`, `src/installer/reviews.ts`), updates build in the installer's queue as accepted reviews do, each after any provider among them, as its installed manifest names them.

Builds take turns (`makeBuildQueue`, `src/installer/build-queue.ts`): `BUILD_SLOTS` at once, in the order asked, never two of one quark or one folder. An install cancelled while it waits for its turn never builds; one cancelled while it builds (Settings' cancel, an agent's task) ends its tools where they are; once its package is being stored, it finishes.

</details>

<details>
<summary><b>Repositories: the site and Git</b></summary>

The marketplaces (`Marketplaces`, `src/installer/marketplaces.ts`) and update checks share `Repositories` (`src/installer/repositories.ts`). Both are Effect services in main, built with Matter's site (`MatterSite`, `src/server/installer-layers.ts`), which they ask with no credential. `via` alone picks how a URL is reached:

| Transport | For | How |
| --- | --- | --- |
| `makeSiteTransport` (`site-transport.ts`) | Every repository of Matter's own on GitHub, with no Git (default, all official marketplace reads, and any `list: { url: OFFICIAL_MARKETPLACE.url }` or ref-less official source) | The signed listing from `LISTING_PATH` (`/marketplace/v1/listing.json`), one request every read meanwhile shares, and one pinned commit's archive from `marketplaceArchivePath` (`/marketplace/archives/<repository>/<commit>.tar.gz`), downloaded only for a page, an install or an update and kept, once checked, until another commit replaces it. The paths and the listing's fields are `src/sdk/marketplace-site.ts`, which the site's Worker and Quarks page share; the `quarks` repository's publish writes them |
| `makeGitTransport` (`git-transport.ts`) | Every other URL, plus explicit-`ref` installs/updates of official quark repositories when `<home>/test-builds.json` opts in (and rebuilds of already-installed branch quarks) | A bare object cache per URL. A review from a repository it keeps fetches from that copy, so the host sends only what Matter lacks. One from any other repository keeps no copy. |

```mermaid
flowchart LR
    R[a read of a copy] -->|ends| K{how}
    K -->|answered| Keep[copy kept]
    K -->|cut short: a cancel, quit| Keep
    K -->|host out of reach, timed out, no Git| Keep
    K -->|git refused what came, or the copy is damaged| Drop[copy deleted: the next read fetches it again]
```

Each copy is a cache every reader shares, so it goes only when what it holds is wrong:

- A Git copy goes when git refuses what it fetched or can't read what the copy holds. A host out of reach, a timeout, a missing Git, or a reader that gave up leaves it.
- An archive is kept only once its size, sha256 and tree are the pin's, and goes when it can't be read. A reader that gave up, or the read's deadline, leaves it for the next.
- Every use of one copy takes that URL's lane, which exists only while something uses it. A lock found at a lane's turn was left by a git that was ended, and is removed.
- Cancelling is interrupting the read: the git it started, and the ssh under it, end before the read answers.

Both transports return a tar of the quark’s folder in caller-scoped temporary storage (`src/installer/quark-files.ts`). The archive preserves executable bits and unpacks against the expected Git tree.

Repository reads, archives, source comparisons and folder copies are Effects. `eachEntry` visits tar entries in order, reading the next only as the visit before it ends, and interruption waits for the active visit's file to close. Native writes use `tryPromiseToEnd` (`src/settled-promise.ts`) where a scope removes their destination, so a scratch folder is deleted with nothing still writing into it. Matter's site port is an Effect too; its fetch runs in the requesting fiber.

`sources.ts` resolves and fetches commits; `runGit` (`git.ts`) owns each Git process group for its caller’s lifetime.

A review's copy lives in `<home>/cache/reviews/` until the review closes or installs, and quitting deletes every one; Matter's next start empties that folder of any a crash left. [Sharing a quark](../quark-contract.md#sharing-a-quark) owns the Git safety and acceptance rules.

</details>

<details>
<summary><b>The files Matter keeps for each installed Git quark</b></summary>

`<home>/cache/installed/<tree>.tar` keeps the tar of each installed Git quark (`keep`), made apart and moved into place whole, so building it again needs no host. A store is checked against its tree whenever it is read, and one that doesn't match goes.

`collect` drops everything there no installed quark records, read as it runs (an unreadable registry collects nothing), as Matter starts and after each change. A store not kept is in Matter's log (`keptFailure`). Keeps, reads of stores and collections take one turn.

</details>

<details>
<summary><b>A quark the person changed</b></summary>

A changed quark is a folder source with `upstream` (`src/installer/changed-quarks.ts`). It is checked against that original by the same reads. Its original's tree stays kept as the base an update is brought in from. `<home>/upstream/<id>/<commit>-…/` holds one ask for Matter's agent, the original at both commits, for a day (`UPSTREAM_KEPT_MS`).

The agent brings the update into the person's own folder and installs it as a folder, naming the update's commit (`upstream`). Matter checks it is the update it offers and records it as what the quark is changed from.

</details>

The kit digest reads concurrently but observes failed reads in path order, as it hashes successful bytes in path order. Exporting source still reports a failed cleanup ahead of an earlier copy failure, as its former `finally` did.
