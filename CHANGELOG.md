# Changelog

Notable changes, newest first.

## Unreleased

Matter's first public Alpha. Changes are recorded here from this release on.

- Open on a call's card or a held item brings the quark's window you were in last to that item, rather than opening a second window beside it. After an approval, the newest task's card shows open, with its items' previews; an older card in a conversation shows its preview at a press on its chevron. On a narrow page the window's title pill ends with a chevron that says it opens the window's actions, takes more of the row before its title is cut, and no longer has a hairline after it. In a light theme a tiled window keeps at least 80% of its colour under thin glass, so its title and words read over a dark background. With Solid glass a window no longer pays for a backdrop filter, which cost about a core per maximized window under software drawing. The kit has a `redo` glyph, Undo's pair.
- A quark window's title row ends with its ?, then the view's own panel buttons beside the right panel's, as one group. The kit has two glyphs for them, `squareMenu` and `panelBottom`. Above a message box, the helpers at work show one mark per engine, the opened list's head shows none, and a helper on another computer shows that computer's glyph, named under the pointer or, on a phone, by a tap; so does its row where it was started, which no longer names the computer in words.
- Matter is tried with Claude Code 2.1.336 (its SDK 0.3.336), Codex 0.174.0 and Antigravity 1.5.24. Antigravity's limits in Usage are what `agy usage` says, from Antigravity 1.5.22 on, and an older one is told to update to see them: Matter no longer reads Antigravity's sign-in or asks Google itself. An app on an MCP server Codex starts on first use opens.
- A Claude that is signed in is no longer offered Sign in when it reports no e-mail.
- The Release workflow builds, tests and signs Matter's Android app while `ANDROID_RELEASE` is `on`, and fails when the APK's certificate isn't the one in `ANDROID_CERT_SHA256`. A release published with **Offer the Android APK on the site's download page** ticked puts the APK on the download page. The app targets Android 16 (API level 36).
- The Release workflow uploads the iPhone app to TestFlight when `IOS_RELEASE` is `on` and **TestFlight** is ticked.
