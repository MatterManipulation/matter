import { readdir } from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import { problemText } from "../sdk/errors.ts";
import { FileError, fileCause, missingFile, removeTree } from "../sdk/files.ts";
import { quarkDataDir } from "./home-path.ts";

// A quark's data folder, `<home>/quarks/<id>`, stays when the quark is removed
// unless the person deletes it with it. Whatever installs next under that ID
// uses it, and says so first, by the ID it is kept under.

/** Whether `quarkId`'s data folder holds anything. */
const holdsData = Effect.fn(function* (home: string, quarkId: string) {
  const entries = yield* Effect.tryPromise({
    try: () => readdir(quarkDataDir(home, quarkId)),
    catch: (cause) => new FileError({ cause }),
  }).pipe(
    Effect.catchIf(
      (failure) => missingFile(failure.cause),
      () => Effect.succeed<string[]>([]),
    ),
    Effect.catch(({ cause }) => Effect.die(cause)),
  );
  return entries.length > 0;
});

/** The data a removed quark left under `quarkId`, which an install of that ID
 * takes up; the caller knows no quark of that ID is installed. */
export const keptData = Effect.fn("keptData")(function* (home: string, quarkId: string) {
  return (yield* holdsData(home, quarkId)) ? { id: quarkId } : undefined;
});

class QuarkDataNotDeleted extends matterFailure<QuarkDataNotDeleted>()("QUARK_DATA_NOT_DELETED", {
  fields: { folder: Schema.String, reason: Schema.String },
  unsent: ["reason"],
  message: "The quark was removed, but its data couldn't be deleted.",
  guidance: "Ask your agent to delete the remaining data.",
  agentGuidance: ({ folder, reason }) =>
    `Delete ${folder} only as the person requested. Removal failed: ${reason}`,
}) {}

/** Deletes a quark's data folder, after its removal took effect and nothing
 * of it runs or writes any more. */
export const deleteData = (home: string, quarkId: string) => {
  const folder = quarkDataDir(home, quarkId);
  return removeTree(folder).pipe(
    Effect.mapError(
      (failure) => new QuarkDataNotDeleted({ folder, reason: problemText(fileCause(failure)) }),
    ),
  );
};
