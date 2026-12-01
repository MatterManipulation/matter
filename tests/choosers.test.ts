import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { ChooserUnavailable } from "../src/contract/desk.ts";
import { ChooserDesk } from "../src/server/choosers.ts";
import { OpenDesk } from "../src/server/desks.ts";
import { registerShellIpc } from "../src/server/shell-handlers.ts";

const CANT_OPEN = {
  code: "CHOOSER_UNAVAILABLE",
  message: "Matter couldn't open the file picker.",
  guidance: expect.stringMatching(/try again/i),
};

test("a folder, file or save chooser that can't open answers its failure, and a cancelled one none", async () => {
  const handlers = new Map<
    string,
    (...args: unknown[]) => Effect.Effect<unknown, unknown, ChooserDesk | OpenDesk>
  >();
  registerShellIpc(((path: string, handler: never) => handlers.set(path, handler)) as never);
  const asked = (path: string, desk: ChooserDesk["Service"]) =>
    Effect.runPromise(
      (handlers.get(path)?.() ?? Effect.die(`${path} isn't answered`)).pipe(
        Effect.match({ onFailure: (failure) => ({ failure }), onSuccess: (chose) => ({ chose }) }),
        Effect.provideService(ChooserDesk, desk),
        Effect.provideService(OpenDesk, {} as OpenDesk["Service"]),
      ),
    );
  const refusing = {
    folder: () => Effect.fail(new ChooserUnavailable()),
    file: () => Effect.fail(new ChooserUnavailable()),
    saveAs: () => Effect.fail(new ChooserUnavailable()),
  };
  const cancelled = {
    folder: () => Effect.succeed(undefined),
    file: () => Effect.succeed(undefined),
    saveAs: () => Effect.succeed(undefined),
  };
  for (const path of ["matter.pickDirectory", "matter.pickFile", "matter.pickSaveFile"]) {
    expect(await asked(path, refusing)).toMatchObject({ failure: CANT_OPEN });
    expect(await asked(path, cancelled)).toEqual({ chose: null });
  }
});
