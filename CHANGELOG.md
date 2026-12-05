# Changelog

Notable changes, newest first.

## Unreleased

Matter's first public Alpha. Changes are recorded here from this release on.

- A quark's state that a window stops watching lets go in the quark's process too: it no longer keeps sending that state's changes, and the window may watch it again under the same name.
- On Windows, a `MATTER_HOME` typed in another letter case than the disk's, or through a link, is the same home to the kit's commands: installing a quark no longer fails with `KIT_HOME_MISMATCH`. A quark's build that Matter's own kit or home refused, linking the quark to the kit or building it, fails with that failure (`KIT_UNAVAILABLE`, `KIT_HOME_MISMATCH`): for a quark written for an older kit, never as "Needs an update for this Matter".
- A quark window's title row ends with its ?, then the view's own panel buttons beside the right panel's, as one group. The kit has two glyphs for them, `squareMenu` and `panelBottom`. Above a message box, the helpers at work show one mark per engine, the opened list's head shows none, and a helper on another computer shows that computer's glyph, named under the pointer or, on a phone, by a tap; so does its row where it was started, which no longer names the computer in words.
- Matter is tried with Claude Code 2.1.336 (its SDK 0.3.336), Codex 0.174.0 and Antigravity 1.5.24. Antigravity's limits in Usage are what `agy usage` says, from Antigravity 1.5.22 on, and an older one is told to update to see them: Matter no longer reads Antigravity's sign-in or asks Google itself. An app on an MCP server Codex starts on first use opens.
- A Claude that is signed in is no longer offered Sign in when it reports no e-mail.
- The Release workflow builds, tests and signs Matter's Android app while `ANDROID_RELEASE` is `on`, and fails when the APK's certificate isn't the one in `ANDROID_CERT_SHA256`. A release published with **Offer the Android APK on the site's download page** ticked puts the APK on the download page. The app targets Android 16 (API level 36).
- The Release workflow uploads the iPhone app to TestFlight when `IOS_RELEASE` is `on` and **TestFlight** is ticked.
