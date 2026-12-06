# Changelog

Notable changes, newest first.

## Unreleased

Matter's first public Alpha. Changes are recorded here from this release on.

- The first open's intro goes from your name straight to the word: the dust gathers into "Matter" and "Yours to shape", with the galaxy already at rest in the title bar, and Next shows about four seconds on. Picking a particle, the dive into it, the star's life to a galaxy and its lines are gone, and the still card says only "Matter" and "Yours to shape".
- A quark's tool may say its pictures are for the agent (`picturesFor: "agent"`), as a tool the agent checks its own work by: they reach the model as before and no longer show large in the conversation (kit 2026.12.06.08).
- An item open beside a conversation goes to the newer one its quark says supersedes it, a newer version or round, by itself and again for the one after: a gluon's `describe` may answer `newer` (kit 2026.12.06.08).
- Matter reads a quark's files and Claude's SDK, unpacks its update and packs a release with tar 8.1.3, which fixes nineteen advisories against tar 7; tar 7 is left only in packaging's electron-builder and node-gyp and in the npm Matter ships.
- Open on a call's card or a held item brings the quark's window you were in last to that item, rather than opening a second window beside it. After an approval, the newest task's card shows open, with its items' previews; an older card in a conversation shows its preview at a press on its chevron. On a narrow page the window's title pill ends with a chevron that says it opens the window's actions, and no longer has a hairline after it. In a light theme a tiled window keeps at least 80% of its colour under thin glass, so its title and words read over a dark background. With Solid glass a window no longer pays for a backdrop filter, which cost about a core per maximized window under software drawing. The kit has a `redo` glyph, Undo's pair.
- A new conversation's box gets its agent ready as it opens, so Claude's models show before the first message, which goes on the model picked. Before, Claude's one-time download waited for that message, which ran on the default model.
- Matter's agent uses an installed quark that fits a plain ask before building a new one.
- Matter's card turning an allowed action on shows where a file goes whole, in a line of its own, first, and names every value by its own key.
- Installing a quark from another source that builds the same package shows its new source at once, and tells the agent that only the source changed and that its allowed actions are turned off until the person turns them on again. `matter_quark_install` says that a marketplace list's pin takes the full commit hash.

- A quark's state that a window stops watching lets go in the quark's process too: it no longer keeps sending that state's changes, and the window may watch it again under the same name.
- On Windows, a `MATTER_HOME` typed in another letter case than the disk's, or through a link, is the same home to the kit's commands: installing a quark no longer fails with `KIT_HOME_MISMATCH`. A quark's build that Matter's own kit or home refused, linking the quark to the kit or building it, fails with that failure (`KIT_UNAVAILABLE`, `KIT_HOME_MISMATCH`): for a quark written for an older kit, never as "Needs an update for this Matter".
- A quark's settings page asked for by `client.openSettings("<id>")` or a setup link is scrolled to each time it is asked, the first page too, and again as the pages above it first draw, until the person scrolls with the wheel, touch or keys, or grabs the scrollbar: Code's **Cleanup settings** opens Settings at Storage, no longer at Connections.
- Ctrl+Q quits Matter on Windows, as it does on Linux and Cmd+Q does on a Mac.
- A Codex model OpenAI doesn't offer a ChatGPT account says "This model isn't offered for your account. Choose another model", in place of OpenAI's raw answer.
- The install page's summary names the Android app.
- The guide to building quarks has a design topic (the ten-second test, one layout for every quark that keeps items, no intro), and its quality, tools, cards and gluons topics say how to walk a quark before release, keep its tools' text lean, word its skill so agents find it, and put quick acts in its card and gluon pane in the conversation.
- A quark window's title row ends with its ?, then the view's own panel buttons beside the right panel's, as one group. The kit has two glyphs for them, `squareMenu` and `panelBottom`. Above a message box, the helpers at work show one mark per engine, the opened list's head shows none, and a helper on another computer shows that computer's glyph, named under the pointer or, on a phone, by a tap; so does its row where it was started, which no longer names the computer in words.
- Matter is tried with Claude Code 2.1.336 (its SDK 0.3.336), Codex 0.174.0 and Antigravity 1.5.24. Antigravity's limits in Usage are what `agy usage` says, from Antigravity 1.5.22 on, and an older one is told to update to see them: Matter no longer reads Antigravity's sign-in or asks Google itself. An app on an MCP server Codex starts on first use opens.
- A Claude that is signed in is no longer offered Sign in when it reports no e-mail.
- The Release workflow builds, tests and signs Matter's Android app while `ANDROID_RELEASE` is `on`, and fails when the APK's certificate isn't the one in `ANDROID_CERT_SHA256`. A release published with **Offer the Android APK on the site's download page** ticked puts the APK on the download page. The app targets Android 16 (API level 36).
- The Release workflow uploads the iPhone app to TestFlight when `IOS_RELEASE` is `on` and **TestFlight** is ticked.
- The Release workflow publishes a tested Publish-off run's own builds, unchanged, given its ID as `from_run` within the day they are kept and from the same commit as the publishing run, refusing a version older than the one the site serves, and caches Package android's Gradle downloads between runs, so a run that finds them cached fetches nothing of them from Maven Central. With `MAC_NOTARIZE=required`, a Publish-off run stops too when its Mac app would be ad-hoc.
