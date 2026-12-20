# Releasing Matter

A release is made only when the maintainer asks. How an installed Matter finds and takes it: [Matter's updates](architecture/updates.md).

A release is made by the **Release** workflow on GitHub (`.github/workflows/release.yml`), from `main`: a run that packages, then one that publishes that run's builds ([Pressing](#pressing)). **CI** (`.github/workflows/ci.yml`) runs `.github/workflows/check.yml` on GitHub-hosted runners with the Node version in `.node-version` for every pull request (first-time fork PRs wait for a maintainer to approve the run), push to `main`, and manual run: Linux on `ubuntu-24.04` (`astro sync`, typecheck, Biome, knip, audit, build, site build, `phone/network.test.mjs`, `matter` in 3 shards, `builds` in 2 shards, and `electron` and `built` under Xvfb — only `matter` and `builds` are sharded, and only `electron` and `built` use Xvfb), macOS on `macos-15` (typecheck, build, `pnpm test`, and the `built` test files), Windows on `windows-2025` (typecheck, build, `phone/network.test.mjs`, and `built`, where four of the six built-app cases skip), these two only on a push to `main`, a manual run and Release (a pull request gets their short check instead, `macOS (short)` and `Windows (short)`: install, build and `built`, so Matter's window really starts on each), the official marketplace's quarks against this commit's kit in three groups side by side, `Quarks 1/3` to `Quarks 3/3` (`scripts/ci/quarks.ts`, the groups in `scripts/ci/quark-groups.ts`, CI-only; any clone error fails, and every group fails unless the groups together hold each quark the marketplace lists at `main` exactly once), and a final `Whole check` gate job that succeeds only when every check job succeeded. Release runs `check.yml` unless a prior non-PR run of CI or Release on that exact commit already passed `Whole check` and every check job, the full `macOS` and `Windows` among them. Actions → CI → Run workflow runs it by hand.

## Before pressing

1. **The commit:** on `main`. Release runs the whole check on it first, unless it passed already, and packages nothing until it passes.
2. **Real turns, yours to do:** a real turn with each engine the release says works, on each platform it claims, from source first, then the packaged app. They need your sign-ins: on a Linux computer and a Mac, and on a Windows computer when the release claims an engine on Windows. A run with **Publish** off gives the packaged apps to try, and those very files are what goes out (below).
3. **Quarks, apart:** a quark reaches people when its pin moves in the `quarks` repository and that repository's publish runs, never with Matter's release. One pinned at a kit newer than a person's Matter shows them "Update needs a newer Matter" and keeps the version they have, so a quark on a new kit is pinned once the Matter with that kit is out.

## Pressing

A release is two runs of Release from `main`, the second publishing the first's own builds:

1. **Package:** Actions → Release → Run workflow, branch `main`, **Publish** off. It runs the whole check unless it passed already, packages and checks all six desktop platforms (the APK and AAB too with `ANDROID_RELEASE=on`), and keeps each as the run's artifact `matter-<platform>` for **1 day**, counted from that build's upload, so the first build done is the first gone. From a terminal: `gh workflow run release.yml`.
2. **Walk:** download the builds (the run's page → **Artifacts**, or `gh run download <run ID> -n matter-<platform>`) and walk them on real computers ([Before pressing](#before-pressing)).
3. **Publish from that run:** Run workflow again, branch `main`, **Publish** ticked and **Publish this finished Publish-off Release run's own builds** (`from_run`) set to the first run's ID, the number in its address. From a terminal: `gh workflow run release.yml -f publish=true -f from_run=<run ID>`. It checks and packages nothing: Preflight refuses unless that run is Release's, from `main`, finished with every job passed and its own Publish skipped, packaged the same commit this run started on (`main`'s head when you pressed Run workflow), and still keeps all six builds (and `android-release` when **Offer the Android APK** is ticked); then Publish downloads that run's builds, stops before signing or uploading anything unless all six (and the APK) are there, takes the version they were stamped with, and publishes them as it would its own. **Not released yet** stops it when any platform's `latest.json` already names that version or a newer one, so an older build never replaces a newer release. The builds go out byte for byte as walked, in minutes rather than half an hour.

Publish before anything merges to `main`, and before the first of the builds is a day old. Preflight compares the tested run's commit with `main` only when the publishing run starts: a run that waits in the queue, or a re-run, keeps the commit it started on, so don't count on a merge to stop it. Once `main` has moved or a build has expired, package and walk again. A run with **Publish** ticked and no `from_run` still packages and publishes in one go, with builds nobody walked. `from_run` without **Publish**, or with **TestFlight**, which uploads an iPhone build of its own, is refused.

**TestFlight** sends the iPhone build to Apple separately when enabled ([Releasing the iPhone app](#releasing-the-iphone-app)).

The Android app has two switches of its own ([Releasing the Android app](#releasing-the-android-app)):

| Switch | Where | What it does |
| --- | --- | --- |
| `ANDROID_RELEASE` = `on` | Repository variable | Every run that packages (every run but one with `from_run`) builds, tests and signs the APK and AAB and keeps them a day as the `android-release` artifact, for testers and Play. Nothing goes on the site. While it is on, a failed Package android stops Publish, as any failed Package job does |
| **Offer the Android APK on the site's download page** (`android_download`), off by default | Run workflow, with **Publish** | This release puts the APK on the download page, with `from_run` the tested run's `android-release`. A release published without it leaves the page's APK as it is. Ticked without `ANDROID_RELEASE=on` and **Publish**, or with a `from_run` that kept no `android-release`, Preflight stops the run |

| Job | Runs on | What it does |
| --- | --- | --- |
| Preflight | `ubuntu-24.04` | Refuses a branch other than `main`; with `from_run`, checks that run (above) and does nothing else, so every job up to Publish skips; otherwise runs `scripts/ci/preflight.ts` against GitHub Actions runs on the commit to require a prior non-PR CI or Release run whose `Whole check` gate job, its `Quarks` groups, its full `macOS` and `Windows` checks, and every check job succeeded; picks the version, the UTC hour `yyyy.mm.dd.hh`, for every job |
| Whole check, unless it passed already | `ubuntu-24.04`, `macos-15`, `windows-2025` | `.github/workflows/check.yml`: Linux, the full macOS and Windows checks, the marketplace's quarks in their groups, and the final `Whole check` gate |
| Package (six at once) | `ubuntu-24.04`, `ubuntu-24.04-arm`, `windows-2025`, `windows-11-arm`, `macos-15`, `macos-15-intel` | `MATTER_VERSION=<version> pnpm package` with its check, on that platform natively; uploads the app's code and its installers. The two Mac jobs use the `release` environment, so they wait for its reviewer too, and sign, notarise and verify the app when it holds the Developer ID certificate ([Signing the macOS app](#signing-the-macos-app)) |
| Package android, with `ANDROID_RELEASE=on` (`environment: release`) | `ubuntu-24.04` | Stops unless the repository variable `ANDROID_CERT_SHA256` holds a certificate's SHA-256; keeps Gradle's plugins and dependencies between runs (`gradle/actions/setup-gradle` with its open-source `basic` cache): a run that finds them cached fetches nothing of them from Maven Central, so its refusals (429) can't touch it, while a run with no cache yet, or after they change, still downloads them; tests the Android shell, signs the APK and AAB with the Android key, fails unless the APK's one signer is that certificate, and keeps both as the `android-release` artifact for a day ([Releasing the Android app](#releasing-the-android-app)) |
| Package ios | `xcode-27`, GitHub's hosted Xcode 27 image | With the repository opt-in and **TestFlight** selected, tests on an iPhone simulator, then archives and uploads to TestFlight using the `release` environment |
| Publish, with **Publish** only (`environment: release`) | `ubuntu-24.04` | After the six desktop jobs, the Android job if enabled, and environment approval, on their builds; with `from_run`, at once, on that run's builds, read with the token's `actions: read`, at the version in their installers' names: stops unless every desktop build (and the APK with `android_download`) was downloaded; stops if the version is out already, even in part, or any platform's `latest.json` names a newer one (`pnpm release:bucket fresh`); signs every platform's update into a folder with `release-1` (`pnpm release --key release-1=<file> --out <signed folder>`) and removes the key; then `pnpm site:upload` for each installer, the APK too with `android_download`, `pnpm release --upload <signed folder>` for the signed updates, reads every `latest.json` back (`pnpm release:bucket verify`), builds and deploys the site, and removes every update file of a release older than the one before each `latest.json` (`pnpm release:bucket clean`) |

`release-1`'s private key is read from the `release` environment's `MATTER_RELEASE_KEY` secret into a file only the job's user reads, for the signing step alone, and removed in a step that runs whatever happened, before anything is uploaded. The Cloudflare token goes only to the steps that call Cloudflare. The Mac signing secrets go only to the Mac jobs' packaging step, and the Android key's four only to Package android's **Package and sign**, which removes the keystore file in a step that runs whatever happened. The iPhone archive and upload step has its own App Store Connect key. GitHub masks the secrets in the log.

## Reading the result

- **Green:** Publish's **Read the updates back** has a line per platform, each saying its version, signed, its files as named; **Clean the bucket** lists what it removed and what it kept.
- **A Mac Package job failed at signing:** when a value is missing, `pnpm package` stops before building and names it, never a value itself; a wrong certificate password, no Developer ID identity in the certificate, or Apple's refusal shows as electron-builder's or the notary service's own message ([Signing the macOS app](#signing-the-macos-app)).
- **Package android failed:** at **The app's certificate**, the repository variable `ANDROID_CERT_SHA256` is unset or isn't a SHA-256; at **Verify the Android signature**, the keystore in the `release` environment isn't the app's key, and the log shows the certificate it signed with. Nothing of it was kept ([Releasing the Android app](#releasing-the-android-app)).
- **A Package job failed:** nothing was published, as Publish waits for all six desktop Package jobs and for Package android when enabled. Its log says why; **Re-run failed jobs** keeps the run's version.
- **Preflight refused `from_run`:** its error names why: not Release's run, not from `main`, not every job passed, its own Publish ran, built a commit `main` has moved past, or a build no longer kept (a day from its upload). Publish's **Every build here** stops the same way when a build expired while it waited for approval, before anything went up. Package and walk again, then publish from the new run.
- **Publish failed before anything went up** (at **Every build here**, **Not released yet** or **Sign**): fix the cause and **Re-run failed jobs**, which runs Publish alone on the same builds while they last (a day from each one's upload, in the tested run with `from_run`).
- **Publish failed after something went up:** what went up stays up, and a re-run stops at **Not released yet**. Press again for a new version; its **Clean the bucket** removes what the failed one left.

## The site alone

A change to a page that shouldn't wait for a release of the app goes out with the **Site** workflow (`.github/workflows/site.yml`): Actions → Site → Run workflow, on `main`, then approve the `release` environment. It builds the site from that commit and deploys it, as Publish does, and touches no installer, update or bucket. It waits for a release that is running, and a release waits for it.

The site it deploys is `main`'s, so merge a page that describes something unreleased only when the app that has it is out.

## Test builds

A test build puts a branch's code on the maintainer's own computers before it is released, through the same signed updates. It goes to each platform's `test.json`, beside `latest.json`, and only a Matter that follows test builds reads it ([Matter's updates](architecture/updates.md#test-builds)).

1. **Press:** Actions → Test build → Run workflow, branch `main`, with **ref** the branch or commit and **platforms** `mine` (`linux-arm64` and `darwin-arm64`) or `all`. From a terminal: `gh workflow run test-build.yml -f ref=<branch>`. Then approve the `release` environment for Publish.
2. **Follow, once per computer:** quit Matter, write `{"follow": true}` to `<home>/test-builds.json`, and open it. Each check then takes the newer of `latest.json` and `test.json`.
3. **Leave:** Settings → About → **Leave test builds**. Matter stops following, marks every test build on disk bad and restarts into the newest Stable version it has.

| Job | Runs on | What it does |
| --- | --- | --- |
| Preflight | `ubuntu-24.04`, no secret | Main's `scripts/ci/test-build-preflight.ts`: refuses a ref that isn't a branch of this repository or a commit reachable from one, one whose Electron version, `LOADER_VERSION`, `HOME_FORMAT` or `MIN_HOME_FORMAT` differ from `main`'s (an update can't bring those), or one predating Leave test builds. Picks the version: this UTC hour, or an hour past the newest `latest.json` or `test.json` live, refused more than 6 hours ahead (`nextTestVersion`), and pins `main_sha` for Publish |
| Package | each platform's Release runner, `cache-mode: none`, no secret or environment | The ref's `MATTER_VERSION=<version> pnpm package --dir`, uploading only `code.tgz` for a day |
| Publish, with **publish** (`environment: release`) | `ubuntu-24.04` | Preflight's pinned `main` commit alone: `pnpm release:bucket fresh`, `pnpm release --channel test --code-only --platforms <platforms> --expect-version <version>` (writing `Matter-<version>-test.tar.gz` and `test.json`), `pnpm release --upload`, `pnpm release:bucket verify <version> --channel test --platforms <platforms>`, `pnpm release:bucket clean` |

A test build carries no installer, so it can't bridge to another Electron or loader, which Preflight refuses for that reason, and names its archive `Matter-<version>-test.tar.gz` so older Matters built before test builds refuse a replayed `test.json` at `latest.json` by its URL alone and `clean` never mistakes a test archive for a previous Stable release. It shares Release's concurrency group, so it never writes the bucket beside a release. `clean` keeps every file a `test.json` names. Release's own Preflight also checks both feeds when stamping its version (`--release-version`), so a test build never makes a Stable release fail late in Publish. The site serves `test.json` only once a deploy has this Worker (**Site** or a release).

## Minutes

On a public repository, GitHub's standard hosted runners (`ubuntu-24.04`, `macos-15`, `windows-2025`, and the release arm64/Intel runners) are free. The builds kept a day count against artifact storage, measured by the hour.

## Setting it up, once

1. **The `release` environment:** Settings → Environments → New environment, named `release`, limited to `main` (Deployment branches and tags → Selected branches and tags → `main`) with a required reviewer. Put the secrets in that environment, not in repository secrets, so no branch's workflow edit can read them: `MATTER_RELEASE_KEY` (`release-1`'s private key file's whole text; `backup-1` stays offline, [below](#the-release-keys)), `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, to sign the Mac app, the five of [Signing the macOS app](#signing-the-macos-app), and to sign the Android app, the four of [Releasing the Android app](#releasing-the-android-app). The token deploys the Worker `matter-site` and reads, writes and lists the bucket `matter-builds`. CI itself uses no secrets.
2. **The required check:** require `check / Whole check` on `main`.

## Releasing the Android app

The APK on the site and the app on Google Play must be signed by one key for life: Android installs an update only over an app with the same package ID (`com.mattermanipulation.phone`) and the same signing certificate, with a higher version code. A lost key or password means no update ever again. A wrong key means people uninstall the app, losing its paired computers, to install the new one.

What the owner does, in order:

1. **Make the key, alone.** On your own computer, with Java 17's `keytool`, in a private folder outside any checkout. Nobody else makes, holds or sees it, and no agent runs this. Give it a strong password when `keytool` asks.

   ```sh
   keytool -genkeypair -storetype PKCS12 -keystore matter-android.p12 -alias matter -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=Matter Android"
   ```

2. **Two offline copies.** Copy `matter-android.p12` and its password to two offline places kept apart (two encrypted drives in two places, say). Neither goes into a repository, a chat or a cloud folder.
3. **Four secrets, in the `release` environment** (Settings → Environments → `release` → Environment secrets; never repository secrets):

   | Secret | Value |
   | --- | --- |
   | `ANDROID_KEYSTORE_BASE64` | The whole `.p12` file as base64: `base64 -w0 matter-android.p12` on Linux, `base64 -i matter-android.p12` on a Mac |
   | `ANDROID_KEYSTORE_PASSWORD` | The keystore's password |
   | `ANDROID_KEY_ALIAS` | `matter`, from the command above |
   | `ANDROID_KEY_PASSWORD` | The same password: a PKCS12 keystore has one |

4. **The certificate variable.** `keytool -list -v -keystore matter-android.p12 -alias matter` prints the certificate's `SHA256:` fingerprint. It is public. Set it as the repository variable `ANDROID_CERT_SHA256` (Settings → Secrets and variables → Actions → Variables), colons and all or as plain hex. Package android fails without it, and fails when the APK it signed has any other certificate, so a wrong keystore in the secrets never reaches anyone.
5. **Turn the build on.** Set the repository variable `ANDROID_RELEASE` to `on`.
6. **A first run with Publish off.** Actions → Release → Run workflow, **Publish** and **Offer the Android APK** unticked. Check **Package android → Verify the Android signature**: one signer, the certificate of step 4.
7. **The APK and the AAB.** The run's page → **Artifacts** → `android-release`, or `gh run download <run ID> -n android-release`: `matter-android-release.apk` for testers to install by hand, `matter-android-release.aab` for Play. They are kept a day, as every build of a run is; download them within it.
8. **Google Play.** In [Play Console](https://play.google.com/console), with a Play developer account, create the app as **Matter Manipulation** and read **App signing** below before its first upload. Then upload the AAB to **Testing → Internal testing**, add testers by email and send them the opt-in link.
9. **On the site, when ready.** Publish from a tested run ([Pressing](#pressing)) with **Offer the Android APK on the site's download page** ticked: the APK that goes up is that run's `android-release`. Tick it again on each release that should carry a new APK; a release without it leaves the page's APK as it is. To take the APK down, delete the object `android` from the `matter-builds` bucket in Cloudflare's dashboard: the page offers Android only while the bucket holds it.

What Play asks that this build depends on:

- **Target level:** new apps and updates on Play must target Android 16 (API level 36) since 31 August 2026. Checked on 2 December 2026 at [Target API level requirements](https://developer.android.com/google/play/requirements/target-sdk); the app targets 36.
- **App signing:** Play signs what it delivers with the app signing key it holds, by default one it makes. For Play's updates to install over an APK from the site, and the site's over Play's, choose your own app signing key when creating the app and give Play this key, before any release. [Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756) says how.
- **Production:** a personal developer account created after 13 November 2023 runs a closed test with at least 12 testers opted in for 14 days in a row before it can apply for production access. Checked on 3 December 2026 at [App testing requirements for new personal developer accounts](https://support.google.com/googleplay/android-developer/answer/14151465).
- **Version codes:** one sequence for both channels. Each release's code is its hour since 1970 (`phone/android/README.md`), so a site APK and a Play build of the same run share it.

## Signing the macOS app

A Mac app that isn't signed with a Developer ID and notarised by Apple is stopped by Gatekeeper on a stranger's Mac: macOS says it can't verify the app, and the person must find **Open Anyway** in **System Settings → Privacy & Security** (the website's *When something goes wrong* page says how, `site/src/content/docs/use/troubleshooting.md`). Matter can be built either way, and one function decides which: `macSigning` in `scripts/mac-signing.ts`, which `pnpm package` calls on a Mac before anything is built.

| The environment | The app |
| --- | --- |
| No certificate (`CSC_LINK` and `CSC_KEY_PASSWORD` unset or empty) | Ad-hoc signed, Hardened Runtime off, not notarised: `package.json`'s `build` as it stands, with no argument added. Every contributor's `pnpm package`, CI, the package check and `pnpm rehearse` build this way |
| The certificate and the three notary values | Signed with the Developer ID Application certificate, Hardened Runtime on with `scripts/entitlements.mac.plist`, notarised with the App Store Connect API key and its ticket stapled to the app, all by electron-builder: `pnpm package` adds `--config.mac.identity=` (empty: electron-builder finds the identity in the keychain it makes from `CSC_LINK`), `--config.mac.hardenedRuntime=true`, `--config.mac.entitlements` and `--config.mac.entitlementsInherit` (both that file), `--config.forceCodeSigning=true` and `--config.dmg.sign=true` (the DMG signed with the same identity). Release's Mac jobs then notarise and staple the DMG (below) |
| The certificate without all three notary values, half the certificate, or the key's text where its file belongs | Refused before anything is built, naming what is missing: a signed app that isn't notarised is still stopped by Gatekeeper |
| `MAC_NOTARIZE=required` and no certificate | Refused: the app would be ad-hoc |

The notary values reach electron-builder (and the DMG notary step) alone, and `CSC_LINK` / `CSC_KEY_PASSWORD` reach only the kit signer (`scripts/sign-kit.ts`, which strips them from its subprocess environments) and electron-builder: `pnpm package` runs the build and its check without any of the five.

electron-builder 26.18 notarises only the app, so the Mac jobs' **Package (macOS)** step, the one that holds the notary key, notarises the signed DMG after `pnpm package` and staples its ticket to it, failing the job unless Apple's answer is `Accepted`. It prints the submission's ID and status, and on any other answer Apple's log of what it refused:

    xcrun notarytool submit <dmg> --key <.p8 file> --key-id <APPLE_API_KEY_ID> --issuer <APPLE_API_ISSUER> --wait
    xcrun stapler staple <dmg>

Stapling changes the DMG's bytes, so it happens before anything reads the DMG as the release's: **Collect** copies the stapled file into the job's artifact, and Publish's `pnpm release` copies that file and takes its size and SHA-256 into the signed `latest.json`; `pnpm release --upload` sends that copy up, `pnpm release:bucket verify` reads it back against those numbers, and `pnpm site:upload` puts the same artifact's file on the download page. `pnpm package`'s own check reads the app's folder, never the DMG. electron-builder's `.dmg.blockmap`, written before the staple, is neither collected, read nor uploaded. By hand, run the same two commands on the Mac's DMG after `pnpm package`, before step 2 of [By hand](#by-hand).

The Windows installer is not code-signed yet, so Windows SmartScreen may warn before it runs.

### What the maintainer puts in the `release` environment

Five secrets, beside the others:

| Secret | What it is |
| --- | --- |
| `CSC_LINK` | The **Developer ID Application** certificate with its private key, exported as a `.p12` file, as base64 text: `base64 -i matter-developer-id.p12 \| pbcopy` |
| `CSC_KEY_PASSWORD` | The password the `.p12` was exported with |
| `APPLE_API_KEY` | The App Store Connect API key's `.p8` file, its whole text. The job writes it to a file only its user reads, in the runner's temp folder, gives electron-builder that file's path, and removes it in a step that runs whatever happened |
| `APPLE_API_KEY_ID` | That key's ID, shown beside it in App Store Connect |
| `APPLE_API_ISSUER` | The issuer ID shown above the keys in App Store Connect |

To export the certificate: in Apple Developer → Certificates, make a **Developer ID Application** certificate (the account holder makes it) and download it into the login keychain of a Mac, then in **Keychain Access** select it with its private key, **File → Export Items…**, save as `.p12` with a password. To make the API key: App Store Connect → Users and Access → Integrations → **Team Keys**, a new key with the **Developer** role, downloaded once as its `.p8`. Delete both local files once the secrets are in.

Then set the repository variable `MAC_NOTARIZE` to `required` (Settings → Secrets and variables → Actions → Variables): from then on every Release run whose Mac app would be ad-hoc fails instead, a run with **Publish** off too, as its builds may be published with `from_run`. Unset, a release without the certificate still goes out ad-hoc, and macOS asks each person to choose **Open Anyway**. Every run signs whenever the certificate is there. Publish runs on Linux and can't check a Mac app's notarisation, so once `MAC_NOTARIZE` is first set to `required`, publish only from a run packaged after that.

### What the Mac jobs verify

With the certificate, `pnpm package` first signs every Mach-O binary inside `artifacts/kit/kit.tgz` with the Developer ID certificate, Hardened Runtime and a secure timestamp and updates `kit.json`'s digests before electron-builder packages and notarises `Matter.app` (Apple's notary service unpacks `.tgz` archives inside the bundle). Then **Verify the Mac signature** fails the job unless:
- `codesign --verify --deep --strict` passes for the app;
- `codesign -dvvv` names a `Developer ID Application` authority and the `runtime` flag;
- `spctl --assess --type execute` accepts the app as `Notarized Developer ID`;
- `xcrun stapler validate` passes for the app;
- `codesign --verify --strict` passes for the DMG, `codesign -dvvv` names its `Developer ID Application` authority, `xcrun stapler validate` passes for it, and `spctl --assess --type open --context context:primary-signature` accepts it as `Notarized Developer ID`;
- the app inside the mounted DMG passes the app's signature, authority, runtime and stapler checks.

Before that step, `pnpm package`'s own check has started a copy of the signed app with its server and quark processes, so the entitlements are proven by the run. Without the certificate the step says the build is ad-hoc and verifies nothing.

### The entitlements

What the signed app and every helper may do under the Hardened Runtime, each decided by what Matter's code does:

| Entitlement | Kept, because |
| --- | --- |
| `com.apple.security.cs.allow-jit` | V8 compiles JavaScript and WebAssembly in the shell, the renderers, and the server and quark processes, which are Matter's own executable run as Node (`ELECTRON_RUN_AS_NODE`, `src/shell/server-child.ts`, `src/installer/host.ts`) |
| `com.apple.security.cs.disable-library-validation` | Those processes load native addons not signed by Matter's team: the `better-sqlite3` a quark installs in its folder in the home (`src/quark-host/quark-guide.ts`), and any quark's own |
| `com.apple.security.device.audio-input` | Dictation asks for the microphone and records (`systemPreferences.askForMediaAccess`, `src/shell/electron-desks.ts`; `getUserMedia`, `src/renderer/dictation/recorder.ts`), and the Browser lets a page use it at the person's yes (`permissionVerdict`, `src/shell/web-rules.ts`). Without it the Hardened Runtime refuses the microphone with no prompt |

| Left out | Because |
| --- | --- |
| `com.apple.security.cs.allow-unsigned-executable-memory` | electron-builder's template carries it; `@electron/notarize` says only Electron 11 and older need it, and Matter runs Electron 45 |
| `com.apple.security.inherit` | An App Sandbox entitlement, and Matter isn't sandboxed. Engines' programs, terminals' shells and quarks' commands are other programs, from the home or the person's PATH, each under its own signature: they take nothing of the app's |
| `com.apple.security.automation.apple-events` | Nothing in Matter or its quarks sends Apple Events; links open through `shell.openExternal` |
| `com.apple.security.cs.allow-dyld-environment-variables` | Matter sets no `DYLD_` variable for its own processes |
| `com.apple.security.device.camera`, `com.apple.security.personal-information.location` | The Browser offers a page the camera and location at the person's yes (`src/shell/web-rules.ts`), but the app declares no `NSCameraUsageDescription` or `NSLocationUsageDescription`, so macOS grants neither, ad-hoc or signed. Giving pages either is a change to the app, with its words |

### Proving it the first time

Once the five secrets are in, run Release with **Publish** off. Each Mac job's log should say `Signing the Mac app: developer-id.`, electron-builder's `notarization successful`, the DMG's `Notarising …: submission <ID>, status Accepted` and the staple, and pass **Verify the Mac signature**. Then download a run's DMG on a Mac with a browser (so it carries the quarantine a stranger's has), drag Matter to **Applications** and open it: macOS should ask only whether to open an app downloaded from the internet. Dictate once, so macOS asks for the microphone. On a Mac, the same checks by hand:

    codesign --verify --deep --strict --verbose=2 /Applications/Matter.app
    codesign -dvvv /Applications/Matter.app 2>&1 | grep -E '^Authority=Developer ID Application|flags=.*runtime'
    codesign -d --entitlements - /Applications/Matter.app
    spctl --assess --type execute --verbose=4 /Applications/Matter.app
    xcrun stapler validate /Applications/Matter.app
    xcrun stapler validate ~/Downloads/Matter-<version>-<arch>.dmg
    spctl --assess --type open --context context:primary-signature --verbose=4 ~/Downloads/Matter-<version>-<arch>.dmg

## Releasing the iPhone app

### Set up App Store Connect

1. After Apple approves the membership, accept the updated agreements shown in your developer account and request App Store Connect API access as Account Holder. The program agreement covers free apps. Apple requires the Paid Apps Agreement for paid apps and In-App Purchases. [Apple Developer Program roles](https://developer.apple.com/help/account/access/roles/), [agreements](https://developer.apple.com/help/app-store-connect/manage-agreements/sign-and-update-agreements/), [App Store Connect API setup](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/).
2. Register an explicit App ID for the Release bundle ID `com.mattermanipulation.phone`. Create the iOS app under **Apps → New App**. Set the App Store name to **Matter Manipulation**, the SKU to `matter-ios`, and the primary language to English. The app is for iPhone on iOS 17.0 or later. Its name under the icon is **Matter**. If Xcode reports that development provisioning needs a registered iPhone, register yours. [Register an App ID](https://developer.apple.com/help/account/identifiers/register-an-app-id), [add an app](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app), [register a device](https://developer.apple.com/help/account/devices/register-a-single-device).
3. Make a separate **Admin** team key for the iPhone job. Xcode uses it to provision and sign on the hosted runner. Apple lists Account Holder or Admin for creating App Store provisioning profiles. An individual API key has no provisioning access. Developer can upload builds, and Apple documents a separate cloud-signing grant for Developer users. Team keys apply across apps. In GitHub's main-only `release` environment, add four secrets for this job: `IOS_API_KEY` (the `.p8` text), `IOS_API_KEY_ID`, `IOS_API_ISSUER` and `APPLE_TEAM_ID` (your developer membership's team ID). Keep the Mac notarisation key in its existing slots. [App Store provisioning profiles](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/), [Xcode cloud signing](https://developer.apple.com/videos/play/wwdc2021/10204/), [API key types](https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api), [upload roles](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds).
4. Set the repository variable `IOS_RELEASE` to `on` when you are ready to try an upload. On `main`, run **Release** with **TestFlight** selected and **Publish** clear. **Package ios** waits for the whole check and the `release` environment's approval, tests on a simulator, then uses Xcode to archive and upload the build for Apple to process. The job removes the key file even if a command fails. A new dispatch in the same UTC hour reuses the build number, as does a rerun. Check App Store Connect before retrying an upload with an uncertain result. Once Apple accepts a build number, dispatch in a later UTC hour for the next upload. Check Apple's [upload requirements](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds) and [App Store Connect release notes](https://developer.apple.com/help/app-store-connect/release-notes/) before the first run.

### After the upload

After Apple processes the build, add it to an internal group in TestFlight and install it from there. Builds expire after 90 days. The store listing, the App Privacy answers and App Review are done in App Store Connect and are no part of this workflow. [TestFlight overview](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/).

## Turning on Matter's own marketplace, once

Matter reads its marketplace only as the signed listing the `quarks` repository publishes ([Quark updates and marketplaces](architecture/quark-updates.md)). Until these are done, the official marketplace says its key isn't set, and `pnpm release` refuses a Matter with no marketplace key.

1. **The keys:** two Ed25519 pairs, made offline. `marketplace-1`'s private half goes only to the `quarks` repository's `marketplace` environment; `backup-1`'s private half stays offline and is never put on a machine that is online. Both public halves go into `MARKETPLACE_KEYS` in `src/installer/official-listing.ts`, in a release.
2. **The bucket:** create the R2 bucket `matter-marketplace`, and an R2 token that may write that bucket alone. The site's Worker reads it through the `MARKETPLACE` binding (`site/wrangler.jsonc`); deploy the site after.
3. **The `quarks` repository:** `main` requires a reviewed pull request. An environment named `marketplace`, limited to `main`, holds the secrets `MARKETPLACE_SIGNING_KEY`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`; then set the repository variable `MARKETPLACE_PUBLISH` to `on`. The Check workflow runs on every pull request with no secret; the Publish workflow runs on each merge to `main`.
4. **The first publish:** move every pin to the quark's public commit (`node scripts/pin.ts <url> main`), and merge. The publish uploads each archive and writes the listing.

## By hand

When GitHub is down. Every platform from the same commit, CI green on it, and the steps above done:

1. On each platform's machine, `MATTER_VERSION=<yyyy.mm.dd.hh> pnpm package`, the same version on each. A build stamped with that version at another commit is thrown away. On the Mac, with the five values of [Signing the macOS app](#signing-the-macos-app) in its environment (`APPLE_API_KEY` the `.p8` file's path), the app is signed and notarised and the DMG signed; then notarise and staple the DMG with the two commands of [Signing the macOS app](#signing-the-macos-app). Without them it is ad-hoc.
2. With `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set: `pnpm release:bucket fresh <version>`, then gather each build into one `release/` and `pnpm site:upload <platform> <file>` for each installer.
3. `pnpm release --key release-1=<file>`, which signs every platform and then uploads. The key is never printed, logged or committed; delete the file after.
4. `pnpm release:bucket verify <version>`, `pnpm site:deploy`, then `pnpm release:bucket clean`.

A test build by hand is the same with `pnpm package --dir` and `pnpm release --key release-1=<file> --channel test --code-only --expect-version <version>`, verified with `--channel test`.

## The release keys

Every Matter checks a downloaded `latest.json` against the keys its loader was built with: `src/updates/release-keys.ts`, each public half by its ID. A manifest is trusted when one of them signed it. One of them whose signature is wrong refuses it whole, and an ID the list doesn't hold is passed over.

| Key | Held by | Signs |
| --- | --- | --- |
| `release-1` | CI's `release` environment, as the `MATTER_RELEASE_KEY` secret | every release |
| `backup-1` | its owner, made and kept offline: never on CI or a machine that goes online | a release that replaces `release-1` |

Both are made, and their public halves are in the list. While an ID in the list has none, `pnpm package` and `pnpm release` stop and name the one missing, so neither a release nor a dry run packages anything. To make one, run `pnpm release:key --id <key ID> --out <file outside the repository>`. Its public half goes into the list, to be committed, and is printed. Its private half goes only to that file, readable by you alone, and is never printed. For `backup-1`, run it on the offline machine and bring over only the printed public half.

`pnpm release --key <key ID>=<file>` signs with each key given, so a release can carry two signatures: `--key release-1=<a> --key release-2=<b>`.

**Every change to the list raises `minLoader`.** Once a loader has shipped with the list, a change to it (an ID added or removed, a key filled in) raises `LOADER_VERSION` in `src/updates/eligible.ts` in the same commit, adds that version's row to `scripts/release-key-sets.ts` (its IDs and a hash of their public halves; rows already there are never edited), and `pnpm release` writes the new version as each release's `minLoader`. `tests/release-files.test.ts` fails while the list and the last row differ. Row 1 holds the first public release's two, `release-1` and `backup-1`. An install whose loader is older then takes the release only as its installer, on a Mac and Windows, or from the download page on Linux, and the installer brings the new list. Those two were filled in before the first public release, which changed no loader that shipped.

The feed holds only the latest release, so an install whose loader trusts only the old set finds its way on only while the latest is signed by a key it trusts. After a change of keys, every release keeps co-signing with a key the old loaders trust for as long as they should be offered the installer, and stops only once no install that matters still runs one.

| What happens | What to release |
| --- | --- |
| A planned change of keys | Releases whose list holds the new set, each signed with `release-1` and the new key, for as long as installs on the old set should be offered the installer |
| `release-1` is lost | Releases whose list holds `backup-1` and a new key, each signed with both |
| `release-1` leaks | Revoke the site's Cloudflare token and clean the bucket first, then as for a loss: the new list leaves `release-1` out |
| `backup-1` is lost | Nothing stops: the next release's list holds a new backup key |

An ID is never given a second key: a new pair takes a new ID (`release-2`).

## A release's home formats

Each release says the home formats its code opens (`minHomeFormat` to `homeFormat`, from `MIN_HOME_FORMAT` and `HOME_FORMAT` in `src/home/home-format.ts`). An install whose home is older than a release's `minHomeFormat` can't update to it by itself: it says so, and points to the download page. So `MIN_HOME_FORMAT` rises only while the download page offers an installer that bridges from every format still in the field: one whose code opens that format and migrates it to one the newest opens. `pnpm release:bucket clean` keeps the newest whole release before each platform's latest beside it, its archive and, on a Mac and Windows, its installer (`keptReleases`, `scripts/release-files.ts`), so that one's installer stays at its address and a release a failed publish left in part never takes its place; the page's own downloads are `pnpm site:upload`'s, and offering the previous one there is the site's (`docs/not-done.md`).

## A rehearsal, before the real keys exist

A test build is one made with `MATTER_TEST_SITE` set to the server it fetches its updates from. Only a test build may be packaged while a real key is unset, and only with throwaway keys given as `MATTER_TEST_RELEASE_KEYS`, a JSON object of key ID to public half: its loader trusts those and nothing else, its artifacts say `test` in their names, and it never reads the real feed. A test build trusts no marketplace key of its own: built from a checkout whose marketplace keys are unset, it reads nothing of Matter's own marketplace, and a rehearsal needs none. `pnpm release` refuses a production release, signed for Matter's site or uploaded, while every release key isn't made or no marketplace key is set (`refuseProduction`, `scripts/release-files.ts`); a test build signed for its own server is no production release, so neither refusal stops it. `pnpm release` signs test builds only for exactly the server each was built for, as its `dist/test-site` records it (`--site` must be that address, or it stops naming both), against their own keys, and never uploads them. A production `pnpm package` or `pnpm release` stays refused while a real key is unset.

To rehearse release A updating to release B:

1. Make a throwaway pair outside the repository, and note its public half: `node -e 'const {generateKeyPairSync}=require("node:crypto");const p=generateKeyPairSync("ed25519");require("node:fs").writeFileSync("/tmp/test-1.pem",p.privateKey.export({format:"pem",type:"pkcs8"}),{mode:0o600,flag:"wx"});console.log(p.publicKey.export({format:"jwk"}).x)'`.
2. Pick the server's address, such as `http://127.0.0.1:8123`.
3. Release A: `MATTER_TEST_SITE=http://127.0.0.1:8123 MATTER_TEST_RELEASE_KEYS='{"test-1":"<public half>"}' MATTER_VERSION=<A's hour> pnpm package`, then install the app it made.
4. Release B, from the change to rehearse (a new home format among them), with the same three settings and a later `MATTER_VERSION=<B's hour>`, into another folder (`--release`, or move `release/` aside first).
5. Sign B for the server: `pnpm release --key test-1=/tmp/test-1.pem --site http://127.0.0.1:8123 --release <B's release folder> --out <served folder>`, and serve `<served folder>` at that address, so `/updates/<platform>/latest.json` is B's.
6. Start A with its own home, `MATTER_HOME=$(mktemp -d)`: it checks the server, downloads B, and restarts into it at the person's press. Remove the key file and the homes after.

### The first release's update and restore

`pnpm rehearse` runs what the first public release must survive when a later one changes the home's format: A updating to B, and A taking the home back when B fails. Its B is A with `HOME_FORMAT` raised to 8 (and `MIN_HOME_FORMAT` 7) and a migrating start written to the writer's contract ([updates](architecture/updates.md#frozen-from-the-first-public-release)). That start snapshots `view-preferences.json`, `search-index.json` and `quarks/notes`; it changes the settings file's shape, creates `search-index.json`, moves the quark's files into `quarks/notes/v8/` and changes its SQLite database, whose last row is still only in the write-ahead log. Then it raises `home.json` and commits. B also reads `MATTER_REHEARSAL_B=<die|fail>:<before-header|after-header>` and dies (SIGKILL) or fails its start at that point. No release ships that switch, and run 1 checks exactly those changes.

    pnpm rehearse --app <A's app folder> --served <served folder> --site http://127.0.0.1:8123

On Linux it starts an X display of its own (Xvfb) for Matter to draw on, and pictures only that display. On macOS and Windows, Matter's windows show on the session's own screen. Over ssh on Windows that is a desktop nobody sees. Matter starts there without a GPU (Chromium logs `GPU process exited unexpectedly: exit_code=34` a few times and goes on), and its pages still draw, so the script pictures them over DevTools. Matter's native boxes are no pages and aren't pictured outside Linux; there the logs, the home's records and its hashes are the evidence. A program there has no window to close, and Windows refuses `taskkill /PID` without `/F` for every program. So the script asks each Matter it started to quit over the DevTools port it opened it with: `Browser.close`, which Electron answers with `app.quit()`'s own path, as it does SIGTERM on Linux and macOS (`scripts/quit-matter.ts`). `pnpm package`'s check asks the same way. A box Matter shows that doesn't end within a minute of being asked is ended by force by its ID, and the run says so in a note; the rehearsal then opens Matter itself, as a box ended by force opens nothing. A's app folder is the one `pnpm package --dir` made: `release/linux-arm64-unpacked`, `release/mac-arm64/Matter.app`, `release/win-unpacked` or `release/win-arm64-unpacked`. B is packaged without `--dir` on macOS and Windows, as `pnpm release` signs its installer beside its code. On Windows, check out with `core.autocrlf=false`, as CI does, so the fixtures and the home the script makes hold the repository's own bytes. The deepest path the rehearsal makes under `%TEMP%` was 251 characters there, close to Windows' 260. With a longer user name, set `TEMP` and `TMP` to a short folder of the rehearsal's own for its session, which the script then takes as the system's temporary folder. The test server, Matter and its DevTools port listen on 127.0.0.1 alone, so Windows' firewall asks nothing, and nothing needs elevation. The script serves `<served folder>` itself, on 127.0.0.1 only, at `--site`'s port. Everything it makes goes in one folder inside the system's temporary folder, a copy of A among it. It refuses a home anywhere else, and removes the folder at the end unless `--keep`. With `--keep`, the folder's `evidence/` keeps each start's log and the pictures. `--runs 2,3` runs only some, and `--large-mib` sizes run 4's tree (2048 by default). A whole rehearsal takes about 10 minutes on a fast disk. On an older Windows laptop, B's `pnpm package` (with its installer and zip) took about 20 minutes, A's with `--dir` about 11, and the rehearsal at `--large-mib 512` about 23, peaking near 11 GB. There, 512 keeps run 4's proof, as the restore is still killed partway, and saves most of an hour over 2048. Plan on about 16 GB free: the work folder ends at about 6.5 GB (a copy of A, and each run's home kept until the end), run 4 adds about three times `--large-mib` while it runs (the tree, and B's snapshot of it at each of its two tries), and the packaged builds sit beside it.

It makes a format-7 home from `tests/fixtures/home-format-7` (settings changed from their defaults, and a conversation), adds the quark's stored notes, 64 MiB of its attachments and its database, and starts A on it once with nothing served. Once A's kit is made the home is A's own. A then downloads B into a copy. Each run starts from a fresh copy at one path for every run. A's launchers, `mcp.json`, the kit's links and the development packages name the home's path, and A rebuilds them at a new path, which a comparison across paths would count as differences. It compares the home outside `backups/`, `logs/`, `app/`, `home.lock`, `processes.json` and `electron/` (Chromium's own folder, which every start writes) with the home before B, byte for byte. Node's compile cache of B's own code, which B's processes add under `cache/compile/` before B migrates, is listed as a note:

1. B good: A finds B and downloads it. Open Review under the mark, leave only this computer's Matter update ticked and update. B migrates and opens. The data is in B's shape and B's start record is good. `migrating.json` is gone once B's good start is on disk, and its snapshot stays and reads as valid. A's own server refuses the home (`HOME_FORMAT_MISMATCH`) without changing it.
2. B dies before the header rises. Its failed start shows a box, and quitting the box opens Matter again by itself, for B's second try. After the second, Matter opens A, which shows the restoring notice (pictured over the debugging port when the restore lasts long enough) and puts the home back byte for byte. `migrating.json` is gone, every snapshot is as B wrote it, the row only the write-ahead log held is back, and B's start record is bad.
3. The same, with B dying after the header rose and before its commit.
4. A's server is killed with part of a large tree put back. That start fails, and the next one finishes the restore.
5. The snapshot is removed while B's second box shows. The start Matter opens after it refuses, naming the home and the backup, with Get Matter beside Quit. From B's box to that refusal only B's own quit writes (Chromium's lock files, and the log's line that Matter opens again), and a refused start of the script's own changes nothing in the whole home.
6. B is still served after a restore. The run records what Settings → About and the mark's menu say, whether A offers B again, and what the loader records of B.

It prints each start's command and each check, then a table of the runs. It exits 1 when a run fails.

On macOS, Matter's failed-start and refusal boxes are modal (AppKit's `runModal`). While one is up, DevTools may not answer and a quit waits for the box. So the rehearsal ends a box that holds its quit by force once its minute is up, says so in a note, and opens Matter again itself. A person presses OK, and Matter opens again by itself. A Matter that quits from its box opens again on the same DevTools port within a moment. The rehearsal follows that one start by its process ID and port, and never sends a quit meant for the last one to the next. The kit's archive is packed there with `--no-mac-metadata` (`kitArchiveArgs`, `src/installer/kit.ts`). Without it, macOS's tar writes each file's extended attributes, such as the `com.apple.provenance` macOS gives downloaded files, as `._` entries that unpack as files of the kit. On an Apple silicon Mac, `pnpm package` took about 2 minutes for each of A and B, and the rehearsal about 15 minutes at the default `--large-mib`, peaking at 24 GiB. macOS asked for no permission, and the ad-hoc signed apps ran.

It has passed on Linux, on macOS, and over ssh on Windows, with test builds signed by a throwaway release key: the update, the restore and the refusal. It doesn't cover:
- the installer path: B runs on A's Electron, so A updates to it by its code, never by its installer;
- a kill of the whole app as a power cut would: B's deaths end its server's process, and the shell lives on to count them;
- a real installed app updating with the production keys, from a notarised macOS build or a code-signed Windows installer: the Mac's signed path is built and has not run with a real certificate yet, and the Windows installer is not code-signed yet.

One thing still wants a person at a real screen on Windows and macOS: run 5's refusal box, a native box the script reads by its words on stderr but pictures only on Linux. Rehearse with `--keep`, then start A on run 5's kept home, whose backup is gone, from the work folder the first line names: on Windows, `$env:MATTER_HOME = '<work>\homes\run5'; & '<work>\app\Matter.exe'`; on macOS, `MATTER_HOME='<work>/homes/run5' '<work>/app/Matter.app/Contents/MacOS/Matter'`. The box should be titled "Matter couldn't start". It should say the update was interrupted and no usable backup was found, name the backup's folder and the home, and offer Get Matter beside Quit. Get Matter should open the download page in the browser. Quit, or closing the box, ends Matter and changes nothing in the home.

## Traps

- Cloudflare's own count of the bucket's size lags by hours: `pnpm release:bucket clean` says what is kept.
- GitHub sometimes fails Electron's downloads (504). Release keeps them in its cache; by hand, check a downloaded zip against `node_modules/electron/checksums.json` before using it. On GitHub, re-run the failed job.
- Under emulation (linux-x64 on arm64), the package check fails at the app's first start, which has no GPU process. Run the check on its own with `--disable-gpu --in-process-gpu`.
