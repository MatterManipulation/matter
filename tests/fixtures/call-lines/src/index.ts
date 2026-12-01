import { Agents, Call, callLine, defineQuark, implement, Quark, State } from "@matter/sdk/backend";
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
          // A name that tries to read backwards: its line shows it in order.
          { id: "c3", title: "Invoice \u202egnp.exe", column: "Backlog" },
          { id: "long", title: "x".repeat(200), column: "Backlog" },
          { id: "multiline", title: "Draft\ncopy\tnew", column: "Backlog" },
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
          openAgent: ({ card }) =>
            Quark.use(({ dataDir }) =>
              Agents.open({ key: card, name: "Builder", folder: dataDir }).pipe(Effect.asVoid),
            ),
        },
        {
          // Matter's tests: "slow" never answers, "spread" answers several long lines.
          describe: {
            move: ({ card, to }) =>
              card === "slow"
                ? Effect.never
                : card === "invalid"
                  ? // A JavaScript describer's bad interpolation is a defect.
                    Effect.sync(() => callLine`Move ${undefined as never} to ${to}`)
                  : card === "spread"
                    ? Effect.succeed(`Move\t${"far ".repeat(40)}to ${to}\nand back`)
                    : Effect.map(found(card), ({ title, column }) =>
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
