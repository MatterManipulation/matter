---
title: Quarks
summary: Get, update, turn off and remove quarks, and fix one that needs you.
---

A quark can have windows you use, tools agents call, or both. Quarks run while Matter is open.

## Get a quark

| Way | How |
| --- | --- |
| Ask for it | Tell [Matter's agent](/docs/make/ask-your-agent) what you need, and it builds the quark. |
| From a marketplace | Find it in **Marketplace** and install it after its card ([Marketplaces](/docs/use/marketplaces)). |
| From Git | Give Matter's agent the repository's address, or [add it as a marketplace](/docs/use/marketplaces#add-a-marketplace). Matter shows what it would install first. |
| From a folder | **Settings → Quarks**, the folder icon beside the search (**Install from folder…**), then pick the quark's source folder. |

Matter builds and starts the quark. A quark with a window gets a tile in **Matter's menu**, and **Search Matter** (⌘K, or Ctrl+K on Windows and Linux) finds it.

> [!WARNING]
> An installed quark is code that runs as you, and its window shares Matter's page. Install only quarks you trust.

## Settings → Quarks

Every quark you have, with **Search**. Each row says what's wrong, if anything, offers **Update** when there's one, and has a switch that turns the quark on or off. Click a row for the quark's page.

## Update a quark

An official quark offers **Update** when Matter's signed marketplace listing moves its pin to a different commit whose files changed and whose kit this Matter supports. A quark from another marketplace or a Git branch offers **Update** when its listed commit or branch moves to a different commit whose files changed and whose kit this Matter supports. Matter checks when you open Settings, and Matter's menu offers **Review** for every update waiting.

Review the versions, any allowed actions added or removed, and **See changes** where the Git host shows them. **Ask Matter to check the code** lets the agent read the changes first. Untick anything you want to leave for later. Matter builds the quarks other quarks depend on first.

A quark that needs a newer Matter keeps running as it is. After you restart from [Updates](/docs/start/install#updates), review the quark again to see what the new version can do.

| Installed from | Updates |
| --- | --- |
| Matter's own marketplace | When Matter's signed listing moves to a different reviewed commit whose files changed and whose kit this Matter supports. Changes merged into its repository wait until that pin moves. |
| Another marketplace or a Git branch | When the marketplace's pin or the branch moves to a different commit whose files changed and whose kit this Matter supports. Third-party marketplaces are unsigned. |
| A Git tag or commit | Not from that tag or commit. A marketplace that lists it can still offer **Update**. |
| A folder | When you install that folder again. |
| Matter's agent | When you ask the agent to change it. |
| Matter, as [Appearance](#appearance) is | With Matter. |

When a Matter update needs it, Matter builds your quarks again, the ones you're using first. A line at the top of Matter says what is building, for a few seconds. One that failed shows there as a card that stays, with **Ask Matter to fix it**.

### A marketplace quark you changed

Its row says so, such as **Your version of Notes 1.2.0**. When the original has an update, **Ask Matter to add the update** has the agent bring it into your version, and a card shows both sides' changes before it installs.

## Turn off or remove

- Its switch in **Settings → Quarks** stops a quark and hides its windows. Its data and settings stay.
- **Remove**, the last row of the quark's **Overview**, asks first, and lists what goes. Its data stays unless you choose **Also delete its data**. A quark installed later with the same ID picks it up.

**Show in Finder** (**Show in Explorer** on Windows, **Show in Files** on Linux), on its **Overview**, opens its data folder.

## When a quark needs setting up

A quark that needs an account or a key first shows **Finish setting up** and its name in its windows, and **… needs setup** in Matter's menu. **Set up** opens the page that asks for it. In the quark’s Settings, **Saved** means Matter has stored the key. Choose **Replace…** to enter a new one. Matter never shows the saved value.

## When a quark fails

![A quark fails, Matter shows it in the mark and the menu, and you start it again or ask Matter to fix it](figure:quark-fails)

The mark turns the [danger colour](/docs/use/desktop#the-mark), unless something waits for you or you're dictating, and Matter's menu names the quark with one button, such as **Start again**, or **See why**, which opens its page. Its windows say what went wrong. Matter starts it again at **Start again**, or the next time your quarks change, such as when you install one. Quarks that use it keep running without it.

| Choose | Does |
| --- | --- |
| **Start again** | Starts it again, building it again too after a Matter update. One installed from a marketplace or Git and too old for this Matter needs its update instead: the menu offers **Update** when there is one. |
| **Ask Matter to fix it** | Puts the problem in Matter's conversation, for you to send. |
| **Its log**, on its page | Opens its **Log** tab. |

If all your quarks fail together, the menu offers **Restart quarks**.

## A quark's page

Open it from its row in **Settings → Quarks**, or with **?** in its window.

| Tab | Shows |
| --- | --- |
| **Overview** | What it does, its version and source, problems, notifications, data and **Remove**, then guides that open in place. |
| **Settings** | Its settings rows, then its own pages, all on this one tab. |
| **Allowed actions** | What agents may do as you with it ([Allowed actions](/docs/use/requests#allowed-actions)). |
| **Tools** | What agents can do, grouped under each allowed action. **On** or **Off** opens that action's switch. |
| **Log** | What the quark logged lately, to search or filter by level. |

## Appearance

Matter comes with one quark, Appearance. It holds every theme but Tokyo Night, and the backgrounds **Space**, **Sky** and **Solar system**. It updates with Matter and can't be removed. Turned off, its themes and backgrounds leave the lists, and one you were using gives way to Tokyo Night or no background.
