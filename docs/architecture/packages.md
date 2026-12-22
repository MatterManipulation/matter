# What a built quark holds

A [quark](../glossary.md#quark)'s author writes a source folder; the build turns it into a self-contained [package](../glossary.md#package) with compiled assets and a `quark.json` carrying all derived declarations so Matter knows what a quark offers without running it.

```mermaid
flowchart LR
    SJ["quark.json<br/>as the author wrote it"] -->|"build"| PJ["quark.json<br/>with derived fields"]
    SB["src/index.ts"] --> PB["matter/backend.mjs"]
    SU["ui/index.tsx"] --> PU["matter/ui.js, ui.css"]
    SP["public/"] --> PC["matter/contract"]
```

## Rules

- **One flat `quark.json`; build derives the rest.** Source manifests list only author fields—stating any derived field (`DERIVED`, or `icon`, which is always `icon.svg`) fails the build. The build validates the completed manifest with Matter's install schema (`parseManifest`) before emitting the package.
- **Valid part combinations.** Every quark must include at least one of a backend, a UI, themes, or skills (`partsProblems`): windows, backgrounds, and settings pages require a UI; secrets require a backend. Headless quarks still get host-drawn setting rows; theme-only and skills-only packages run no process.
- **Exact UI parity.** A UI loads only when `defineUi` exports the exact views, cards, gluons, backgrounds, and settings pages named in `quark.json` (`src/renderer/quark-runtime.tsx`).
- **Bundled by default; carried packages are isolated.** Backends build to ESM (`matter/backend.mjs`, loaded via native `import()` with source maps) with dependencies bundled—except native addons and `bundleExternals` (plus their runtime dependencies), which `carryPackages` copies from npm's hidden lockfile (`node_modules/.package-lock.json`) into the package's `node_modules/`. Carried packages resolve strictly from the package's own copy; Effect resolves to the process's shared copy; [kit](../glossary.md#kit) packages resolve from Matter's installation (`externals`).
- **Single-action commands.** Built commands have exactly one action—`{ run }`, `{ open, params? }`, or window-local—checked at build (`manifestCommand`).

## How it fails

| Failure | What the author sees | What Matter does |
| --- | --- | --- |
| Source `quark.json` states a derived field or `icon` | Lists every invalid/derived field | Refuses the build. |
| Part lacks its required backend or UI | e.g., secrets without `src/index.ts` | Refuses the build. |
| `defineUi` exports differ from `quark.json` | Mismatched part names | UI refuses to load. |
| Carried package lacks npm lockfile record or runtime dep | Missing lockfile or dependency message | Refuses the build. |
| Native addon pulled into bundle | `QUARK_ADDON_BUNDLED` | Refuses the build. |
| `files` entry escapes the quark folder | Cannot copy outside folder | Refuses the build. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Source/built manifests & package layout (`QUARK_PACKAGE`) | `src/sdk/build/source-manifest.ts`, `src/sdk/build/package-manifest.ts`, `src/sdk/build/manifest.ts` |
| Bundling, third-party notices & carried packages | `src/sdk/build/quark-build.ts` |
| Backend ESM loading & external resolution | `src/quark-host/quark-loader.ts`, `src/quark-host/externals.ts` |
| UI parity check, stage backgrounds & themes | `src/renderer/quark-runtime.tsx`, `src/renderer/backgrounds.tsx`, `src/server/themes.ts` |
