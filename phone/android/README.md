# Matter on Android

Open Settings → Connections on the computer and choose **Pair a phone**. Scan its code in Matter or paste the pairing link. Matter checks reachability in a ten-second request before showing the four digits. Match them on the computer and allow the phone there. The approval request can wait up to 130 seconds. Android keeps a separate session for each computer and excludes those sessions and kept pages from backup and device transfer. When the welcome screen offers to forget a refused or replaced computer, it also offers to pair again. A fresh link replaces the row at that address.

The shell checks the [private network address rule](../README.md) when reading a link and before requests to a computer. Unreachable computers stay on the roster. When a computer refuses the session, Android saves the row without its credential. Pair again with a fresh code from that computer.

At start, the app checks the paired computers' page fingerprints. With a kept page, it checks again on return to the foreground and when the network comes back. Any reachable match keeps the page open. With no match it uses the first reachable computer in roster order. The page can request the same check with `computers.refresh()`. It opens the last shown copy offline, including after the last computer is removed. New downloads must match the server’s content fingerprint before they can open. A failed update leaves the kept page as it was. Without a kept page, the welcome screen shows the failure and offers **Try again** when a retry can help.

The launcher icon (`drawable-nodpi/matter_icon.png`) is the desktop icon's artwork. Android’s launch window uses the system’s light or dark palette and shows the Matter mark. The app restores the last page colour before it draws its own first frame. If checking a kept page takes more than 400 ms, the pairing screen shows waiting dots. If the page's entry module fails to load or run, the pairing screen offers **Try again**. With every computer away, it reopens the kept page if there is one. If Android ends the renderer, the shell retires the old document and reopens the kept page in a new WebView.

Matter's page can open the same pairing screen from Computers. Closing it returns to the open page. System Back leaves the app if the current page answers that it handled nothing, or if the same page leaves two Back presses unanswered. Back has no effect while a navigation is pending.

From Android 14 on, a swipe from the edge tells the page how far it is with `window.matterBackPreview?.(progress)`, 0 to 1, and `null` once it is cancelled. The Back that commits is `window.matterBack()`, once, as for a button. While the page says Back would leave the app (`window.matterDevice.backLeaves(true)`), the shell leaves Back to Android, which shows its own way home. The page says `false` as soon as Back has something to do again. A page that never says it is asked at each Back. `BackGesture.kt` holds this. Older Android versions tell an app nothing until Back commits, so `res/values*/back.xml` turns it on from 14.

For forwarded resources of 2 GiB or more, WebView adds `Content-Length: 0` alongside any `Content-Length` from the computer.

The shared screen and its style generator live in `phone/pairing/`. Run `node phone/pairing/prepare-pairing.mjs <assets>` from the repository root to generate the screen bundle.

## Page downloads

The pairing screen shows the download while Matter checks kept files. Its first percentage includes the verified bytes copied from those files. For every new page, Android fetches `/` with its current policy and keeps the stored headers of other files reused at the same path. See the [shared page rules](../README.md).

## Kept resources

Android keeps whole forwarded GET answers marked `immutable` by the computer. It asks the computer for `no-store` files every time. GET, HEAD and single byte ranges can read a kept answer by its full address. WebView interception cannot return a 304, so reloads can read the kept bytes as a 200 even when they send a matching validator.

The app's cache holds up to 64 MiB, with a 16 MiB limit per body. It evicts the least recently used answer first. Removing a computer or learning that it refused the session clears its kept answers and ends its pending requests and streams. Reloading cancels the old document’s native requests.

If the cache fails, forwarded resources come directly from the computer.

In a debug build, `adb logcat -s MatterPhone:D` shows `forwarded kept` or `forwarded fetched` with `first_byte_ms` measured from the request to the first returned byte. Responses that hand over no bytes show `first_byte_ms=none` and `elapsed_ms`.

## Network, feedback and attachments

The page gets Android’s default network state at startup and when it changes. A direct default needs `INTERNET` and `VALIDATED`. A VPN needs a non-VPN network with both capabilities on a transport Android reports beneath the VPN. This lets a split-tunnel VPN reach paired computers without validating the tunnel itself. Run `node --test phone/network.test.mjs` from the repository root to check the bridge.

The host frame pads for the keyboard alone and consumes `WindowInsets` so WebView never adds a second copy. The remaining system-bar and display-cutout insets reach both Matter's page and the pairing screen on `:root` as `--matter-inset-{top,right,bottom,left}` (CSS pixels, rounded up) through `bridge.js`, on Android 8 (API 26) through 16: API 30+ reads `WindowInsets.Type.systemBars() | displayCutout()` and `ime()` separately, while API 26–29 separates the bottom keyboard from `stableInsetBottom` (and `displayCutout` on API 28–29). Background art and window grounds fill edge-to-edge behind the bars while chrome, text and controls clear `--compact-*` and `--safe-*`.

From Android 11 on, the shell tells Matter's page how the keyboard moves as it starts to: `window.matterKeyboard?.(heights, page, ms, start)`, the heights of its top over the page's foot, evenly spread over `ms` from `start`, and the page's height without it, in CSS pixels. With no `ms` it is the height the keyboard rests at. The page answers `true` while the field with the focus stands at its foot, as the bar's and a conversation's do: it then moves the field itself and makes the keyboard's room itself, and its height never changes. For any other answer the shell takes the room off the page's height at once, as on older Android versions and for older pages. Insets are sent with the height they go with, and `bridge.js` applies them in the frame that has it.

While a view has its whole page bare (`window.matterDevice.bare(true)`) the system's bars go with the page's own, from Android 11 on; a swipe from an edge shows them for a moment. The insets the page is told are those with the bars there, so nothing under them moves.

Touch feedback follows Android settings and uses at most one pulse per 100 ms. Pairing gives feedback when a computer is added or refused. External links answer whether Android could open them.

WebView refuses a page the clipboard, so `navigator.clipboard.readText()` and `read()` ask the app, for text alone. `bridge.js` asks only at a press, as the browser counts one (`navigator.userActivation`), and the app answers Matter's own page while it is in front with no pairing screen over it, within 5 seconds of a touch or key it saw itself; leaving the app or losing the focus ends that. A screen reader's click reaches the app as neither, so while one explores by touch the app asks for no press of its own. Anything else is refused with the browser's own `NotAllowedError`. From Android 12 on, the system says so when Matter first reads what another app copied.

The Android Sharesheet accepts text, links and files read from Matter's three served origins. Android gives the receiving app time to open the copy, which expires after ten minutes. Matter receives no completion signal from that app.

File fields open Files or the system photo picker when it can apply the field's image filter. Camera capture is available for fields that accept JPEG. Matter asks for camera access when you choose it and keeps the capture until the page closes or reloads so the field can read it again. Android copies Photos selections into the app’s cache while it has the picker’s grant. The page can open the copy again until it closes or reloads. Android uses the picker’s display name when supplied.

## Build and test

Use Java 17, Node 24, Android platform 36 and build tools 36.0.0. Point `ANDROID_HOME` at the SDK and `GRADLE_USER_HOME` at a writable build directory, which also holds the debug signing key. Keep that key: Android refuses a build signed with another over the installed app, which must then be uninstalled and its computers paired again.

```sh
./gradlew testDebugUnitTest assembleDebug
```

The APK is at `build/outputs/apk/debug/matter-android-debug.apk`, with package ID `com.mattermanipulation.phone.debug` so it installs beside a release build. Pass `-PmatterDebugSuffix=.two` to append after `.debug` and build another debug package beside it (`com.mattermanipulation.phone.debug.two`); an empty value still keeps `.debug`.

The scanner uses AndroidX CameraX 1.4.2 (`camera-camera2`, `camera-lifecycle`, `camera-view`) and ZXing core 3.5.3. Both are Apache License 2.0.

## Release build

Use the same SDK and JDK as for debug. From `phone/android`, run `MATTER_VERSION=yyyy.mm.dd.hh ./gradlew assembleRelease bundleRelease` with the release's UTC hour in place of `yyyy.mm.dd.hh`. The hour becomes `versionName`. The number of whole hours since 1970-01-01 00:00 UTC becomes `versionCode`, so each later release hour has a higher code.

Set `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` in the environment or your private Gradle properties. See [Releasing the Android app](../../docs/releasing.md#releasing-the-android-app) for the keystore. The release package ID is `com.mattermanipulation.phone`. The APK is at `build/outputs/apk/release/matter-android-release.apk` and the bundle at `build/outputs/bundle/release/matter-android-release.aab`. Verify the APK with `$ANDROID_HOME/build-tools/36.0.0/apksigner verify --print-certs build/outputs/apk/release/matter-android-release.apk`.

When [Get Matter](https://mattermanipulation.com/#get) offers the Android APK, open it on an Android 8 or newer phone. If Android asks, turn on **Allow from this source** for the browser or file manager that opened it, then choose **Install**. You can turn the permission off again afterward. In Matter, press **Scan the code** and allow camera access, or use **Paste a link instead**.

To update, open a newer APK from the same page and choose **Update**. Android keeps Matter's data, including its paired computers, when the package ID and signing key match. If Android refuses an update because of the signature, get the APK from the source you installed it from. Uninstalling clears the app's local data and means pairing again.

## Development phone

A debug build can route one exact HTTPS origin to phone-side loopback. Write the origin and port to the app's private file, then restart its process. When using `matterDebugSuffix`, use the resulting package ID (such as `com.mattermanipulation.phone.debug.two`) in place of `com.mattermanipulation.phone.debug`.

Modes 0700 and 0600 keep other apps from changing the debug route.

```sh
adb shell "printf '%s\\n' 'https://computer.example:8443' '8443' | run-as com.mattermanipulation.phone.debug sh -c 'umask 077 && mkdir -p files && chmod 700 files && touch files/debug-reach && chmod 600 files/debug-reach && cat > files/debug-reach'"
adb shell am force-stop com.mattermanipulation.phone.debug
adb shell am start -n com.mattermanipulation.phone.debug/matter.phone.MatterActivity
```

The phone speaks HTTP and WebSocket to `127.0.0.1:8443` for that origin. To clear the override, run `adb shell run-as com.mattermanipulation.phone.debug rm files/debug-reach` and restart. The release source set uses HTTPS only.

With the debug activity open, get the app's PID and match it to the WebView socket:

```sh
adb shell pidof com.mattermanipulation.phone.debug
adb shell cat /proc/net/unix | rg 'webview_devtools_remote_<pid>$'
```

Use the PID from the first command in the second. In `chrome://inspect/#devices`, find the WebView under the development phone. The socket is enabled only in debug builds.

For screenshots, the debug activity accepts `--es pairing-preview dark:waiting`. Use `light` or `dark` and one of `pair`, `scanner`, `keyboard`, `waiting`, `getting` or a failure code. These states leave saved computers alone.
