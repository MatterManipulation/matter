# Choices for the site

Every standing choice about the site, by topic, as a rule with its reason. Rewrite an entry when a choice changes.

## The site as a whole

- The design is free, and polished to the last detail. No intro animation for now.
- Matter has its own character: never copy another website.
- Readers are both technical and non-technical people.
- The site is public facing: ship nothing that isn't ready for the rest of the world.
- No AI slop. See [voice.md](voice.md).
- The landing is built around the story: why Matter, what quarks are, and the philosophy behind it. Prose is cut. A first version that was indistinguishable and full of prose told none of this.
- The site opens in **Retro 82** (Appearance's theme). Site default only; Matter keeps its own.
- The bar for the whole site: be clear about what Matter is and does, and the idea, philosophy and concept around it. A site that can't be clear about that has missed the mark.
- Hero: **Matter**, "Yours to shape", then "The open-source workspace where you and your agent work side by side." Under the download buttons, in the small builds line style: "Works with the account you already have: Claude, ChatGPT or Google. Or bring your own models with OpenCode or Pi."
- Pixel title fonts turn only titles pixel, as in Matter.
- The site follows the particle movement of Matter's first open, in good taste: subtle but powerful. Its text is the best it can be, and its documentation clear, concise and useful. Something too hard to explain may mean the design is bad.
- Pages with no outline beside them take that column too: an empty left side looks wrong.

## The story on the landing

- Tells why Matter exists (no two people work the same way, so Matter does not come finished), what quarks are, and what holds them together, in the site's own words: better than a plain account, never forced.
- No hadrons, and no sentence that explains the names by physics ("In physics, quarks bound by gluons make matter." was removed): nothing on the landing asks for prior knowledge, and the names stand as product words.
- Speak of Matter as open source.
- Particles move with scroll, polished and in good taste. The same three quarks go from apart, to two bound by a gluon, to all three bound.
- Particles are Matter's own (`src/renderer/particles/grains.ts`, the soft dots of `src/renderer/mark-painter.ts`), and each of the story's three beats lands once, then rests: each quark is a bright core in its colour with grains in orbit beside its words; a gluon's grains are thrown from one quark to the other and flow a while; as the last bond closes a soft ring of light leaves the three and their grains fall into one shared orbit. A version that was subtle but not powerful was redone this way. Hero dust takes one slow breath once arrived. The hero name is Matter speaking: crisp words with faint dust out of the galaxy that settles about them and leans from the pointer. Particles move only while the page or pointer moves them, then settle; under reduced motion each step is drawn still and the hero has no dust.
- The story shows and never explains the mechanics underneath: they are not the focus, and explaining them reads as AI slop. The switches window (now allowed actions) and mechanics left the landing for this.
- Each beat is one plain line: a few more words than a slogan, never prose.
- Copy never refers to the example quarks and never forces a contrived example into a line.
- The Gluons line: "Quarks can work together, each using what the others know and do."
- A first visitor must be able to tell what Matter does and how it differs from just using the agent: the site articulates the idea, the product and the philosophy. The planned answer: show Matter in use, a drawn desktop full of quarks working together beside the examples, Projects as the main window and two everyday quarks beside it, with no caption about days or weeks. On hold while the clearer copy ("You ask. Your agent builds it.", the physics line under Matter; "It stays." cut, see [voice.md](voice.md)) is seen first.

## The examples

- One example is too simple, so the landing has switchable use cases, each as polished as the next, each a different person and use, and wide enough to show Matter can be anything (photography and 3D scenes among them): now Shop, Invoices, Dinners, Bookings, Reviews, Photos and Scenes (`site/src/components/landing/examples/`).

## Agents and logos

- Official icons, and no boxes-and-arrows diagram: the Open section shows Matter's real engine picker.
- Use OpenAI's mark, not Codex's, on a black background like Claude's. Drawn straight on the card, unaltered, white on dark themes and black on light ones.
- The picker shows every engine Matter's picker shows, each with its Matter line. Engines without a mark on the site (OpenCode, Pi, Antigravity) show a monogram: their first letter in the card's type on the theme's sunken surface inside the mark's box so all cards start at the same edge. No new asset. If it looks wrong, the fallback is no marks on any card.

## Documentation

- Complete, polished and informative documentation of Matter, for both readers.
- Follow the tone and style of good developer-tool documentation. See [voice.md](voice.md).
- No policy statements as rules, such as "installing from Git means ask first".
- No chained-clause intros: a page or section intro is one short line, or nothing.
- A figure caption never narrates what its drawing shows.
- Matter is a normal app: the site presents no workarounds for what isn't built yet. No AppArmor profile, keyring flag, Git setup or manual updates. Matter updates itself. What macOS or Windows shows when it can't verify who made a download, and the safe way past it for a Matter from this site (**Open Anyway** in Privacy & Security, **More info → Run anyway**), is on the site, written to stay true once the builds are notarised and signed. Never a step that turns Gatekeeper off or strips a file's attributes.
- The changelog stays in the repository and off the site.
- The install page ends with **Code signing policy**, linked from every page's footer: SignPath Foundation asks for that term on the home and download pages. It names the maintainer and his GitHub account, the one name on the site, because SignPath asks for each role's members. It says the Windows builds are signed once SignPath accepts Matter, so it holds before and after.
- No walls of text, on the site or in the repository: a page orients in one screen, with a figure wherever there is a structure or sequence, steps and tables over paragraphs, and the common path first.
- While writing documentation, find design gaps: what can't be explained elegantly is a design gap, in the agent SDK or Matter. Report them; never patch them silently.
- Every claim is true of Matter as it is. Big copy changes get a fresh truth pass from two reviewers working apart, a Codex session and a Claude subagent.
- Comparing Matter's modularity with other tools stays internal research, never on the site.
- First open asks how Matter's agent works: **Works on its own**, **Decides when to ask**, **Asks before each change**, with nothing chosen for the person, changed in **Settings → Providers → Permissions**. Never say the agent has full access by default, and never name engine modes. "Risky" is too loaded.
- The line under **Decides when to ask**: "Judges each step itself: most go ahead, some ask you, some it stops." Claude's Auto can refuse a send without asking, so "asks you about the rest" would be untrue.
- What agents may do as the person is an **allowed action**, never a "switch". **Permissions** names only the agent's mode. The agents' own options are **controls**.

## Running it

- Deploying to mattermanipulation.com waits for the maintainer's word, as does pushing. The site costs nothing but the domain. Access keeps it private until it opens.
- The documentation sidebar keeps its scroll from page to page.
- Linux downloads: the `.deb` (Debian, Ubuntu and their family; installs the AppArmor profile Ubuntu 24.04 and newer need), with the tarball as "other distributions" under it.
