# Third-party notices

Bundled npm packages' licence notices are generated into every build from what reached the bundler's outputs (`dist/THIRD-PARTY-NOTICES.txt` in the app, and `matter/THIRD-PARTY-NOTICES.txt` in a built quark package).
Unbundled packages, in the app's `node_modules` and in the kit quarks are built with (`artifacts/kit/kit.tgz`), carry their own licence files, but for those named under [Unbundled packages that ship no licence file](#unbundled-packages-that-ship-no-licence-file); this file keeps those, adapted code, icons and dependencies loaded outside the bundle.

One bundled package in Matter is taken under EPL-2.0: `elkjs` 0.12.1, pulled in unmodified through Mermaid's optional ELK diagram layout.
Its licence text travels in `dist/THIRD-PARTY-NOTICES.txt`, and its upstream source is at https://github.com/kieler/elkjs.git.

Matter adapts code from these projects. A file adapted from one says so on its first line.

Claude's engine runs Anthropic's Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`), which isn't distributed with Matter and isn't under its licence. Matter downloads the version it pins from npm, under Anthropic's terms (https://code.claude.com/docs/en/legal-and-compliance), only when the person uses Claude on that computer: sending to it in a conversation (a fork's first message, a schedule's run and a quark's message among them), choosing it in a picker, a new conversation's box or Matter's first open, a helper or quick answer on it, or Try again after its download failed. Starting Matter, and seeing Claude listed in Settings or a picker, download nothing. Matter's source uses the package's types, and its tests run against it, as a development dependency only.

## Chord

`src/state/delta/`'s operations and their applier (`index.ts`), `json.ts` and what `record.ts` says of it are adapted from Chord (`@earendil-works/chord` 1.0.4, https://github.com/earendil-works/pi, `packages/chord`).

```
MIT License

Copyright (c) Earendil Works

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Lucide

The shapes of Matter's glyphs that carry a well-known meaning (`src/ui/icons.tsx`), and the example quarks' icons in `templates/examples/`, all but `stored`'s, are Lucide's (https://lucide.dev, lucide-react 0.577.0). The starter's icon, `templates/quark/icon.svg`, is Matter's own.

```
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2026 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2026.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The MIT License (MIT) (for portions derived from Feather)

Copyright (c) 2013-2026 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Integration icons

The marks in Providers come from the ChatGPT, Claude and Google directories and installed Antigravity plugins. Each mark belongs to its owner and identifies its service.

## T3 Code

The Settings rows and folds, the message box, the agent picker and Claude's and Codex's icons (each mark is its owner's, used to name it), the chat timeline's layout and its rail of messages, turn folds, work rows, message folding and visibility choices, a streaming code block's lines drawn one by one, the OpenCode driver's permission postures and subagent reports, the Pi driver's RPC connection, its tool gate and its handling of Pi's quirks are adapted from T3 Code, commit 23e3465e; Antigravity's icon, its native command fields, its model and thinking options and its sign-in's link and code checks, and the carrier of another computer's loopback (its route, its listener's checks and its session's proxy rules) from its commit 5793cadee; the reading of Antigravity's usage limits from `agy usage` (`src/agent/drivers/antigravity-limits.ts`) from its commit 2674f6dca; the server's file validators and compression rules from its commit 031dd1a8; the reading of Antigravity's records of its subagents from its commit a05a8518f; the reading of Antigravity's native session database error steps and quota reset times (`src/agent/drivers/antigravity-outcome.ts`) from its commit df2cbe396.

OpenCode's and Pi's icons are as the public ACP agent registry publishes them (OpenCode and Pi are MIT); each mark is its owner's, used to name it.

https://github.com/pingdotgg/t3code

```
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Floating UI

`src/renderer/observe-page-move.ts` adapts `observeMove` from `packages/dom/src/autoUpdate.ts` (https://github.com/floating-ui/floating-ui).

```
MIT License

Copyright (c) 2021 Floating UI contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Fonts and KaTeX's stylesheet

The page's fonts are kept in `src/renderer/assets/fonts/` and copied into `dist/renderer/assets/fonts/`, each with its SIL Open Font License 1.1 text and copyright beside it (`<font>-OFL.txt`), which travel with it. KaTeX's stylesheet and fonts, which the build copies into `dist/renderer/assets/katex/`, are KaTeX's (MIT), whose licence `dist/THIRD-PARTY-NOTICES.txt` carries.

## Unbundled packages that ship no licence file

The app carries these as npm installed them, in its own `node_modules` or in its kit's (`artifacts/kit/kit.tgz`), and their packages hold no licence file of their own.

Each platform's companion package holds the compiled program of the package that installs it, is published from that package's repository under its licence, and is covered by the licence file the parent carries beside it. Which companion the app carries depends on the platform it was made on:

| Companion | Where it is | Licence | Covered by |
| --- | --- | --- | --- |
| `@esbuild/<platform>` 0.28.2 | the kit | MIT | the kit's `node_modules/esbuild/LICENSE.md`, esbuild's (https://github.com/evanw/esbuild, whose `npm/@esbuild/<platform>` folders are these packages) |
| `@koromix/koffi-<platform>` 3.3.7 | the app and the kit | MIT | `node_modules/koffi/LICENSE.txt`, Koffi's (https://github.com/Koromix/koffi) |
| `@rolldown/binding-<platform>` 1.2.16 | the kit | MIT | the kit's `node_modules/rolldown/LICENSE` and `THIRD-PARTY-LICENSE`, Rolldown's (https://github.com/rolldown/rolldown, whose `packages/rolldown` builds the binding), installed with Vite |

These take their licence text from `third-party-licences/`, which the app carries; each file's first line says where its text was taken from:

| Package | Where it is | Licence | Text |
| --- | --- | --- | --- |
| `@npmcli/agent` 5.0.2 | inside `npm`, in the kit | ISC | `third-party-licences/@npmcli+agent@5.0.2.txt` |
| `@sigstore/verify` 4.1.0 | inside `npm`, in the kit | Apache-2.0 | `third-party-licences/@sigstore+verify@4.1.0.txt` |
| `proxy-agent-negotiate` 1.1.0 | inside `npm`, in the kit | MIT | `third-party-licences/proxy-agent-negotiate@1.1.0.txt` |
| `spdx-exceptions` 2.5.0 | inside `npm`, in the kit | CC-BY-3.0 | `third-party-licences/spdx-exceptions@2.5.0.txt` |
| `spdx-license-ids` 3.0.23 | inside `npm`, in the kit | CC0-1.0 | `third-party-licences/spdx-license-ids@3.0.23.txt` |
| `saxes` 6.0.0 | under `jsdom`, in the kit | ISC | `third-party-licences/saxes@6.0.0.txt` |
| QuickJS (quickjs-ng) | inside `quickjs-wasi`'s `quickjs.wasm`, in the app, whose own licence is `node_modules/quickjs-wasi/LICENSE` | MIT | `third-party-licences/quickjs-ng.txt` |
