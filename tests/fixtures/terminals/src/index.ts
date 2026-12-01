import {
  Call,
  defineQuark,
  implement,
  Processes,
  Quark,
  State,
  Windows,
} from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { views } from "../ui/views.js";
import { terminalsService as Terminals } from "./service.js";
export default defineQuark({
  services: [Terminals],
  start: Effect.gen(function* () {
    const state = yield* State.memory(Terminals.state, { printed: "" });
    const { dataDir } = yield* Quark;
    const pty = yield* Processes.pty(process.platform === "win32" ? "cmd.exe" : "/bin/sh", [], {
      cwd: dataDir,
      cols: 80,
      rows: 24,
    });
    yield* Quark.background(
      Stream.runForEach(pty.output, (chunk) =>
        state.change((draft) => {
          draft.printed = (draft.printed + chunk).slice(-8000);
        }),
      ),
    );
    return [
      implement(Terminals, {
        state,
        open: Effect.fn(function* () {
          yield* Windows.open(views.terminal, { id: 1 });
          return 1;
        }),
        write: ({ data }) => pty.write(data),
        which: () => Effect.map(Call, (call) => call.id),
      }),
    ];
  }),
});
