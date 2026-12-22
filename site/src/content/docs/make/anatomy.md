---
title: What a quark is made of
summary: The files in a quark's folder, what goes in quark.json, and how Matter runs what you build.
---

![The parts of a quark's folder, and where each goes once Matter runs it](figure:quark-anatomy)

## The folder

Matter finds each part by its path. Most quarks have only some of them.

| Path | Holds | See |
| --- | --- | --- |
| `quark.json` | What the quark is | [below](#quarkjson) |
| `src/service.ts` | What the backend offers: services, settings, commands | [Backend and tools](/docs/make/backend) |
| `src/index.ts` | The backend, which implements them | [Backend and tools](/docs/make/backend) |
| `ui/index.tsx` | The window, settings pages, tools' cards and backgrounds | [Windows and UI](/docs/make/ui) |
| `ui/views.ts` | The window's places, its tools' cards and its gluon kinds | [Several places](/docs/make/ui#give-the-window-several-places) |
| `skills/<name>/SKILL.md` | What agents read before using it | [Skills](/docs/make/skills) |
| `themes/<name>/colors.toml` | A theme | [Themes and backgrounds](/docs/make/themes-backgrounds) |
| `public/` | Its contract, for other quarks | [Working with other quarks](/docs/make/other-quarks) |
| `test/` | Its tests | [Testing](/docs/make/testing) |
| `icon.svg` | Its glyph: a 24-unit grid, 2-unit stroke, round caps and joins, one colour | [Icons](/docs/make/ui#use-matters-components) |
| `package.json` | npm packages Matter doesn't supply, with `package-lock.json` | [Data and secrets](/docs/make/data#use-sqlite) |

The window imports `src/service.ts`, never `src/index.ts`. The exact rules for each file are in the [quark contract](/docs/quark-contract#the-package).

## quark.json

The starter's, from `templates/quark/quark.json`:

```json
{
  "id": "starter",
  "title": "Starter",
  "version": "0.1.0",
  "kit": "2026.12.22.01",
  "description": "Keeps a list: what you add, tick off when it's done, and remove.",
  "window": {
    "width": 560,
    "height": 420
  }
}
```

`id`, `title`, `version`, `kit` and `description` are required. The ID is lowercase letters, digits and single hyphens, starting with a letter and ending with a letter or digit, at most 64 characters. It can't be a word of Matter's own, such as `quark`, `window` or `ui`, or a Windows device name, such as `con` ([every one](/docs/quark-contract#the-package)). It names the quark's tools and its data folder. `kit` is the kit it is written for. `matter-quark new reading-list` writes `"id": "reading-list"` and `"title": "Reading list"` in place of the starter's, and the current `kit`.

| Field | For |
| --- | --- |
| `window` | A window, with its first `width` and `height` |
| `settingsPages` | Settings pages of its own ([Windows and UI](/docs/make/ui#add-settings)) |
| `permissions` | Actions it takes as the person ([Allowed actions](/docs/make/permissions)) |
| `secrets` | Keys Matter keeps for the backend ([Data and secrets](/docs/make/data#keep-secrets)) |
| `guides` | Up to five short how-tos on its **Overview** |
| `backgrounds` | Art behind the windows ([Backgrounds](/docs/make/themes-backgrounds#backgrounds)) |
| `files` | Files the package carries ([Files and the web](/docs/make/ui#files-and-the-web)) |
| `platforms` | The systems it runs on, when not all ([Sharing](/docs/make/sharing#limit-the-systems-it-runs-on)) |
| `bundleExternals` | A dependency carried whole: one run as a program, or that reads its own files |

Write only these. The build reads the rest, such as tools and views, from your code.

## What the person gets

A quark has at least a backend, a UI, a theme or a skill.

| It has | The person gets |
| --- | --- |
| A UI and `window` | A window, and a tile in Matter's menu |
| A UI without `window` | Settings pages, backgrounds, cards in conversations, or a [`Controller`](/docs/make/ui#name-its-parts) |
| A backend | Tools for agents, notifications, and a **Log** tab |
| Only themes | Themes in **Settings → Appearance**. Nothing runs. |
| Only skills | Skills for every agent. Nothing runs. |

Every quark has a page in Settings with an **Overview**. It gains **Allowed actions** once it declares permissions, and **Tools** once it has tools.

## How Matter runs it

![Matter's window, Matter itself, each quark's backend in a process of its own, and every agent reaching them through Matter's endpoint](figure:matter-processes)

Matter installs a quark from its folder: it installs the npm packages, type-checks the code and builds it. Installing again rebuilds it, and the quark restarts if anything changed.

Each backend runs in a process of its own. One that crashes or stops answering is ended and shown as failed, with the reason. The window is drawn in Matter's own page, with Matter's React and components.

> [!WARNING]
> A quark runs with your access to your computer. Its own process keeps a crash from taking Matter down. It doesn't keep the quark from your files. Install only quarks you trust.
