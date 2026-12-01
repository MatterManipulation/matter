---
title: Marketplaces
summary: Find quarks in the Marketplace window, review one before it installs, add marketplaces and take updates.
---

Choose **Marketplace** in Matter's menu. The side list holds **All quarks** and each of your marketplaces, with **Add marketplace**, the +, at its foot. Matter's own, **Matter**, is always there.

**Search** filters by name and description. Click a tile for the quark's README and screenshots. A tile that names systems, such as **macOS only**, installs only on those.

## Install a quark

![An install: Matter fetches the code, shows you a card, and builds exactly that code once you say yes](figure:quark-install)

1. Choose **Install…**. Matter fetches the quark's code without running it, and a card shows:
   - **From**: the repository, and **Folder** when the quark isn't at its root
   - **Code**: **See the code**, the exact code it installs, where the Git host links to it
   - **Version**
   - **Allowed actions**: what it may do as you, each starting off
2. To have it checked, choose **Ask Matter to check the code**, send the message it writes, and read what the agent finds while the card waits.
3. Choose **Install**. Matter builds exactly the code it showed, and starts it. **Cancel** deletes the fetched code.

Once installed, its tile offers **Open**, or **Turn on in Settings** while it's off.

## Updates

The reload icon beside a marketplace's name checks for new quarks and updates. **Update…** on a changed quark's tile shows its card, as [Update a quark](/docs/use/quarks#update-a-quark) describes. An official quark offers an update when Matter's signed listing moves its pin to a different commit whose files changed and whose kit this Matter supports, not when a commit lands on its repository. A marketplace added at a tag or a commit stays at that code for quarks inside it and for pinned entries, while entries listed as plain repository addresses still follow each repository's default branch.

| The tile says | Means |
| --- | --- |
| **Needs a newer Matter** | It is made for a newer Matter than yours. Nothing is downloaded until Matter updates. |
| **Update needs a newer Matter** | Its next version is made for a newer Matter. Yours keeps running. |
| **No longer in this marketplace** | The marketplace removed it. Your copy stays. |
| **You have your version.** | You had Matter's agent change it. **Replace with the original** swaps in the marketplace's, after its own card. Your data stays, and its allowed actions turn off. |

## Add a marketplace

1. Choose **Add marketplace**, the + at the foot of the side list.
2. Paste the address its creator gave you under **URL**, or the absolute path of a Git repository on your computer. Fill in **Branch or tag** only if they gave you one.
3. Choose **Add**.

A repository with `quark.json` at its root is a marketplace of that one quark.

**Remove** takes a marketplace off the list. Quarks you installed from it stay.

Matter reads its own marketplace from mattermanipulation.com: a signed listing that pins each official quark to one reviewed commit, with no Git needed. Matter checks the listing's signature against its built-in key and refuses any listing older than the newest one it accepted, then draws the tiles from that listing. When you open a quark's page or install or update it, Matter downloads that pinned commit's archive and checks its size, hash and files against the pin before showing its page or installing it. An official quark installs only at the commit that listing pins, not from the repository's newest commit.

Other marketplaces are Git repositories you choose, read with your computer's Git and your own access, such as an SSH key. Third-party marketplaces are unsigned: Matter installs the exact commit you reviewed and checks a pinned commit's files against its pin, and nothing else vouches for them. Matter refuses an address with a password or token in it. For common Git authentication failures, the marketplace says so and offers **Ask Matter to set up access**, which asks your agent to help configure your local Git credentials. Whoever owns the repository still has to grant you access.

> [!WARNING]
> An installed quark is code that runs as you, and its window shares Matter's page. Install only quarks you trust.

## Publish a quark

Publishing to a marketplace is a Git push. See [Sharing on a marketplace](/docs/make/sharing).
