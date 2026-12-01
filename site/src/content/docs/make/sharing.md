---
title: Sharing on a marketplace
summary: Publish a quark and its updates with Git.
---

![Your quark's folder is copied into a marketplace's Git repository; the person reviews it, Matter builds it from source, and each change to its folder is an update they review again](figure:sharing-path)

## Lay out the repository

A marketplace is a Git repository with a folder per quark. Name each after its quark's ID to keep it easy to find:

```
marketplace.json         its name and description
icon.svg                 its icon, optional
reading-list/
  quark.json
  README.md              the quark's page, optional
  screenshots/           pictures on that page, optional
  src/ …
site-visits/
  quark.json
  …
```

Matter lists each top-level folder with a `quark.json`. A repository with `quark.json` at its root is a marketplace of one quark.

## Or list repositories

To keep each quark in a repository of its own, make the marketplace a list. Its `marketplace.json` names each quark's repository, and Matter shows them in that order:

```json
{
  "name": "Reading",
  "quarks": [
    "https://github.com/you/quark-reading-list.git",
    "https://github.com/you/quark-site-visits.git"
  ]
}
```

Each repository holds one quark, with `quark.json` at its root. Matter installs and updates it from that repository's default branch. A list names at most 100 repositories, and none of them may be a marketplace itself.

To have people get only a version you checked, pin an entry to its commit instead of a URL. `tree` is Git's ID of the quark's files at that commit (`git rev-parse <commit>^{tree}`, or `<commit>:<path>` for a folder), and `kit` the one its `quark.json` names:

```json
{
  "url": "https://github.com/you/quark-site-visits.git",
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "tree": "89abcdef0123456789abcdef0123456789abcdef",
  "kit": "2026.11.30.14"
}
```

Matter installs exactly that commit and checks its files are that tree. A push to the repository changes nothing until you move the pin. Add `"path"` for a quark in a folder of the repository. A pin for a newer kit than someone's Matter shows **Needs a newer Matter**, and nothing is downloaded. Third-party lists are unsigned. Matter's own marketplace is a signed listing of pinned commits served by Matter's site.

| File | Shows as |
| --- | --- |
| `marketplace.json` | `{ "name", "description" }` of the marketplace. Without it, it has no name. |
| `icon.svg` | Its icon in the side list |
| A quark's `description` | The line under its title |
| A quark's `README.md` | Its page in the **Marketplace** window |
| A quark's `screenshots/` | Pictures on that page: PNG, JPEG or WebP, in name order, up to 8 of 2 MB each (`MARKETPLACE_LIMITS`) |

## Keep the quark self-contained

- Commit only its source. The `.gitignore` that `matter-quark new` writes leaves out `node_modules/` and build output, and `.github/workflows/check.yml` checks every pull request on GitHub against Matter's kit without installing any provider.
- Everything stays inside its folder. Matter refuses a link, a submodule, or a `package.json` that points outside with `file:`, `link:`, `portal:` or `workspace:`.
- Include `package-lock.json`. Matter refuses an install script `package.json` doesn't decide: approve one with `npm approve-scripts <package>`.
- An unreleased fix to a package goes in the quark's `vendor/` as its `npm pack` archive, installed from there.

## Publish

1. Clone the marketplace with your own Git access.
2. Copy the quark's folder into it, as `<id>/`.
3. Commit and push.

In a list, push the quark's own repository instead, and add its URL to the list once, or its pin.

Keep developing in the quark's own folder, and copy it over for each release. Never force-push a marketplace, and look at anyone else's change to the folder before you copy over it. Matter's agent can publish too, with your Git access.

## Write for the review

Before installing, the person sees the quark's description, version, source and the titles of its allowed actions, with **Ask Matter to check the code**. Write them plainly.

## Limit the systems it runs on

```json
"platforms": ["macos"]
```

Without `platforms`, a quark runs on macOS, Windows and Linux. With it, Matter refuses to install it elsewhere, and the **Marketplace** window shows a label such as **macOS only**. See [Platforms](/docs/reference/platforms).

## Release updates

1. Raise `version` in `quark.json`.
2. Copy the folder into the marketplace, commit and push to its branch. In a list, push the quark's own repository, and move its pin if the list pins it.

Once a push changes the quark's folder, people who installed it from the branch get **Update** in **Settings → Quarks**. Its review shows the new version and any change to the allowed actions. The update keeps the quark's data and allowed actions, and a new action starts off. A quark installed from a tag or a commit stays there.

Git checks and refusal codes: [Sharing a quark](/docs/quark-contract#sharing-a-quark).
