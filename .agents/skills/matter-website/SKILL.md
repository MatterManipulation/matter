---
name: matter-website
description: Matter's website in site/ (mattermanipulation.com): its landing, documentation, Quarks page and design. Use before changing any of its pages, copy, look or build, and when given a choice or critique about it.
---

# Matter's website

The site is `site/`: an Astro build styled with Matter's own surfaces (sky, glass windows, mark, themes, fonts), a landing telling why Matter exists, the official quarks, and documentation for people who use Matter and people who build quarks. Every page is held to a public bar. The site's choices live in [decisions.md](decisions.md) and win over taste and habit.

## What holds on every change

- **No AI slop.** Read [voice.md](voice.md) and `.agents/skills/matter-build/writing.md` before writing copy or documentation.
- **A finished app.** Present Matter as a normal app that installs, opens and updates itself. Never document an unbuilt gap as a workaround.
- **True to the code.** Check every claim against `src/`, `quarks/` and `templates/` in the same checkout; cut anything unconfirmed.
- **Matter's own character.** Use Matter's art (pixel sky, quark particles, mark), `src/renderer/styles` and theme colour roles. Never copy or name other products' sites in the site, code, commits or documentation.
- **Nothing private.** No people's names, companies, private repositories, hosts, machines or access details on a page.

## Where things are

- Pages: `site/src/pages/` (`index.astro`, `quarks.astro`, `404.astro`, generated reference pages under `docs/reference/`).
- Documentation: `site/src/content/docs/<section>/<page>.md`, ordered by `site/src/lib/nav.ts` (the build fails on mismatches).
- Landing: `site/src/components/landing/` (seven examples in `examples/`, particle story in `story.ts` and `Particles.tsx`, hero dust in `HeroDust.tsx`, drawn by `grain-field.ts`).
- Styles: `site/src/styles/`. Build and traps: [build.md](build.md).

## Checking and keeping this skill alive

- Run `pnpm site:build` to build Matter, the site, the Pagefind search index and link checks. Look at changes in Matter's Browser quark at phone and desktop widths, in Retro 82 and a light theme; hand the maintainer the development server address to review looks.
- Update this skill in the same commit: record a new choice or critique as a rule with its reason in [decisions.md](decisions.md), with no name or date (rewrite superseded choices rather than stacking them); add rejected lines with reasons to [voice.md](voice.md); record build traps in [build.md](build.md).
