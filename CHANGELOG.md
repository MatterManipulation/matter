# Changelog

Notable changes, newest first.

## Unreleased

Matter's first public Alpha. Changes are recorded here from this release on.

- A quark's settings page asked for by `client.openSettings("<id>")` or a setup link is scrolled to each time it is asked, the first page too, and again as the pages above it first draw, until the person scrolls with the wheel, touch or keys, or grabs the scrollbar: Code's **Cleanup settings** opens Settings at Storage, no longer at Connections.
- Ctrl+Q quits Matter on Windows, as it does on Linux and Cmd+Q does on a Mac.
- A Codex model OpenAI doesn't offer a ChatGPT account says "This model isn't offered for your account. Choose another model", in place of OpenAI's raw answer.
- The install page's summary names the Android app.
- A quark window's title row ends with its ?, then the view's own panel buttons beside the right panel's, as one group. The kit has two glyphs for them, `squareMenu` and `panelBottom`. Above a message box, the helpers at work show one mark per engine, the opened list's head shows none, and a helper on another computer shows that computer's glyph, named under the pointer or, on a phone, by a tap; so does its row where it was started, which no longer names the computer in words.
- Matter is tried with Claude Code 2.1.336 (its SDK 0.3.336), Codex 0.174.0 and Antigravity 1.5.24. Antigravity's limits in Usage are what `agy usage` says, from Antigravity 1.5.22 on, and an older one is told to update to see them: Matter no longer reads Antigravity's sign-in or asks Google itself. An app on an MCP server Codex starts on first use opens.
- A Claude that is signed in is no longer offered Sign in when it reports no e-mail.
- The Release workflow builds, tests and signs Matter's Android app while `ANDROID_RELEASE` is `on`, and fails when the APK's certificate isn't the one in `ANDROID_CERT_SHA256`. A release published with **Offer the Android APK on the site's download page** ticked puts the APK on the download page. The app targets Android 16 (API level 36).
- The Release workflow uploads the iPhone app to TestFlight when `IOS_RELEASE` is `on` and **TestFlight** is ticked.
