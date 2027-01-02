---
title: Your first quark by hand
summary: Build and install a quark from the starter.
---

You need Matter, opened once, a terminal and an editor. Matter brings its own [kit](/docs/glossary#kit): the `matter-quark` command, its packages and a Node to run them.

![matter-quark new, check and test, then Install from folder…, then matter-quark dev to install on each save](figure:dev-loop)

## 1. Put matter-quark on your PATH

Add the `bin` folder of Matter's folder, `~/.matter`, then open a new terminal:

```sh system=macos
echo 'export PATH="$HOME/.matter/bin:$PATH"' >> ~/.zshrc
```
```powershell system=windows
[Environment]::SetEnvironmentVariable("Path", "$env:USERPROFILE\.matter\bin;" + [Environment]::GetEnvironmentVariable("Path", "User"), "User")
```
```sh system=linux
echo 'export PATH="$HOME/.matter/bin:$PATH"' >> ~/.bashrc
```

A Matter run on another folder with `MATTER_HOME` has its own `matter` and `matter-quark` in that folder's `bin`. Plain `matter` opens Matter, and `matter mcp` [connects an outside agent](/docs/connect/outside-agents).

## 2. Make the quark

```sh
mkdir -p ~/quarks && cd ~/quarks
matter-quark new reading-list
```

This makes `~/quarks/reading-list/` from the starter: a list its window changes, with tools for agents to read it, add an item, mark items done and remove items. It sets the ID `reading-list` and the title `Reading list`, and installs the npm packages. Give it a `description` of your own in `quark.json`.

| In the folder | For |
| --- | --- |
| `src/`, `ui/`, `test/` | The starter's backend, window and tests ([What a quark is made of](/docs/make/anatomy)) |
| `package.json` | `npm run validate`: type check, tests and lint. `npm run format` fixes formatting, import order and simple lint in the whole folder |
| `.gitignore`, `biome.json` | Ready for Git |
| `.github/workflows/check.yml` | Pull-request check on GitHub: runs `check`, `test`, `biome check .` and `build` against Matter's kit |

Matter's packages, Effect and React come from the kit, so leave them out of `package.json`. Add your own with npm 12 or later, or with Matter's: `~/.matter/workshop/node_modules/.bin/npm install <package>`.

The code names its tools without the ID, and Matter adds it: `add` becomes `matter_reading-list_add`.

When you replace the starter's service, also change or delete what imports `List`: `ui/index.tsx` and `test/starter.test.ts`. `matter-quark check` names any file you missed.

## 3. Check and test it

```sh
cd reading-list
matter-quark check
matter-quark test
```

| Command | Does |
| --- | --- |
| `link` | Links Matter's packages into `node_modules/` for your editor. `new` runs it. Run it again after a Matter update, after `npm install`, or in a fresh clone. |
| `check` | Type-checks the quark and its tests, and reads `quark.json` as an install would |
| `test` | Runs the tests with Vitest. A test with `runQuark` builds the quark and runs it as Matter does ([Testing](/docs/make/testing)) |
| `dev` | Installs it in the running Matter, and again after each save |
| `build` | Writes the built package to `dist/`, or to `--out`. Matter installs the source folder, never this. |

## 4. Install it

In Matter, open **Settings → Quarks**, choose the folder icon beside the search (**Install from folder…**) and pick the folder. Matter builds and starts it, and its tile appears in Matter's menu.

`matter-quark dev` installs it too the first time it runs, so you can skip to step 5.

## 5. See each change as you save

```sh
matter-quark dev
```

Each install that changes the quark restarts it, and its windows load the new UI, which drops what was typed in them. Quarks that use this one restart too when its [contract](/docs/make/other-quarks#offer-an-interface) changed. Ctrl+C stops it.

## 6. Change it

Open `ui/index.tsx`, change "Add an item" to "Add a book", and save. Open the window, add a book, then ask your agent to read the list.

## Start from an example

```sh
matter-quark new reading-list --from watch
```

| Example | Shows |
| --- | --- |
| `watch` | A check on a pace, and a notification when the result changes |
| `views` | A window with two places: a list and one entry |
| `tools` | A tool that asks before each send, and the tool's card in the conversation |
| `provider`, `consumer` | One quark using another's data through its contract |
| `notify` | Notifications from a quark with no window |
| `settings` | A setting, and a key Matter keeps |
| `shortcuts` | Commands with keys the person can change |
| `palette` | Items in Matter's search |
| `gluons` | Notes other quarks hold as gluons |
| `agents` | An agent of the quark's own, with its conversation in the window |
| `theme` | A theme |

Repositories of several quarks and running the kit in CI: [Building a quark](/docs/quark-contract#building-a-quark).

## Read the kit's API

`matter-quark link` puts the kit's source and types in `node_modules/@matter/`:

| What | Where |
| --- | --- |
| The SDK | `sdk/.kit/index.ts`, `backend.ts`, `window.ts` |
| The testing API | `testing/.kit/api.ts` |
| What changed in it | `sdk/.kit/KIT-CHANGES.md` |

When an update changes what quarks run with (Effect, React or Electron's Node), Matter builds your installed quarks again. If one no longer builds, read `matter_quark_guide` from its index and bring the quark's code, its window and tests included, up to the installed kit as the guide describes. Then set `kit` to the newest.
