# How the site is built, and its traps

An Astro static build (`site/astro.config.ts`) with React islands, custom remark Markdown plugins, Pagefind search and a Cloudflare Worker (`site/worker.ts`) serving `site/dist`, downloads, updates, and the marketplace's listing and archives from a bucket of their own, which the `quarks` repository's publish writes. Scripts in `package.json`: `site`, `site:build`, `site:deploy`, `site:upload`.

## One source for every fact

- Reference pages generate from Matter's code (`site/src/lib/reference.ts`: tools, themes, fonts, colour roles, platforms). Change the code, not the page.
- `REPO_DOCS` (`site/src/lib/repo-links.ts`) renders `architecture.md`, `quark-contract.md` and `glossary.md` directly, turning source and `architecture/*.md` links into code text or GitHub links. `CHANGELOG.md`, `not-done.md` and `architecture/*.md` stay off the site.
- Landing windows use Matter's real stylesheets and components; engines come from `src/agent/engines.ts`.
- Themes and fonts emit CSS per `[data-theme]` and `[data-font]` at build time (`site/src/lib/appearance.ts`), restored before first paint.

## Traps

- **Fresh clone:** run `pnpm exec astro sync --root site` (or `pnpm site:build`) before `pnpm typecheck` so `site/.astro/` generated content types exist.
- **Node:** must match the Node Electron carries (`>=24.21.0` in `package.json`); older Node fails install and build.
- **Markdown plugins:** Astro 7's default Markdown processor ignores remark plugins, so the config uses `unified()` from `@astrojs/markdown-remark`. `forgetStaleRenders()` drops `site/.astro/data-store.json` when plugin or figure files change (`figures/*.ts` is auto-globbed; add any other new imported plugin file to its list).
- **Development server under an agent:** `astro dev` backgrounds itself and times out unless passed `--ignore-lock`.
- **SSR:** an island that reads the browser at render (Matter's conversation reads the clock) needs `client:only`. The landing transcript renders once as static markup with no timer.
- **Routes:** `build.format: "file"` avoids trailing-slash redirects.
- **Worker routes:** with `not_found_handling: "404-page"`, Cloudflare serves the 404 page on browser navigations unless the path is in `assets.run_worker_first` (`site/wrangler.jsonc`: `/download/*`, `/updates/*`, `/marketplace/*`). `curl` and `wrangler dev` without `Sec-Fetch-Mode: navigate` hide this.
- **Links:** `site/links.ts` runs after the build and fails on broken links or anchors (renaming a heading changes its anchor).
- **Lint:** Biome disables unused-import rules on `.astro` files. `noDescendingSpecificity` requires base rules before contextual ones; use `:where()` to keep shared rules low-specificity.
- **Animation:** the sky steps on Matter's clock; landing particles (`grain-field.ts`) move only while the page or pointer moves them and settle. Nothing loops at rest, and everything stays still under reduced motion.
- **Canvas sizing:** a canvas positioned with `inset` keeps its 300 by 150 size unless given explicit `width` and `height`.
- **Phone width:** negative-inset word halos widen a phone's layout viewport unless `html` clips overflow (`body` alone does not). Check `innerWidth` at 390 px, not only screenshots.
- **Particles on a light theme:** draw `source-over` as the mark does; `multiply` cost 130 ms a frame on a software GPU.
- **Documentation Markdown:** callouts use `> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`; per-system fences use `system=macos|windows|linux`; figures use `![alt](figure:<name>)` (`site/src/lib/figures.ts`).
- **Figures:** prefer `flow([...])` (a string between two boxes labels the arrow) or `steps([...])` in `site/src/lib/figure-shapes.ts`, drawn as HTML so they follow the theme and reflow at phone width. Place section figures in `site/src/lib/figures/<section>.ts`; custom figures go in `figures.ts` with a narrow variant.
- **Mermaid:** repository documentation under `docs/` renders `mermaid` fences client-side (`site/src/lib/diagrams.ts`), loaded only on pages that have one; wide diagrams scroll sideways on phones. Site-native pages use figures, not Mermaid.
- **Folded sections:** `<details>` in repository documentation is styled by `site/src/styles/prose.css`.
- **Logos:** `site/src/assets/engines/*.svg` are inlined so marks follow the theme; their licence is `site/public/engines/LICENSE.txt`.

## Deploying and seeing it

- Run `pnpm site:deploy` from a worktree at the commit to ship, not from a checkout where a development Matter runs, because it builds Matter too.
- `site:deploy` replaces pages only; run `pnpm site:upload` for downloads when documentation describes new features.
- View live changes on a dedicated development port through Matter's Browser quark at 390 px and 1280 px, in Retro 82 and a light theme. Each documentation page is a fresh load, so persistent state (such as sidebar scroll) restores via an inline script before first paint.
