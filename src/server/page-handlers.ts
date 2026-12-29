import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { framedPage } from "../contract/page-document.ts";
import { Connection, perConnection } from "../door/connection.ts";
import { type Answers, declared } from "../door/dispatch.ts";
import type { Permissions } from "../home/permissions.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { isCodedFailure } from "../sdk/coded-error.ts";
import { problemOf } from "../sdk/errors.ts";
import { decideAllowedAction } from "./allowed-actions.ts";
import { ConfirmationAnswers } from "./confirmation-answers.ts";
import { Confirmations } from "./confirmations.ts";
import { WebDesk } from "./desks.ts";
import { AppDocuments } from "./mcp-apps.ts";
import { Looks } from "./themes.ts";

/** What Matter's page shows of main's: the pages agents show, its web
 * pages' keys and placement, and the person's cards, which only it answers.
 * A page shown for a connection is served until it is dropped or that
 * connection ends, whose end the shell is told once. */
export const registerPageIpc = (
  answer: Answers<
    WebDesk | AppDocuments | Confirmations | ConfirmationAnswers | QuarkStates | Looks | Permissions
  >["answer"],
) =>
  Effect.gen(function* () {
    const desk = yield* WebDesk;
    /** Each connection that showed a page, by its ID, told gone as it ends. */
    const askers = yield* perConnection<string | undefined>(
      () => undefined,
      (connection) =>
        // A desk that is gone holds nothing of it.
        connection === undefined
          ? Effect.void
          : Effect.ignore(desk.gone({ kind: "connection", connection })),
    );
    answer("matter.web.shortcuts", (keys) => desk.takeShortcuts(keys));
    answer("matter.web.shown", (input) => desk.shown(input));
    answer("matter.web.take", (input) => desk.take(input));
    // In the type and corners the person chose, which only main knows of.
    answer("matter.pages.show", ({ html, theme }) =>
      Effect.gen(function* () {
        const { appearance } = yield* (yield* Looks).painted;
        const asker = (yield* Connection).id;
        const url = yield* desk.showPage({
          asker,
          html,
          theme,
          look: { font: appearance.font, shape: appearance.shape },
        });
        // After it is served: a connection that ended meanwhile is told gone at once.
        yield* askers.modify(() => [undefined, asker] as const);
        return url;
      }),
    );
    answer("matter.pages.drop", (url) => desk.dropPage(url));
    // On a paired device, which has no session of the pages' own: a document
    // beside the MCP Apps', for a sandboxed frame there.
    answer("matterAgent.apps.show", ({ html, theme, look }) =>
      AppDocuments.use((documents) => documents.add(undefined, framedPage(html, theme, look))).pipe(
        Effect.map((token) => ({ ok: true as const, value: token })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, problem: problemOf(error) })),
      ),
    );
    answer("matter.confirmations.snapshot", () =>
      Confirmations.use((confirmations) =>
        Effect.map(confirmations.snapshot, (requests) => [...requests]),
      ),
    );
    // The person's answer, from Matter's page alone: a card of a quark removed
    // meanwhile closes unanswered instead.
    answer("matter.confirmations.resolve", (resolution) =>
      declared(
        Effect.gen(function* () {
          const confirmations = yield* Confirmations;
          const owners = yield* Effect.context<QuarkStates | Permissions>();
          const installation = (yield* confirmations.snapshot).find(
            (request) => request.id === resolution.id,
          )?.requester.installation;
          const installed = yield* Ref.get((yield* QuarkStates).installed);
          if (installation && !installed.some((quark) => quark.installation === installation)) {
            yield* confirmations.closeInstallation(installation);
            return { ok: false };
          }
          // A refusal of the answer the person reads on the card, in its own words.
          return yield* ConfirmationAnswers.use((answers) =>
            answers.resolve(resolution, (identity, permission, allowed) =>
              decideAllowedAction(
                identity.installation,
                identity.revision,
                permission,
                allowed,
              ).pipe(Effect.provide(owners)),
            ),
          ).pipe(
            Effect.map((ok) => ({ ok })),
            Effect.catchIf(isCodedFailure, (failure) =>
              Effect.succeed({ ok: false, problem: problemOf(failure) }),
            ),
          );
        }),
      ),
    );
  });
