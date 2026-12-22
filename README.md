# Matter

Matter is a desktop workspace where you and your agent use the same small apps, called quarks. Install one from the marketplace, ask your agent to build one, or change one to fit how you work.

[Download Matter (Alpha)](https://mattermanipulation.com/#get) · [First open](https://mattermanipulation.com/docs/start/first-open)

![Matter's conversation beside the Slides and Draw quarks](docs/workspace.png)

*One request. The agent makes the deck in Slides and draws what is left on a board in Draw.*

Change any quark from a marketplace to fit you, and still take its updates later: Matter's agent brings each one into your version.

Agents run on engines you already have: Claude Code, Codex, OpenCode, Pi and Antigravity.

## Quarks

Matter's own marketplace offers these quarks, each in a repository of its own. Install one from Matter's **Marketplace** window, or copy its install request for your agent from [the Quarks page](https://mattermanipulation.com/quarks).

<table>
<tr>
<td nowrap width="136"><a href="https://github.com/MatterManipulation/quark-slides"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/quarks/slides-dark.svg"><img src="docs/quarks/slides.svg" width="20" height="20" align="top" alt=""></picture>&nbsp;&nbsp;<b>Slides</b></a></td>
<td>Decks you and your agents make, in PowerPoint’s format.</td>
</tr>
<tr>
<td nowrap width="136"><a href="https://github.com/MatterManipulation/quark-draw"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/quarks/draw-dark.svg"><img src="docs/quarks/draw.svg" width="20" height="20" align="top" alt=""></picture>&nbsp;&nbsp;<b>Draw</b></a></td>
<td>Boards you and your agents draw on.</td>
</tr>
<tr>
<td nowrap width="136"><a href="https://github.com/MatterManipulation/quark-pdf"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/quarks/pdf-dark.svg"><img src="docs/quarks/pdf.svg" width="20" height="20" align="top" alt=""></picture>&nbsp;&nbsp;<b>PDF</b></a></td>
<td>Comment on PDFs and have an agent make the next version.</td>
</tr>
<tr>
<td nowrap width="136"><a href="https://github.com/MatterManipulation/quark-code"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/quarks/code-dark.svg"><img src="docs/quarks/code.svg" width="20" height="20" align="top" alt=""></picture>&nbsp;&nbsp;<b>Code</b></a></td>
<td>Give a coding task its own thread and review its changes.</td>
</tr>
<tr>
<td nowrap width="136"><a href="https://github.com/MatterManipulation/quark-terminal"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/quarks/terminal-dark.svg"><img src="docs/quarks/terminal.svg" width="20" height="20" align="top" alt=""></picture>&nbsp;&nbsp;<b>Terminal</b></a></td>
<td>Terminals where you run, edit or deny what agents suggest.</td>
</tr>
<tr>
<td nowrap width="136"><a href="https://github.com/MatterManipulation/quark-browser"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/quarks/browser-dark.svg"><img src="docs/quarks/browser.svg" width="20" height="20" align="top" alt=""></picture>&nbsp;&nbsp;<b>Browser</b></a></td>
<td>Open a page with your agent and point to the part you mean.</td>
</tr>
<tr>
<td nowrap width="136"><a href="https://github.com/MatterManipulation/quark-projects"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/quarks/projects-dark.svg"><img src="docs/quarks/projects.svg" width="20" height="20" align="top" alt=""></picture>&nbsp;&nbsp;<b>Projects</b></a></td>
<td>Give ongoing work a folder, instructions and an agent.</td>
</tr>
<tr>
<td nowrap width="136"><a href="https://github.com/MatterManipulation/quark-jira"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/quarks/jira-dark.svg"><img src="docs/quarks/jira.svg" width="20" height="20" align="top" alt=""></picture>&nbsp;&nbsp;<b>Jira</b></a></td>
<td>Your Jira issues as an inbox, with what needs you first.</td>
</tr>
<tr>
<td nowrap width="136"><a href="https://github.com/MatterManipulation/quark-devices"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/quarks/devices-dark.svg"><img src="docs/quarks/devices.svg" width="20" height="20" align="top" alt=""></picture>&nbsp;&nbsp;<b>Devices</b></a></td>
<td>Use an Android phone or emulator, or an iPhone simulator on a Mac.</td>
</tr>
<tr>
<td nowrap width="136"><a href="https://github.com/MatterManipulation/quark-deep-time"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/quarks/deep-time-dark.svg"><img src="docs/quarks/deep-time.svg" width="20" height="20" align="top" alt=""></picture>&nbsp;&nbsp;<b>Deep&nbsp;time</b></a></td>
<td>Two animated galaxy backgrounds and three themes.</td>
</tr>
</table>

## Alpha

Matter is in Alpha. Formats and the quark kit may still change before 1.0, and things will break. This release fixes the format of Matter's home, and can put a home back when a later release's migration fails. Later releases that change the format carry your data forward.

## Install

Download the build for your computer at [mattermanipulation.com/#get](https://mattermanipulation.com/#get), or follow the [install guide](https://mattermanipulation.com/docs/start/install). You pick and sign in to your agent during [the first open](https://mattermanipulation.com/docs/start/first-open). Installed apps update themselves from releases, except that a release needing a newer Electron is offered as an installer to run (or on Linux, a link to the download page). An agent outside Matter (Claude Code, Codex, any MCP client) connects with `<home>/bin/matter mcp`, and **Settings → Providers → All agents → Advanced** shows the exact command under **Connect another agent**.

## Platforms

| Platform | Architectures | Form | Notes |
| --- | --- | --- | --- |
| macOS | arm64, x64 | Desktop app (`.dmg`) | Runs all five engines |
| Linux | arm64, x64 | Desktop app (`.deb`, `.tar.gz`) | Runs all five engines (Ubuntu 24.04+ uses `.deb`) |
| Windows | arm64, x64 | Desktop app (`.exe`) | Runs Claude Code, Codex and Antigravity for now (`src/platforms.ts`) |
| Android (8.0+ / API 26) | — | WebView shell (`phone/android/`) | Connects to your desktop Matter over Tailscale (`phone/README.md`) |
| iOS (17.0+) | — | WKWebView shell (`phone/ios/`) | Connects to your desktop Matter over Tailscale (`phone/README.md`) |

**Make your first quark.** Open Matter once, then follow [Your first quark by hand](https://mattermanipulation.com/docs/make/first-quark). You'll make a list that you and your agent can both change.

## Build from source

Prerequisites: Node 24.21.0 or later ([`.node-version`](.node-version) pins the exact version CI uses) and pnpm 12.18.0 (`package.json` pins `"packageManager": "pnpm@12.18.0"`). With Corepack enabled (`corepack enable`), `pnpm` uses the pinned version automatically (or run `corepack pnpm`).

An unpackaged run defaults to `~/.matter-dev` so it leaves an installed Matter's `~/.matter` alone. To run against a fresh throwaway home and keep its path for a second terminal:

```sh
git clone https://github.com/MatterManipulation/matter.git
cd matter
pnpm install
DEV_HOME=$(mktemp -d)
echo "$DEV_HOME"
MATTER_HOME="$DEV_HOME" pnpm dev
```

On headless Linux, run `MATTER_HOME="$DEV_HOME" xvfb-run -a pnpm dev`.

In PowerShell (note that `$env:MATTER_HOME` stays set for the whole session):

```powershell
$devHome = (New-Item -ItemType Directory (Join-Path $env:TEMP (New-Guid))).FullName
echo $devHome
$env:MATTER_HOME = $devHome; pnpm dev
```

The run is ready when Matter's window has opened and `<home>/bin/matter-quark` exists. Wait for both before you use the second terminal below.

To stop it, press Ctrl-C in the terminal running `pnpm dev`. A script sends `SIGINT` to that run's `node scripts/dev.mjs` process instead. Wait for that process to exit before you remove the home.

On Windows, Ctrl-C ends Matter at once, and a script ends that process by its ID instead (`Stop-Process -Id <its ID>`); [CONTRIBUTING](CONTRIBUTING.md) says more.

Before running tests in the same shell, clear `MATTER_HOME`: `unset MATTER_HOME` on macOS/Linux, or `Remove-Item Env:MATTER_HOME` in PowerShell.

## Make a quark

A quark's backend runs in a process of its own while its UI runs inside Matter's window, and a quark may have a window, agent tools, themes or backgrounds, or any combination ([`docs/quark-contract.md`](docs/quark-contract.md)). Quarks share live items with one another through gluons.

Once that run is ready, open a second terminal (leaving `MATTER_HOME` unset, or set to the exact same path) and put `<home>/bin` on `PATH`:

```sh
export PATH="<path printed above>/bin:$PATH"
matter-quark new hello
cd hello
matter-quark check
matter-quark test
matter-quark build
matter-quark dev
```

In PowerShell, the first line is `$env:Path = "<path printed above>\bin;$env:Path"`, which lasts for that session.

`<home>/bin/matter-quark` targets the home it came from. Once Matter has prepared that home's kit, `new`, `check`, `test` and `build` work with Matter stopped. `matter-quark build` checks the quark and writes its built package to `hello/dist`. Matter itself installs a quark from its source folder or Git address, never from `dist/`, and builds it there. `matter-quark dev` is the live loop: it needs that Matter running, installs `hello` into it and installs it again on each save. Its window doesn't open by itself: the first install says to open it from Matter's search, ⌘K (Ctrl+K on Windows and Linux). Read [`docs/quark-contract.md`](docs/quark-contract.md) and [`templates/`](templates/) for the full contract, starter and examples. The starter and examples are under the MIT No Attribution licence ([`templates/LICENSE`](templates/LICENSE)), so a quark made from them is yours and carries no notice of Matter's.

To install a quark's folder once, without `dev`, choose **Install from folder…** in **Settings → Quarks**. A Git repository of quarks, by its address or its absolute path on this computer, goes in **Marketplace** with the + (**Add marketplace**), which then offers its quarks to install.

## Tests

Run tests in a shell where `MATTER_HOME` is **not** set (`unset MATTER_HOME` on macOS/Linux, `Remove-Item Env:MATTER_HOME` in PowerShell). Tests create their own temporary homes and fail with `KIT_HOME_MISMATCH` if `MATTER_HOME` is set to another home.

- `pnpm test` runs the phone shells' shared network tests (`phone/network.test.mjs`) and Vitest's fast `matter` project.
- `pnpm build && pnpm test:all` runs all four Vitest projects, including real quark builds (`builds`) and real Electron windows (`electron` and `built`). Run `pnpm build` first on a fresh checkout because the `built` tests launch the built app. `pnpm test:all` opens real windows on macOS and Windows. On a Mac many of those window tests don't pass yet, so run what CI runs there ([`CONTRIBUTING.md`](CONTRIBUTING.md#on-macos)). On Linux without a display, install Xvfb and Electron's system libraries (`bash scripts/linux-deps.sh` on Ubuntu 24.04) and run `xvfb-run -a pnpm test:all` (otherwise window tests skip).

The phone shells' own test suites are documented in [`phone/android/README.md#build-and-test`](phone/android/README.md#build-and-test) (Java 17, Node 24 and Android SDK; no Mac needed) and [`phone/ios/README.md#build-and-test`](phone/ios/README.md#build-and-test) (Xcode on a Mac and Node 24).

## Security and trust

Matter is not a sandbox. An installed quark is code that runs as your account, and its window shares Matter's page. Install only quarks you trust, and see [`SECURITY.md`](SECURITY.md) for Matter's boundaries and how to report a vulnerability.

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

Once SignPath Foundation accepts Matter, its certificate signs the Windows installer and the Matter app it installs. Until then they are not signed, and Windows may warn before the installer runs.

| Role | Member |
| --- | --- |
| Committer and reviewer | Alex Florea ([MatterManipulation](https://github.com/MatterManipulation) on GitHub), Matter's maintainer |
| Approver | Alex Florea |

Changes reach the `main` branch only through pull requests, which the maintainer reviews. GitHub Actions builds each release from this repository with the Release workflow ([`.github/workflows/release.yml`](.github/workflows/release.yml)). The maintainer approves each release by hand, in the workflow's `release` environment, before it is published.

Privacy: [What leaves your computer](https://mattermanipulation.com/docs/use/data#what-leaves-your-computer) lists every connection Matter makes. Matter has no account and no analytics.

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for what is welcome, development commands and repository standards.

## Credits

Matter builds on ideas and adapted code from [T3 Code](https://github.com/pingdotgg/t3code) (MIT, © T3 Tools Inc.). See [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) for the full list and notices.

## Licence

Matter's code is under the [MIT licence](LICENSE), and the starter and examples in `templates/` under the [MIT No Attribution licence](templates/LICENSE). The project name, logo and icons are covered by [`TRADEMARK.md`](TRADEMARK.md).
