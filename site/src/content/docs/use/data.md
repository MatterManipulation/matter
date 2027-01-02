---
title: Your data
summary: What Matter keeps in its folder, what leaves your computer, and how to run a separate Matter.
---

Matter keeps your quarks, settings and conversations in one folder, Matter's home: `~/.matter` on macOS and Linux, `%USERPROFILE%\.matter` on Windows. Back it up to keep them.

| Folder | Holds |
| --- | --- |
| `quarks/<id>/` | Each quark's data. It stays when you remove the quark, unless you choose to delete it. |
| `workshop/<id>/` | The source of each quark Matter's agent built for you. |
| `agent/` | Matter's conversation, the files you attached, and quarks' own agents' conversations. |
| `logs/` | Each quark's starts, stops, failures and what it wrote. Matter's own log is `_matter.log`, the agent's `_agent.log`. |

## Passwords and tokens

Quarks' passwords and tokens are kept in Matter's home, in files only your user can read on macOS and Linux. They aren't encrypted, so any program you run, an agent included, can read them. Matter's tools never hand one to an agent.

Your agent's own sign-in is kept by its engine, as it is in a terminal.

`mcp-token` is kept the same way: agents you run outside Matter read it to [connect to Matter](/docs/connect/outside-agents), and it opens nothing but Matter's endpoint on this computer.

## What leaves your computer

![What an agent sends: your messages and files, the quark data it reads and the pictures it takes, to its engine's provider](figure:what-leaves)

Matter has no account and no analytics: its makers get nothing about you or what you do. Every connection Matter makes or triggers is listed below by when it happens.

### By itself

- **Matter updates (`mattermanipulation.com`):** about hourly, Matter checks whether a newer release is available and downloads updates when ready.
- **Agent updates.** At startup and about once an hour Matter checks for new versions of installed agents. It asks `registry.npmjs.org` or `formulae.brew.sh` by agent name. For Antigravity installed outside Homebrew, it asks `antigravity-cli-auto-updater-974169037036.us-central1.run.app` for the release for your operating system and processor. The checks send no sign-in or installed version.
- **Installed Git quarks:** quarks installed from a Git address (and locally edited quarks with an upstream) are checked at startup and about hourly, using your Git sign-in where needed.

Matter configures no crash uploads, auto-updater feed, or metrics uploads in Electron; DNS-over-HTTPS stays on Electron's automatic setting.

### When you ask

- **Agent installers (`claude.ai`, `chatgpt.com`, `opencode.ai`, `antigravity.google`):** pressing **Install** for an agent downloads and runs that maker's installer, which then downloads the agent from its maker's own servers (such as `downloads.claude.ai`, `releases.openai.com` with a GitHub fallback, npm for OpenCode, or Google's download servers for Antigravity).
- **Updating an agent.** When you choose to update, the agent's own updater, npm or Homebrew contacts its download servers under your account.
- **What Claude needs to run (`registry.npmjs.org`):** the first time you use Claude on a computer, Matter downloads the pinned Claude runtime from npm once.
- **Dictation speech model (`huggingface.co`):** pressing **Download** in **Settings → Dictation** downloads the speech model from Hugging Face (following its redirect to Hugging Face's CDN). Audio is transcribed locally on your computer.
- **Web pages a check reads:** a check you start asks for the pages on its card, and no others, as often as the card says. Its agent can also run it at once, between those times. It sends no cookies and no sign-in, only the name Matter and your internet address. It never asks for an address on your computer or your own network.
- **Quark packages and marketplaces (`mattermanipulation.com`, `registry.npmjs.org`, and addresses you add):** installing or building a quark installs its packages from wherever its own files and lockfile point (usually npm) and can run approved install scripts. Adding, browsing, or refreshing a marketplace reads its listing (`mattermanipulation.com` for the official list, or the address you added) and downloads quark archives when you open or install one.

### What you open

- Web pages in **Browser** or another quark's web view (with their own cookies and site data), apps an agent shows, and web images in answers (on both desktop and phone) each contact their own site, as any browser does. A page an agent shows, such as a chart, loads nothing from outside itself. On a phone or in a paired browser, one made to do it could still reach a server, such as over WebRTC, which only Matter's window can block. External links open in your system's browser. Matter runs no favicon or link-preview service, and its fonts are bundled.

### Your agents

- In **Settings → Providers**, the engine you choose may start its configured programs and contact their services to check connections. Matter reads the public connector directory from Claude (`claude.com`). Your engine can contact its marketplaces and install or remove plugins you choose. Plugins can run code on the selected computer. Matter loads visible logos from OpenAI (`chatgpt.com`, `files.openai.com`), Claude (`assets.claude.com`) and Google (`www.gstatic.com`). Antigravity plugins can also supply local logos. Matter remembers recent lists and the account email reported by Codex or Claude in memory for each connected computer. It also saves the connectors your Codex account can add in a file on that computer, with the account email. This can include your workspace’s private apps. The file doesn’t say which ones you connected. Matter deletes it when Providers next finds you signed out of Codex or using another account. The engine keeps your sign-in. If an agent uses a connector, the result can become part of your conversation.

- Each agent's own program talks directly to its maker with your sign-in—to sign in, check your account, read models and limits, and handle your messages and files under that maker's terms (Anthropic for Claude, OpenAI for Codex, and so on). A subagent talks to its own agent's maker. Matter is not in between and keeps no copy on any server.

### Your own devices

- Your computers and phone connect only over your Tailscale network, with no server of Matter's between them. Neither phone app includes push notifications, store APIs, or crash uploads; phone web views can load remote content and keep Android Safe Browsing and iOS fraud warnings at platform defaults. Tailscale sets up the connection and its TLS certificate, which can make your computer's Tailscale name public.

### What requests to Matter's own site carry

Requests to `mattermanipulation.com` carry no account, installation ID, cookie, or running Matter version. Like any web request, they carry ordinary network metadata (your internet address and Node's default headers). An update check names your operating system and processor type; a download names the release version or the quark and commit asked for (and a byte range when resuming).

## A separate Matter

To try something without touching your usual Matter, start one on another folder by setting `MATTER_HOME`. It has its own quarks, settings and conversation, and begins with the first open. Engines keep their own sign-ins. It runs beside your usual one:

```sh system=macos
MATTER_HOME="$HOME/Matter Test" /Applications/Matter.app/Contents/MacOS/Matter
```

```powershell system=windows
$env:MATTER_HOME = "$HOME\Matter Test"; & "$env:LOCALAPPDATA\Programs\matter\Matter.exe"
```

```sh system=linux
MATTER_HOME="$HOME/Matter Test" matter
```

From the Linux tarball, start `~/Applications/Matter/matter` in place of `matter`. A second Matter on the same folder only brings the first one forward.
