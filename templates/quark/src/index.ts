import { randomUUID } from "node:crypto";
import { PALETTE_LIMITS } from "@matter/sdk";
import { callLine, defineQuark, implement, Palette, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { views } from "../ui/views.js";
import { type Item, ItemGone, List } from "./service.js";

/** The newest items Matter's search holds: well inside its limits
 * (`PALETTE_LIMITS`), whatever the titles. */
const SEARCHED = 200;

/** Each item as Matter's search finds it: by its title, opening the list,
 * with ticking it off as its action. */
const entryOf = (item: Item) => ({
  id: item.id,
  title: Array.from(item.title).slice(0, PALETTE_LIMITS.titleChars).join(""),
  kind: "Item",
  detail: item.done ? "Done" : "To do",
  target: Palette.open(views.list, {}),
  actions: [
    {
      id: "done",
      title: item.done ? "Mark not done" : "Mark done",
      target: Palette.run(List.setDone, { ids: [item.id], done: !item.done }),
    },
  ],
});

export default defineQuark({
  services: [List],
  start: Effect.gen(function* () {
    // The items live in the quark's data folder, so they outlive updates and restarts.
    const list = yield* State.stored(List.state, { file: "list.json", initial: { items: [] } });
    // One `setDone` or `remove` at a time: each checks its items are there before `change`, which can't refuse.
    const lane = yield* Semaphore.make(1);
    // Matter's search holds what was published last: one at a time, each
    // the list as it is then, so a later change is never overtaken.
    const publishing = yield* Semaphore.make(1);
    const publish = publishing.withPermit(
      Effect.flatMap(list.get, ({ items }) =>
        Palette.publish(items.slice(0, SEARCHED).map(entryOf)),
      ),
    );
    yield* publish;
    return [
      implement(
        List,
        {
          state: list,
          items: () => Effect.map(list.get, ({ items }) => items),
          add: Effect.fn(function* ({ title }) {
            const item = {
              id: randomUUID(),
              title: title.trim(),
              done: false,
              at: new Date().toISOString(),
            };
            yield* list.change((draft) => {
              draft.items.unshift(item);
            });
            yield* publish;
            return item;
          }),
          setDone: Effect.fn(function* ({ ids, done }) {
            const chosen = new Set(ids);
            const found = (yield* list.get).items.filter((item) => chosen.has(item.id));
            if (found.length < chosen.size) return yield* new ItemGone();
            yield* list.change((draft) => {
              for (const item of draft.items) if (chosen.has(item.id)) item.done = done;
            });
            yield* publish;
          }, lane.withPermit),
          remove: Effect.fn(function* ({ ids }) {
            const chosen = new Set(ids);
            const found = (yield* list.get).items.filter((item) => chosen.has(item.id));
            if (found.length < chosen.size) return yield* new ItemGone();
            yield* list.change((draft) => {
              draft.items = draft.items.filter((item) => !chosen.has(item.id));
            });
            yield* publish;
          }, lane.withPermit),
        },
        {
          describe: {
            remove: ({ ids }) =>
              Effect.succeed(callLine`Remove ${ids.length} ${ids.length === 1 ? "item" : "items"}`),
          },
        },
      ),
    ];
  }),
});
