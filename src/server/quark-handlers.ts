import * as Effect from "effect/Effect";
import type { Answers } from "../door/dispatch.ts";
import { Home } from "../home/home.ts";
import { deleteData } from "../home/quark-data.ts";
import { InstalledQuarks } from "../home/registry.ts";
import { Installer } from "../installer/installer.ts";
import { reasonFor } from "../installer/status.ts";
import { MATTER_REQUESTER } from "../sdk/confirmations.ts";
import type { QuarkReview, QuarkReviewResult } from "../sdk/desktop.ts";
import { failureAccount, problemOf } from "../sdk/errors.ts";
import { startQuarkAgain } from "./agent-quarks.ts";
import { ChooserDesk } from "./choosers.ts";
import { Confirmations } from "./confirmations.ts";
import { installQuestion } from "./install-questions.ts";
import type { rebuildPass } from "./installer-layers.ts";
import { QuarkChanges } from "./quark-changes.ts";
import type { QuarkSet } from "./quarks.ts";
import type { Rebuilds } from "./rebuilds.ts";

/** The least time between two checks for quark updates that Settings asks for. */
const SHOWN_CHECK_GAP_MS = 60_000;

/** The person reads a failure's plain line; Matter's log keeps all of it. */
const failed = (error: unknown) =>
  Effect.as(Effect.logError(`A quark change failed: ${failureAccount(error)}`), {
    ok: false as const,
    problem: problemOf(error),
  });

/** A review, or why it couldn't be prepared. */
const review = <E, R>(
  prepare: Effect.Effect<QuarkReview, E, R>,
): Effect.Effect<QuarkReviewResult, never, R> =>
  prepare.pipe(
    Effect.map((review): QuarkReviewResult => ({ ok: true, review })),
    Effect.catch(failed),
  );

/**
 * Settings → Quarks' native requests, answered only to Matter's own page in
 * the main frame (`answer`), so agents and quark backends have no route to
 * installing, accepting, updating or removing. The page names quarks and
 * reviews by ID, and main reads an update's Git source from the registry;
 * folders come from the native picker, so the renderer never supplies a source.
 */
export function registerQuarkIpc(
  answer: Answers<
    | QuarkChanges
    | QuarkSet
    | InstalledQuarks
    | Installer
    | Rebuilds
    | Confirmations
    | ChooserDesk
    | Home
    | Effect.Services<typeof rebuildPass>
  >["answer"],
) {
  const changes = <A, E, R>(use: (changes: QuarkChanges["Service"]) => Effect.Effect<A, E, R>) =>
    QuarkChanges.use(use);
  answer("matter.quarks.snapshot", () => changes((changes) => changes.read));
  // Asked each time Settings comes into view: a check that ended within the
  // minute has found what there is.
  answer("matter.quarks.refresh", () =>
    Effect.andThen(
      Installer.use((installer) => installer.checkFresh(SHOWN_CHECK_GAP_MS)),
      changes((changes) => changes.read),
    ),
  );
  answer("matter.quarks.cancelInstall", (id) => Installer.use((installer) => installer.cancel(id)));
  answer("matter.quarks.restart", () => changes((changes) => changes.restart));
  // Turning a quark on or off, and starting one again, name it by its ID
  // alone: each acts on whatever package of it is installed when it runs,
  // which is what the person asked of that quark (an update meanwhile is
  // still it), and neither reads a meaning a package defines, as an allowed
  // action does (`allowedActionRefusal` takes the row's revision). An
  // agent's switch is another matter: the person answers its card, so it
  // acts on the package the card showed (`agentQuarkSwitch`).
  answer("matter.quarks.startAgain", startQuarkAgain);
  // A folder whose quark takes up the data a removed one left says so first,
  // as a review does; a no installs nothing. What was read lives in this
  // request's scope until it installs or is refused.
  answer("matter.quarks.installFolder", () =>
    Effect.gen(function* () {
      // A chooser that can't open says so where the person asked for it.
      const chosen = yield* Effect.result(
        ChooserDesk.use((desk) => desk.folder({ title: "Install a quark", button: "Install" })),
      );
      if (chosen._tag === "Failure") return yield* failed(chosen.failure);
      const folder = chosen.success;
      if (!folder) return null;
      const prepared = yield* Effect.result(
        (yield* Installer).prepareFolder(folder, { by: "person" }),
      );
      if (prepared._tag === "Failure") return yield* failed(prepared.failure);
      const question = installQuestion(prepared.success);
      if (question) {
        // The person's own install: theirs to answer now.
        const outcome = yield* (yield* Confirmations).ask(question.input, MATTER_REQUESTER, {
          kind: "person",
        });
        if (outcome.decision !== "confirmed") return null;
      }
      // What was asked about is what installs.
      return yield* changes((changes) => changes.install(prepared.success.install));
    }).pipe(Effect.scoped),
  );
  answer("matter.quarks.setEnabled", (id, enabled) =>
    Effect.flatMap(InstalledQuarks, (installed) =>
      changes((changes) => changes.change(installed.setEnabled(id, enabled))),
    ),
  );
  answer("matter.quarks.prepareUpdate", (id) =>
    Effect.flatMap(Installer, (installer) => review(installer.prepareUpdate(id))),
  );
  answer("matter.quarks.accept", (id) =>
    Effect.flatMap(Installer, (installer) =>
      changes((changes) => changes.install(installer.accept(id))),
    ),
  );
  // Answers as they start; each failure is its quark's, on the card under
  // Matter's mark, and logged as a change's is.
  answer("matter.quarks.acceptUpdates", (ids) =>
    Effect.gen(function* () {
      const installer = yield* Installer;
      const quarkChanges = yield* QuarkChanges;
      const installs = yield* Effect.result(installer.acceptUpdates(ids));
      if (installs._tag === "Failure") return yield* failed(installs.failure);
      for (const install of installs.success) yield* quarkChanges.beside(install);
      return { ok: true as const, quarks: yield* quarkChanges.read };
    }),
  );
  // A restart in the same press waits for every install. The installs
  // themselves run in the installer's scope even if the caller goes away.
  answer("matter.quarks.applyUpdates", (ids) =>
    Effect.gen(function* () {
      const quarkChanges = yield* QuarkChanges;
      const installs = yield* (yield* Installer).acceptUpdates(ids);
      return yield* Effect.forEach(installs, (install) =>
        Effect.map(quarkChanges.install(install), (result) =>
          result.ok ? null : reasonFor("update", result.problem),
        ),
      );
    }),
  );
  answer("matter.quarks.discard", (id) => Installer.use((installer) => installer.close(id)));
  // Its data goes, when asked, once nothing of the quark runs or writes.
  answer("matter.quarks.remove", (target, { data }) =>
    Effect.gen(function* () {
      const installed = yield* InstalledQuarks;
      const { path: home } = yield* Home;
      return yield* changes((changes) =>
        changes.change(
          installed.remove(target),
          data === "delete" ? deleteData(home, target.id) : undefined,
        ),
      );
    }),
  );
}
