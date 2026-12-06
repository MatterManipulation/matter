---
title: Working with other quarks
summary: Connect quarks through contracts and gluons.
---

![The consumer lists counter.v1 in uses and calls count.read(), and Matter routes the call to the provider, which implements counter.v1](figure:contract-call)

## Offer an interface

A contract is a module in the provider's `public/`, published as the package `@matter/<id>`. The `provider` example's `public/counter.ts`:

```ts
import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const counter = publicInterface(
  { provider: "example-provider", name: "counter" },
  { v1: { read: { output: Schema.Int }, add: { input: { by: Schema.Int }, output: Schema.Int } } },
);
```

The provider lists `counter.v1` in its `services` and returns `implement(counter.v1, { read, add })` from `start`. `(yield* Call).caller` names the quark calling it.

## Use one

The `consumer` example's `src/index.ts`, without its leading comment on the contract it carries:

```ts
import { counter } from "@matter/example-provider/counter";
import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { Tally } from "./service.js";

export default defineQuark({
  services: [Tally],
  uses: [counter.v1],
  start: Effect.gen(function* () {
    const count = yield* counter.v1;
    return [implement(Tally, { total: () => count.read() })];
  }),
});
```

1. Install the provider in Matter.
2. Run `matter-quark link` in the consumer's folder, which links the provider's contract while you write.
3. Carry the contract before you publish: copy the provider's `public/` folder whole to `contracts/<id>` in the consumer, name it in the consumer's `package.json` as `"@matter/<id>": "file:./contracts/<id>"`, and run `npm install`. The `consumer` example carries Counter's this way, in `contracts/example-provider`. The consumer then installs where the provider isn't, and its own copy comes first where it is.
4. Build and install the consumer. With neither a carried copy nor the provider installed, the build fails with `PROVIDER_MISSING`.

A contract the consumer doesn't list in `uses` fails to compile with `NotInUses`. A state member reaches it as a Stream.

## When the provider isn't there

The consumer runs while a provider is off or missing. Its calls fail with `DEPENDENCY_UNAVAILABLE` and Matter's guidance. Let that reach the window and the agent, never an empty value in its place. A write that was interrupted may have run: check before you repeat it.

## Change an interface

Add members to a version as you like. A changed or removed member goes in a new version beside the old, and the provider implements both while consumers use the old one. See [Dependencies](/docs/quark-contract#dependencies).

## Offer items as gluons

A gluon is a live item a quark offers, which others hold and its owner draws wherever it's held.

![The owner offers find and describe, the person picks an item, the holder keeps its reference, and the owner draws it live wherever it is held](figure:gluon-held)

The `gluons` example declares the kind in `ui/views.ts`, with the place it opens at:

```ts
"pinned-note": { title: "Note", gluon: { place: "note" } },
```

and implements it in `start`, beside its own service:

```ts
implement(Pinned, {
  find: ({ query, limit }) => Effect.map(notes.get, (s) => found(s.notes, query, limit)),
  describe: ({ id }) =>
    Effect.map(notes.get, (s) => {
      const note = s.notes.find((n) => n.id === id);
      return note ? described(note) : { gone: true as const };
    }),
}),
```

- `Pinned` is `Gluons.of("pinned-note")`, listed in `services`.
- `find` answers `{ items: [{ id, title }], more }`, recent items without a query. `describe` answers `{ title, status?, needsYou?, newer? }`, or `{ gone: true }` only for known absence. `newer` is the ID of the item that supersedes this one, a newer version or round: the pane beside a conversation goes to it by itself. Wait for stored items to load; failed loading or incomplete discovery needs a coded failure.
- `yield* Gluons.changed("pinned-note", id)` has Matter describe the item again wherever it shows.
- `defineUi`'s `components` draws the kind, with `id`, `open(view, params)`, `place` (`preview` for looking, `pane` for using) and `framed` (Matter already offers the way to its window). Keep previews from taking live surfaces, and leave the way out to Matter when `framed`.
- An ID names one item for good. Agents get the reference, not the contents: name the tool that reads an item in your [skill](/docs/make/skills).

## Hold gluons

`GluonList` from `@matter/ui` draws the items your quark keeps, and saves the person's changes through your method:

```tsx
<GluonList
  held={entry.gluons}
  onChange={(gluons) => void linking.run({ id: entry.id, gluons })}
  listKey={entry.id}
  label="Linked"
/>
```

Keep each reference as it came. `holder: { kind, id }` keeps the list's own item out of its picker, and a list the person can't change is a `GluonBox` for each item. Holding grants no access: read through the owner's contract or tools. See [Gluons](/docs/quark-contract#gluons).

A contract answers plain data, an item's ID say. To hold an item a provider you use made, ask Matter for its reference: `yield* Gluons.ref(shelf.v1, "shelf-item", id)` answers it once the provider has described the item, and fails `GLUON_GONE` if it is gone or `DEPENDENCY_UNAVAILABLE` while the provider isn't running.
