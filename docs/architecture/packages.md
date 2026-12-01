# What a built quark holds

A [quark](../glossary.md#quark)'s author writes a folder. The build turns it into a [package](../glossary.md#package), which is what Matter installs and runs. The package holds the quark's code, built, and a `quark.json` that says what is in it.

```mermaid
flowchart LR
    SJ["quark.json<br/>as the author wrote it"] -->|"build"| PJ["quark.json<br/>with derived fields"]
    SB["src/index.ts"] --> PB["matter/backend.mjs"]
    SU["ui/index.tsx"] --> PU["matter/ui.js, ui.css"]
    SP["public/"] --> PC["matter/contract"]
```

The build adds to `quark.json` everything it read from the code, so Matter knows what a quark offers without running it.

## Rules

- **`quark.json` is one flat object.** The package's copy adds the fields the build derived. A source stating one is refused (`DERIVED`, `src/sdk/build/source-manifest.ts`).
- **The built manifest is checked before the package exists** (`parseManifest`, `src/sdk/build/manifest.ts`, called by `completeManifest`).
- **A quark has a backend, a UI or themes**, any of them (`partsProblems`). A window, backgrounds and settings pages need a UI. Secrets need a backend.
- **A UI loads only when `defineUi` gives exactly the parts `quark.json` names** (`src/renderer/quark-runtime.tsx`).
- **The package carries only what its bundle can't hold:** packages that load a compiled addon, and those `bundleExternals` lists, with their runtime dependencies (`carryPackages`, `src/sdk/build/quark-build.ts`).
- **A carried package resolves from the package's own copy alone.** Effect is always the process's copy. The [kit](../glossary.md#kit)'s packages resolve from Matter's installation (`externals`, `src/quark-host/externals.ts`).

## Why it is shaped this way

- **Each fact is written once, and the build derives the rest.** The build imports the bundle and reads its declarations without running `start`. Turned down: a build that ran each part's setup to record it. Cost: a quark's top-level code runs at build. ([decision](../decisions.md#a-quark-says-each-fact-once-and-the-build-derives-the-rest))
- **A bad package fails its build**, checked with the schema Matter installs by. Turned down: finding the problem at install. Cost: every build parses the manifest it just wrote. ([decision](../decisions.md#a-bad-package-fails-its-build))
- **Dependencies are bundled, except those a bundle can't hold:** a compiled addon, a package the quark runs as a program, or one that reads its own files. Cost: those must be installed with npm, whose hidden lockfile the build walks. ([decision](../decisions.md#dependencies-are-bundled-except-those-a-bundle-cant-hold))

## How it fails

| What goes wrong | What the author sees | What Matter does |
| --- | --- | --- |
| `quark.json` states a derived field | "`<field>` is derived by the build; remove it from quark.json" | Refuses the build, naming every problem at once |
| A part has nothing to draw or keep it | "secrets are kept by a backend, and there is no src/index.ts" | Refuses the build |
| `defineUi` gives other parts than `quark.json` names | "defineUi's … are …, and quark.json names …" | The UI doesn't load |
| A carried package isn't installed with npm | "… must be installed with npm …", or "… has no package record for …" | Refuses the build |
| A bundle reaches an addon anyway | `QUARK_ADDON_BUNDLED` | Refuses the build |
| `files` lists a file outside the quark's folder | "files lists … which it can't copy" | Refuses the build |

## Reference

<details>
<summary><b>The package's parts, and what Matter does with each</b></summary>

`QUARK_PACKAGE` (`src/sdk/build/package-manifest.ts`) says where each part goes. `QUARK_SOURCE` (`source-manifest.ts`) says where it comes from.

| Part | Source | In the package | What Matter does with it |
| --- | --- | --- | --- |
| Backend | `src/index.ts` | `matter/backend.mjs` | Runs it in the quark's own process ([A quark's life](quark-processes.md)) |
| UI | `ui/index.tsx`, `ui/views.ts` | `matter/ui.js`, `matter/ui.css` | Draws its windows, settings pages, backgrounds, cards and gluons in Matter's page |
| Icon | `icon.svg` | `matter/icon.svg` | Shows it wherever the quark is named |
| Themes | `themes/<name>/colors.toml` | `matter/themes/` | Adds them to Appearance as `<quark>/<name>` (`src/server/themes.ts`) |
| Skills | `skills/` | `skills/`, `.claude-plugin/plugin.json` | Gives them to Matter's agents as the plugin `matter-<id>` |
| Contract | `public/` | `matter/contract/`, its `package.json` naming the quark (`matterQuark`) | Hands it to every consumer's build ([Quarks that use each other, and gluons](dependencies-and-gluons.md)) |
| Cards | the views `ui/views.ts` marks as cards | `matter/cards/<view>.html` | Serves each as an MCP App document at the endpoint |
| Files | `files` in `quark.json` | `matter/files/<name>` | Ships them with the package, such as a library's own worker |
| Notices | the licence and notice files of the packages whose code is in the bundles | `matter/THIRD-PARTY-NOTICES.txt` | Written when any third-party npm package's code reached the quark's bundles; omitted when none |
| Carried packages | `node_modules/` | `node_modules/` | Resolves them for the backend from this copy alone |

A headless quark has no window or custom settings pages. Matter can still draw its declared setting rows. A UI without a `window` still draws its settings pages, backgrounds, cards, gluons and Controller. A package of themes runs nothing.

</details>

<details>
<summary><b>The manifest: source fields and derived fields</b></summary>

`src/sdk/build/package-manifest.ts` says which fields are whose: `readSource` reads the source, `completeManifest` writes the built one. `manifest.ts` is the built manifest's schema.

| Written by the author | Derived by the build (`DERIVED`) |
| --- | --- |
| `id`, `title`, `version`, `kit`, `description`, `platforms`, `settings`, `guides`, `permissions`, `secrets`, `files`, `backgrounds`, `window`, `bundleExternals` | `backend`, `renderer`, `styles`, `icon`, `themes`, `contract`, `operations`, `views`, `cards`, `gluons`, `services`, `settingRows`, `commands`, `exports`, `optionalDependencies`, `forks`, `builtWith`, `runtime` |

A built command does one thing, and never two: its `action` is `{ run }` (a method, by its service's whole address), `{ open, params? }` (a view, its params checked by the build), or absent for a window's own command (`manifestCommand`, `manifest.ts`). The shortcuts registry reads that schema's type.

For `icon` the refusal is "the icon is icon.svg beside quark.json; remove icon". `bundleExternals` stays out of the built manifest. `isBuiltPackage` tells a package from a source: its `quark.json` names an icon, and it has a `matter/` folder.

</details>

<details>
<summary><b>How the backend loads</b></summary>

The backend is ESM (`matter/backend.mjs`), loaded with native `import()` (`src/quark-host/quark-loader.ts`) and a scoped resolver for kit packages and the packages it carries (`externals`). Dynamic imports, import conditions and top-level await keep Node's semantics. Source maps keep the quark's file names in stacks.

</details>

<details>
<summary><b>Carried packages</b></summary>

`carryPackages` (`src/sdk/build/quark-build.ts`) walks only the dependencies that load a compiled addon (`nativeDependencies`), those `bundleExternals` lists, and their runtime dependencies, through npm's hidden lockfile (`node_modules/.package-lock.json`). It copies their installed layout into the package's `node_modules/`. Its refusals: "The packages the quark keeps out of its bundle must be installed with npm, which records them in node_modules/.package-lock.json" with no lockfile; "npm's node_modules/.package-lock.json has no package record for …"; and, for a missing runtime dependency, "… has no X required by Y; run npm install".

A carried package resolves from its own copy alone: Node would go on up the folders for what the copy lacks. Anything else resolves from `alsoFrom` where Matter names one (`runQuark` names the quark's folder, `src/testing/index.ts`), then from Matter's installation.

</details>

<details>
<summary><b>Backgrounds</b></summary>

A UI may draw backgrounds. `src/renderer/backgrounds.tsx` lists them from the manifests of enabled quarks and draws them on the stage in the quark's scope; a phone's, from those of every computer it reaches ([the page's state](shell.md)).

</details>
