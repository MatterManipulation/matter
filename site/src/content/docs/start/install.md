---
title: Install
summary: Install Matter on a Mac, a Windows PC or a Linux machine, and its Android app on your phone.
---

Download the build for your computer from [the home page](/#get), with no account. Matter is open source under the MIT licence and in Alpha: formats and the quark kit may change before 1.0, and things will break. It runs on macOS, Windows and Linux, on Arm or x64 chips ([Platforms](/docs/reference/platforms)).

An engine is a coding agent's own program on your computer, signed in with its provider's account. Matter has no account of its own. You need at least one engine, and [the first open](/docs/start/first-open) can install one. During the first open, Matter plays a short intro, shows the **Choose your agent** card with an engine found on your computer already selected, and opens the workspace. Set what agents know about you in **Settings → You** and your look in **Settings → Appearance**.

Matter does not ship Anthropic's SDK in its installer, so it downloads it from npm the first time you use Claude.

## macOS

Choose **Apple silicon** for an M-series Mac, or **Intel** for an older one.

1. Open the `.dmg` and drag **Matter** onto **Applications**.
2. Open Matter from **Applications**. If macOS asks whether to open an app downloaded from the internet, choose **Open**.

If macOS says it could not verify Matter is free of malware, see [macOS or Windows won't open Matter](/docs/use/troubleshooting#macos-or-windows-wont-open-matter).

## Windows

Choose **x64** for most PCs, or **Arm** for one with an Arm chip. Run the `.exe`. It installs Matter for your user, adds it to the Start menu and opens it. If Windows says it protected your PC, see [macOS or Windows won't open Matter](/docs/use/troubleshooting#macos-or-windows-wont-open-matter).

On Windows, Matter's agent runs on Claude Code, Codex and Antigravity for now ([Platforms](/docs/reference/platforms)).

## Linux

Choose **x64** or **Arm**. You get a `.deb`, for Debian, Ubuntu and their family. Open it with your software installer, or from a terminal:

```sh
sudo apt install ~/Downloads/Matter-linux-x64.deb
```

For Arm, the file is `Matter-linux-arm64.deb`.

### Other distributions

Choose the tarball for your chip, under the Linux downloads. These commands unpack the x64 one into `~/Applications/Matter` and start Matter. For Arm, the file is `Matter-linux-arm64.tar.gz`.

```sh
mkdir -p ~/Applications/Matter
tar -xzf ~/Downloads/Matter-linux-x64.tar.gz -C ~/Applications/Matter --strip-components=1
~/Applications/Matter/matter
```

On Ubuntu 24.04 or later, install the `.deb` instead: the tarball's Matter can't start there.

## Android

Matter's Android app opens the Matter on your computer from your phone. It needs that Matter running, and [Tailscale](/docs/use/devices#set-it-up-once) on the computer and the phone. [The home page](/#get) lists it under **Android** when a release offers it.

1. On your Android 8 or newer phone, choose **Download APK** under **Android** and open the downloaded file.
2. If Android asks, turn on **Allow from this source** for the browser or file manager that opened it, then choose **Install**. You can turn the permission off again afterward.
3. [Pair the phone](/docs/use/devices#pair-matters-app-on-a-phone) with Matter on your computer.

To update the app, open a newer APK from the same page and choose **Update**. Keep the app installed to keep its paired computers.

## Updates

Open Matter's mark and choose **Review** to see updates grouped by computer. You can also check from **Settings → About**. Choose **Update everything**, or untick anything to leave for later. **Hide** lets you keep working. Open the mark again to see progress.

Matter updates agent programs and quarks in parallel across your computers, then refreshes agent models. A program Matter can't update tells you how to update it yourself. Before restarting Matter or [updating quarks](/docs/use/quarks#update-a-quark), the sheet tells you how many agents will be interrupted. Choose **Later** to let them finish first.

Running commands stop at restart. By default, interrupted chats continue automatically. If you chose **Ask first** under **Settings → Providers → All agents → Continue interrupted work**, choose **Continue** in each chat you want to resume.

Matter restarts on the other computers first, then on this one. Older computers whose settings Matter can't read start unticked. If an update fails, this computer stays open. Choose **Review again** to try again, or update another computer later in **Settings → Connections**.

Matter downloads new versions in the background and runs the newest when you next open it. From the Alpha release on, each update migrates your data in [Matter's folder](/docs/use/data) forward. A home in a format this Matter cannot open stays unchanged.

Now and then a new version needs a new app. Matter downloads it and offers **Install**, which closes Matter and opens the new app's installer:

| System | Then |
| --- | --- |
| macOS | Drag Matter onto **Applications** and choose **Replace**. |
| Windows | The installer reopens Matter when it's done. |
| Linux | Matter's menu and **Settings → About** offer **Open download page** instead. |

## Uninstall

| System | Remove the app |
| --- | --- |
| macOS | Drag it from **Applications** to the Trash. |
| Windows | Uninstall it from the system's apps settings. |
| Linux | Run `sudo apt remove matter`, or delete `~/Applications/Matter` for the tarball. |

[Matter's folder](/docs/use/data) stays behind. Delete it too to remove your quarks and their data.

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

Once SignPath Foundation accepts Matter, its certificate signs the Windows installer and the Matter app it installs. Until then they are not signed, and Windows may warn before the installer runs.

| Role | Member |
| --- | --- |
| Committer and reviewer | Alex Florea ([MatterManipulation](https://github.com/MatterManipulation) on GitHub), Matter's maintainer |
| Approver | Alex Florea |

Changes reach the `main` branch only through pull requests, which the maintainer reviews. GitHub Actions builds each release from [the public repository](https://github.com/MatterManipulation/matter) with its [Release workflow](https://github.com/MatterManipulation/matter/blob/main/.github/workflows/release.yml). The maintainer approves each release by hand, in the workflow's `release` environment, before it is published.

Privacy: [What leaves your computer](/docs/use/data#what-leaves-your-computer) lists every connection Matter makes. Matter has no account and no analytics.
