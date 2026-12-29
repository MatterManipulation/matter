import { Call, callLine, defineQuark, implement, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { Board, NoSuchCard } from "./service.js";

export default defineQuark({
  services: [Board],
  start: Effect.gen(function* () {
    const board = yield* State.stored(Board.state, {
      file: "board.json",
      initial: {
        cards: [
          { id: "c1", title: "Launch plan", column: "Doing" },
          { id: "c2", title: "Matter test", column: "Backlog" },
        ],
      },
    });
    const found = (card: string) =>
      Effect.flatMap(board.get, ({ cards }) => {
        const named = cards.find((each) => each.id === card);
        return named ? Effect.succeed(named) : Effect.fail(new NoSuchCard({ card }));
      });
    const change = (card: string, patch: { column?: string; title?: string }) =>
      Effect.andThen(
        found(card),
        board.change((draft) => {
          const named = draft.cards.find((each) => each.id === card);
          if (named) Object.assign(named, patch);
        }),
      );
    return [
      implement(
        Board,
        {
          state: board,
          read: () => Effect.map(board.get, ({ cards }) => cards),
          move: ({ card, to }) => change(card, { column: to }),
          rename: ({ card, title }) =>
            Call.use((call) => change(card ?? call.ownAgent ?? "", { title })),
          clear: () => board.set({ cards: [] }),
        },
        {
          describe: {
            move: ({ card, to }) =>
              Effect.map(found(card), ({ title, column }) =>
                column === to ? undefined : callLine`Move ${title} from ${column} to ${to}`,
              ),
            rename: ({ card, title }, { ownAgent }) =>
              card === undefined && ownAgent === undefined
                ? Effect.succeed(callLine`Rename a card to “${title}”`)
                : Effect.map(
                    found(card ?? ownAgent ?? ""),
                    (named) => callLine`Rename ${named.title} to “${title}”`,
                  ),
          },
        },
      ),
    ];
  }),
});
