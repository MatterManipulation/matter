# Matter on iPhone

Scan or paste the link from Settings → Connections on the computer. Matter checks reachability in a ten-second request before showing the four digits. Match them and approve there. The approval request can wait up to 130 seconds. The shell keeps each session in this iPhone’s Keychain and can reopen the last verified page offline. If the computer ends the session, pair again at the same address with a fresh link. If the saved page fails verification, Try again fetches it from a paired computer.

The shell checks the [private network address rule](../README.md) when reading a link and before requests to a computer. Unreachable computers stay on the roster. When a computer refuses the session, the iPhone saves the row without its credential.

The app icon (`Assets.xcassets/AppIcon.appiconset`) is the desktop icon's opaque 1024 × 1024 artwork. Xcode generates the smaller sizes. [Apple's app icon guidance](https://developer.apple.com/documentation/xcode/configuring-your-app-icon). `LaunchScreen.storyboard` uses the Matter mark and the bundled light and dark window colours. The first app view keeps the mark in place and uses the last page colour if one was saved. If checking a kept page takes more than 400 ms, the pairing screen shows waiting dots. If the page's entry module fails to load or run, the pairing screen offers **Try again**. With every computer away, it reopens the kept page if there is one. The first reachable computer in roster order supplies a replacement when no reachable computer offers the shown page. The page can request the same check with `computers.refresh()`.

## Build and test

Use Xcode and Node 24. Run from `phone/ios`.

```sh
xcodebuild -scheme MatterPhone -configuration Release -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath .build -jobs 2 build
xcodebuild -scheme MatterPhoneTests -destination "platform=iOS Simulator,id=$sim" \
  -derivedDataPath .build -jobs 2 -parallel-testing-enabled NO test
xcodebuild -scheme MatterPhoneTests -destination 'platform=macOS' \
  -derivedDataPath .build -jobs 2 -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO test
```

The simulator target embeds its Keychain identity during linking. Xcode seals the simulator bundle’s launch resources with an ad hoc signature.

Set `sim` to the ID of an iPhone simulator you own. Both test destinations run the same protocol and cache suite in a hostless bundle against Android’s fingerprint fixture. Set `MATTER_NODE` to Node’s absolute path if Xcode’s build environment cannot find it.

The web view extends under the system bars. `viewport-fit=cover` exposes the safe-area insets, and the keyboard layout guide changes the pairing screen’s height when the keyboard opens. Matter’s page hears where the keyboard is while it moves (`window.matterKeyboard`, as on [Android](../android/README.md#network-feedback-and-attachments), one height a frame with `end`, the height it comes to rest at: a finger that drags the keyboard down moves it without its going), and makes its room itself while it answers `true`. Otherwise the room comes off the web view’s height at once. While a view has its whole page bare (`window.matterDevice.bare(true)`) the status bar and the home indicator go, and the safe area stays as it was. The web view gives WebKit no bar to show over the keyboard (`PageView`).

## Distribution

Release uses `com.mattermanipulation.phone`. Debug uses `com.mattermanipulation.phone.debug`. The current target is iPhone with iOS 17 or later. Store setup and TestFlight are in [Releasing the iPhone app](../../docs/releasing.md#releasing-the-iphone-app).

Change the marketing version in `Info.plist` when opening a new App Store version. For each release, `release-version.mjs` writes the build number from the desktop's UTC `MATTER_VERSION`. It counts UTC days from 2020-01-01 (starting at 1) and appends the hour (0–23). For example, `2026.12.01.19` gives `2527.19`. Each later release hour has a greater build number, and the upload keeps both version fields. [Apple's version format](https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleshortversionstring), [build-number format](https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/CoreFoundationKeys.html#//apple_ref/doc/uid/TP40009249-SW18).

To inspect an unsigned device archive, from `phone/ios` with Xcode 27.2 and Node 24:

```sh
work=$(mktemp -d)
MATTER_VERSION=2026.12.01.19 node release-version.mjs > "$work/version.xcconfig" &&
  xcodebuild -scheme MatterPhone -configuration Release -destination 'generic/platform=iOS' \
    -derivedDataPath "$work/build" -xcconfig "$work/version.xcconfig" \
    -archivePath "$work/MatterPhone.xcarchive" -jobs 2 CODE_SIGNING_ALLOWED=NO archive
app="$work/MatterPhone.xcarchive/Products/Applications/MatterPhone.app"
plutil -p "$app/Info.plist"
plutil -p "$app/PrivacyInfo.xcprivacy"
```

The camera permission covers scanning a pairing code and taking an attachment photo. The photo library permission covers choosing an attachment. Release addresses use Tailscale's VPN or loopback, and the shell does no LAN discovery, so it needs no local-network purpose string. `ITSAppUsesNonExemptEncryption` is false. The shell uses system HTTPS, and CryptoKit hashes page bytes for integrity. [Local network privacy](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy), [system encryption](https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations).

The bundled `PrivacyInfo.xcprivacy` declares three required reasons. `C617.1` covers timestamps on files in the app's cache, `35F9.1` covers measuring elapsed time for haptics and request logs, and `CA92.1` covers the app's own defaults for the last page's appearance. [Required-reason APIs](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitype).

## Phone controls

The page gets iOS default path availability from `NWPathMonitor` at startup and when it changes, without making a network request. A path that goes to another kind of link with no loss between (Wi-Fi to mobile data) is told as online again. At every path change, and on return to the foreground, later control requests go on a new session, with new connections, and those under way finish on the old one. Checking whether an active VPN alone keeps the path satisfied in airplane mode requires an iPhone. Run `node --test phone/network.test.mjs` from the repository root to check the bridge. iOS handles touch feedback and the photo, file and camera pickers. Pairing gives feedback when a computer is added or refused.

The share sheet takes text, links and files the app serves. File copies live in the app’s cache until the sheet closes. The app supports outgoing shares. HTTP, HTTPS and mail links can open outside Matter when iOS has a handler.

## Simulator pairing

Build the Debug app with `-configuration Debug`. Run the test Matter on this Mac’s loopback with a fresh home. Use its door’s local HTTP port and the exact HTTPS origin from its pairing link, including any nondefault port. Create your own simulator and pass only its ID to `simctl`.

```sh
xcrun simctl install "$sim" .build/Build/Products/Debug-iphonesimulator/MatterPhone.app
xcrun simctl launch --terminate-running-process "$sim" com.mattermanipulation.phone.debug \
  --debug-reach "$origin=$port"
```

Paste the link, check the digits, and approve in Matter. The override sends this origin’s requests to `http://127.0.0.1:$port` and gives the page a loopback `ws:` door. Relaunch without `--debug-reach` to clear it. Safari’s Develop menu lists both debug web views while they are open. Release builds use the paired HTTPS addresses and have inspection disabled.

`--pairing-preview dark:waiting` shows the shared screen with fictitious data. Choose `light` or `dark` and `pair`, `keyboard`, `waiting`, `scanner`, or a failure code. The simulator reports the camera unavailable. Camera scanning requires an iPhone. iOS grants the user-assigned device name only to apps with Apple’s device-name entitlement. Matter uses the name `UIDevice` supplies.

## Page downloads

A new page starts with the verified bytes reused (hardlinked when possible) from kept pages and fetches missing files in one compressed bundle (`POST /computer/page/bundle`, falling back to per-file requests on older desktops). The pairing screen counts those bytes in its progress. For every new page, iPhone fetches `/` with its current policy and keeps the stored headers of other files reused at the same path. See the [shared page rules](../README.md).

## Files Matter can reuse

The iPhone keeps complete immutable answers by their exact address. A reload can read the kept bytes even when WebKit sends validators. Only `Range` and `If-Range` affect how a kept answer is read. A file the computer marks `no-store` is fetched on every request. Kept answers use up to 64 MiB of the iPhone’s cache, with up to 16 MiB per body. Removing a computer or learning that it refused the phone’s session cancels its requests and clears its kept answers. Closing or replacing the page cancels the document’s requests. If iOS ends the web content process, Matter reloads the verified page.

Debug builds log `forwarded kept` or `forwarded fetched` with `first_byte_ms` in the `forwarded answers` log category. Answers without a body byte show `first_byte_ms=none` and `elapsed_ms`.
