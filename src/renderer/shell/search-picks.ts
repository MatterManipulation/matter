import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import { toast } from "sonner";
import type { DesktopBridge } from "../../sdk/desktop.ts";
import { type Problem, problemLine } from "../../sdk/errors.ts";
import type { PaletteRun } from "../../sdk/palette.ts";
import { unreached } from "./computers.ts";
import { asked, request, told } from "./main.ts";
import { matterOn } from "./registry.tsx";

/** A search-box row that runs in its quark: an operation its index names,
 * or one of its commands, in the run the person sees. */
export type SearchRun =
  | { readonly kind: "operation"; readonly run: PaletteRun }
  | {
      readonly kind: "command";
      readonly quark: string;
      readonly call: Parameters<DesktopBridge["call"]>[1];
    };

/** A search-box pick that runs on a computer: it says at once that it runs,
 * then that it is done or why not, in its own toast, the search box long closed. */
export const searchPickAtom = Atom.family((computer: string) =>
  request((get) => {
    const desktop = matterOn(get, computer);
    return (pick: SearchRun, label: string) =>
      Effect.suspend(() => {
        const shown = toast.loading(`${label}…`);
        const ran: Effect.Effect<void, Problem> = !desktop
          ? Effect.fail(unreached(get.registry, computer))
          : pick.kind === "operation"
            ? Effect.flatMap(
                asked(() => desktop.palette.run(pick.run)),
                (reply) => (reply.ok ? Effect.void : Effect.fail(reply.problem)),
              )
            : Effect.flatMap(
                asked((signal) => desktop.call(pick.quark, pick.call, signal)),
                (reply) => (reply.ok ? Effect.void : Effect.fail(reply.error)),
              );
        return told(ran).pipe(
          Effect.tap(() => Effect.sync(() => toast.success(`${label}: done`, { id: shown }))),
          Effect.tapError((problem) =>
            Effect.sync(() => toast.error(problemLine(problem), { id: shown })),
          ),
        );
      });
  }),
);
