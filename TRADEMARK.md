# Trademark

The [MIT licence](LICENSE) covers Matter's code. It grants no right to the project's name, or to the app's logo and icons.

## What this covers

- The name "Matter Manipulation".
- The Matter app's own logo and icons: the lattice mark (`src/renderer/assets/logo.png`), the desktop app's icons (`src/shell/matter.icns`, `src/shell/matter.png`) and the phone apps' icons.

It does not claim the bare word "Matter". This project is unrelated to Matter, the smart-home standard.

## Forks and your own builds

You may fork, change, build and share the code under the MIT licence. A copy you build for your own use may keep Matter's name and icons. Anything you publish or distribute, such as a fork, a custom build, a package, a store listing or a site, takes its own name and its own icons, and must not present itself as the official build of Matter. A fork may not use:

- the name "Matter Manipulation";
- "Matter", the app's own name, as the name of a different build, including in a name such as "Matter Fork" or "Matter Plus";
- the logo or icons listed above.

Describing where your project comes from is fine: "a fork of Matter", "based on Matter's code", "works with Matter".

## Making your own build

These are the places a fork changes so that its build is its own.

| What | Where | Why |
| --- | --- | --- |
| The app's name and ID | `MATTER_PRODUCT_NAME` and `MATTER_APP_ID` in `src/shell/app-id.ts`, and `productName` and `appId` in the `build` block of `package.json` | The ID is the bundle ID on a Mac and ties notifications to the Start menu on Windows. `tests/app-id.test.ts` keeps each pair equal. |
| The icons | `src/shell/matter.icns` (Mac), `src/shell/matter.png` (Linux and Windows), `src/renderer/assets/logo.png` (the mark in the window, and the art of the running app's icon: the Dock's on a Mac, the window's elsewhere), the copy of that mark inlined in `src/contract/plain-page.ts`, and the phone apps' icons, `phone/android/src/main/res/drawable-nodpi/matter_icon.png` and `phone/ios/Assets.xcassets/AppIcon.appiconset/AppIcon.png` | These are the marks this page covers. |
| The update origin | `MATTER_SITE` in `src/updates/site.ts` | An installed app looks there for `latest.json` and for each update. |
| The release keys | `RELEASE_KEYS` in `src/updates/release-keys.ts`: one public key for each key ID, `release-1` and `backup-1` | The app takes only updates signed with one of these keys, and `pnpm package` and `pnpm release` refuse while any is unset. Make each pair with `pnpm release:key --id <key ID> --out <file outside the repository>`, and sign your releases with `pnpm release --key <key ID>=<file>` ([`docs/releasing.md`](docs/releasing.md#the-release-keys)). |
| The home folder | `matterHome` in `src/home/home-path.ts`: `~/.matter`, unless `MATTER_HOME` is set | A fork that keeps it, installed beside Matter, opens the person's own Matter home, with their quarks, conversations and secrets. |
| The official marketplace | `OFFICIAL_OWNER` and `OFFICIAL_REPOSITORY` in `src/sdk/marketplace.ts`, and its listing's keys, `MARKETPLACE_KEYS` in `src/installer/official-listing.ts` | Every build lists this marketplace first, as its own, and reads it and the quarks it lists through the site `MATTER_SITE` names. It reads only a listing signed with one of those keys, and `pnpm release` refuses while none is set. |
| The phone apps' IDs | `applicationId` in `phone/android/build.gradle`, and `PRODUCT_BUNDLE_IDENTIFIER` in `phone/ios/MatterPhone.xcodeproj/project.pbxproj` | These name the app in each phone's system and store. |
