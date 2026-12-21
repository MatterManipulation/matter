# Writing

Documentation, comments, commit messages, specs, UI copy, quark descriptions, agent text and reports.

Avoid AI slop: text that sounds competent, says little and has no point of view. Every line earns its place by changing what the reader does or understands.

Write:

- One idea per sentence, in plain verbs and concrete nouns.
- The specific claim over the grand one: "Copy one for your agent", not "brings your quarks and your agent together".
- Claims the code makes true today, checked against the controlling line; use "only", "never" and "always" only where code enforces them.
- Words that never claim more safety than code gives: "private", "only you" or "blocked" only where enforced.
- UI and documentation sentences that hold in every state they appear in.
- The shape the content has: steps when order matters, a table when items share attributes, an example, a short paragraph.
- Documentation with diagrams, visual explainers and little prose, never walls of text.

Cut on reread:

- "Not X, but Y", "isn't just X", and reflexive lists of three.
- Clause chains, semicolons joining two thoughts, trailing "-ing" clauses and reassurance tails ("either way", "so you never have to").
- Vague-grand words: seamless, powerful, robust, effortless, leverage, unlock.
- Hedges and stock phrases: "it's worth noting", "essentially", "in order to".
- Restating a heading, control or what was just shown, and summaries of what was just said.
- Bold, bullets and headers where a sentence suffices.

A page in `docs/architecture/` is a lean map, because code is the reference. Keep only, in order: what it does for a person, its diagram, **Rules** (true invariants a change must keep), **How it fails** (non-obvious failure modes) and **Where it lives** (a short pointer to source files). Omit `## Reference` code narration and `Turned down:` history. Plain words first, code names after.

When a name changes, grep for the old one. Adapted code keeps its licence line ([effect.md](effect.md)). The website's voice lives in `.agents/skills/matter-website/voice.md`.

A change to the kit's public declarations (`@matter/sdk`, `@matter/ui`, `@matter/testing`, source `quark.json`) gets a new version: update `KIT` in `src/sdk/kit-version.ts`, the `## Kit <UTC yyyy.mm.dd.hh>` heading in `src/sdk/KIT-CHANGES.md` and `DECLARED` in `tests/kit-version.test.ts` together; that test fails on declarations that changed without one. `fillKit` stamps the current `kit` onto copies Matter makes. Until Matter's first release, `KIT-CHANGES.md` holds one section with no `### Breaking` entries; what the kit gains goes in the guide and contract.
