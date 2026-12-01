# Matter on iPhone

Scan or paste the link from Settings → Connections on the computer. Matter checks reachability in a ten-second request before showing the four digits. Match them and approve there. The approval request can wait up to 130 seconds. The shell keeps each session in this iPhone’s Keychain and can reopen the last verified page offline. If the computer ends the session, pair again at the same address with a fresh link. If the saved page fails verification, Try again fetches it from a paired computer.

The shell checks the [private network address rule](../README.md) when reading a link and before requests to a computer. Unreachable computers stay on the roster. When a computer refuses the session, the iPhone saves the row without its credential.

The app icon (`Assets.xcassets/AppIcon.appiconset`) is the desktop icon's artwork. iOS draws the Matter mark in the system palette. The first app view keeps the mark in place and uses the last page colour if one was saved. If checking a kept page takes more than 400 ms, the pairing screen shows waiting dots. If the page's entry module fails to load or run, the pairing screen offers **Try again**. With every computer away, it reopens the kept page if there is one. The first reachable computer in roster order supplies a replacement when no reachable computer offers the shown page. The page can request the same check with `computers.refresh()`.

## Build and test

Use Xcode and Node 24. Run from `phone/ios`.

```sh
xcodebuild -scheme MatterPhone -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath .build -jobs 2 build
xcodebuild -scheme MatterPhoneTests -destination 'platform=macOS' \
  -derivedDataPath .build -jobs 2 -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO test
```

The simulator target embeds its Keychain identity during linking. Xcode seals the simulator bundle’s launch resources with an ad hoc signature.

Set `MATTER_NODE` to Node’s absolute path if Xcode’s build environment cannot find it. XCTest runs the protocol and cache logic in a hostless macOS bundle against Android’s fingerprint fixture.

The web view extends under the system bars. `viewport-fit=cover` exposes the safe-area insets, and the keyboard layout guide changes the web view’s height when the keyboard opens.

## Phone controls

The page gets iOS default path availability from `NWPathMonitor` at startup and when it changes, without making a network request. A path that goes to another kind of link with no loss between (Wi-Fi to mobile data) is told as online again. At every path change, and on return to the foreground, later control requests go on a new session, with new connections, and those under way finish on the old one. Checking whether an active VPN alone keeps the path satisfied in airplane mode requires an iPhone. Run `node --test phone/network.test.mjs` from the repository root to check the bridge. iOS handles touch feedback and the photo, file and camera pickers. Pairing gives feedback when a computer is added or refused.

The share sheet takes text, links and files the app serves. File copies live in the app’s cache until the sheet closes. The app supports outgoing shares. HTTP, HTTPS and mail links can open outside Matter when iOS has a handler.

## Simulator pairing

Run the test Matter on this Mac’s loopback with a fresh home. Use its door’s local HTTP port and the exact HTTPS origin from its pairing link, including any nondefault port. Create your own simulator and pass only its ID to `simctl`.

```sh
xcrun simctl install "$sim" .build/Build/Products/Debug-iphonesimulator/MatterPhone.app
xcrun simctl launch --terminate-running-process "$sim" com.mattermanipulation.phone.debug \
  --debug-reach "$origin=$port"
```

Paste the link, check the digits, and approve in Matter. The override sends this origin’s requests to `http://127.0.0.1:$port` and gives the page a loopback `ws:` door. Relaunch without `--debug-reach` to clear it. Safari’s Develop menu lists both debug web views while they are open. Release builds use the paired HTTPS addresses and have inspection disabled.

`--pairing-preview dark:waiting` shows the shared screen with fictitious data. Choose `light` or `dark` and `pair`, `keyboard`, `waiting`, `scanner`, or a failure code. The simulator reports the camera unavailable. Camera scanning requires an iPhone. iOS grants the user-assigned device name only to apps with Apple’s device-name entitlement. Matter uses the name `UIDevice` supplies.

## Page downloads

A new page starts with the verified bytes copied from kept pages. The pairing screen counts those bytes in its progress. For every new page, iPhone fetches `/` with its current policy and keeps the stored headers of other files reused at the same path. See the [shared page rules](../README.md).

## Files Matter can reuse

The iPhone keeps complete immutable answers by their exact address. A reload can read the kept bytes even when WebKit sends validators. Only `Range` and `If-Range` affect how a kept answer is read. A file the computer marks `no-store` is fetched on every request. Kept answers use up to 64 MiB of the iPhone’s cache, with up to 16 MiB per body. Removing a computer or learning that it refused the phone’s session cancels its requests and clears its kept answers. Closing or replacing the page cancels the document’s requests. If iOS ends the web content process, Matter reloads the verified page.

Debug builds log `forwarded kept` or `forwarded fetched` with `first_byte_ms` in the `forwarded answers` log category. Answers without a body byte show `first_byte_ms=none` and `elapsed_ms`.
