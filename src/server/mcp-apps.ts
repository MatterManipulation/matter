import { randomBytes } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type { AppResource } from "../agent/drivers/engine.ts";
import type { AppBinding } from "../agent/protocol.ts";
import { tokenAt } from "../contract/app-frames.ts";
import { Connection } from "../door/connection.ts";
import type { DeskGone } from "../door/desk.ts";
import { type Listeners, listeners } from "../listeners.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { ConversationAddress } from "../sdk/conversations.ts";
import { APP_DOCUMENT_BYTES, AppDocumentOverLimit, MCP_APPS } from "../sdk/mcp-apps.ts";
import { WindowDesk } from "./desks.ts";

class AppNotHtml extends matterFailure<AppNotHtml>()("APP_NOT_HTML", {
  fields: { mimeType: Schema.String },
  message: "The app didn't send a web page.",
  agentGuidance: ({ mimeType }) => `The app's document is ${mimeType}.`,
}) {}
class AppPolicyInvalid extends matterFailure<AppPolicyInvalid>()("APP_POLICY_INVALID", {
  message: "This app's access settings couldn't be read.",
  guidance: "Ask the app's author to change it.",
  agentGuidance: "The app's access metadata is invalid. Its server's author can fix it.",
}) {}

/** The most bytes of documents main keeps: past it, the oldest pages their
 * frames have loaded go, and a page none has loaded yet always stays. */
const DOCUMENTS_BYTES = 32 * 1024 * 1024;

/** An origin a resource may name for its app to reach: a scheme, a host,
 * optionally a subdomain wildcard and a port, and nothing more, so no source
 * keyword or path slips into the policy. */
const origin = Schema.String.check(
  Schema.isPattern(/^(https?|wss?):\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/),
);
const declared = Schema.Struct({
  ui: Schema.optional(
    Schema.Struct({
      csp: Schema.optional(
        Schema.Struct({
          connectDomains: Schema.optional(Schema.Array(origin).check(Schema.isMaxLength(64))),
          resourceDomains: Schema.optional(Schema.Array(origin).check(Schema.isMaxLength(64))),
          frameDomains: Schema.optional(Schema.Array(origin).check(Schema.isMaxLength(64))),
          baseUriDomains: Schema.optional(Schema.Array(origin).check(Schema.isMaxLength(64))),
        }),
      ),
      prefersBorder: Schema.optional(Schema.Boolean),
    }),
  ),
});

/** An app's document as main serves it: its content policy, built from the
 * domains its resource declares and nothing else, the origins its frames may
 * load, and whether it asks for a border. A declaration that isn't one of
 * origins refuses the document. */
export function appPage(resource: AppResource): Page & { prefersBorder: boolean } {
  if (resource.mimeType !== undefined && resource.mimeType !== MCP_APPS.mimeType)
    throw new AppNotHtml({ mimeType: String(resource.mimeType) });
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(declared)(resource.meta ?? {}));
  if (parsed === undefined) throw new AppPolicyInvalid();
  const csp = parsed.ui?.csp ?? {};
  const list = (domains: readonly string[] | undefined, none = "'none'") =>
    domains?.length ? domains.join(" ") : none;
  const resources = list(csp.resourceDomains, "");
  const policy = [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${resources}`,
    `style-src 'unsafe-inline' ${resources}`,
    `img-src data: blob: ${resources}`,
    `font-src data: ${resources}`,
    `media-src data: blob: ${resources}`,
    `connect-src ${list(csp.connectDomains)}`,
    `frame-src ${list(csp.frameDomains)}`,
    `base-uri ${list(csp.baseUriDomains)}`,
    "form-action 'none'",
    "object-src 'none'",
    // Its own origin wherever it is opened, a tab of its own included: it
    // runs nothing as Matter's.
    "sandbox allow-scripts",
  ]
    .map((directive) => directive.trim())
    .join("; ");
  return {
    html: resource.text,
    policy,
    frames: csp.frameDomains ?? [],
    prefersBorder: parsed.ui?.prefersBorder ?? false,
  };
}

/** What main serves of an app's document, and the origins frames under it may load. */
interface Page {
  html: string;
  policy: string;
  frames: readonly string[];
}

/** An open app document: what its calls are bound to, the origins frames
 * under it may load, its page until its frame no longer needs it, and the
 * scope it is open for, inside the connection that opened it. */
interface Open {
  readonly bound: Bound;
  readonly frames: readonly string[];
  /** Its page, until its frame loaded it and later documents needed the room. */
  readonly page?: {
    readonly html: string;
    readonly policy: string;
    readonly bytes: number;
    readonly loaded: boolean;
  };
  readonly scope: Scope.Closeable;
}

/** What an app document's calls are bound to: whose conversation it is in, and which app. */
interface Bound {
  readonly owner: ConversationAddress;
  readonly app: AppBinding;
}

const TOO_LARGE = new AppDocumentOverLimit();
class AppDocumentTooLarge extends matterFailure<AppDocumentTooLarge>()("APP_DOCUMENT_TOO_LARGE", {
  message: TOO_LARGE.message,
  ...(TOO_LARGE.guidance ? { guidance: TOO_LARGE.guidance } : {}),
}) {}
class AppDocumentsBusy extends matterFailure<AppDocumentsBusy>()("APP_DOCUMENTS_BUSY", {
  message: "Too many apps are opening at once.",
  guidance: "Try again once the others have opened.",
}) {}
class AppDocumentClosed extends matterFailure<AppDocumentClosed>()("APP_DOCUMENT_CLOSED", {
  message: "The app's document is closed.",
  guidance: "Open the app again.",
}) {}

const pageBytes = (open: ReadonlyMap<string, Open>) =>
  [...open.values()].reduce((sum, { page }) => sum + (page?.bytes ?? 0), 0);

/**
 * The app documents open in Matter's page, each under a token of its own: its
 * page, served under `/mcp-apps/<token>` (`listenedRoutes`), and what
 * its calls are bound to. A document stays open until its frame closes it,
 * or the connection that opened it ends; either way the
 * conversation it is in hears so (`closed`), to refuse its call still
 * waiting on a card.
 */
export class AppDocuments extends Context.Service<
  AppDocuments,
  {
    /** Opens a document for the asking connection, until it ends; refused,
     * coded, past the size cap, and while the pages still to load leave it no
     * room. For the window's, its frames are allowed on the desk before its
     * token is given, and forgotten as it closes. */
    readonly add: (
      bound: Bound,
      page: Page,
    ) => Effect.Effect<string, AppDocumentTooLarge | AppDocumentsBusy | DeskGone, Connection>;
    /** What document `token` is bound to, for a call of its app. */
    readonly get: (token: string) => Effect.Effect<Bound, AppDocumentClosed>;
    /** Its frame closed it. */
    readonly close: (token: string) => Effect.Effect<void>;
    /** Hears each document that closed, and whose conversation it was in. */
    readonly closed: Listeners<{
      readonly token: string;
      readonly owner: ConversationAddress;
    }>["heard"];
    /** The document a frame's address names, under its policy, at whatever
     * origin the documents are served: who may load it was asked before. */
    readonly serve: (url: URL) => Effect.Effect<Response>;
  }
>()("@matter/AppDocuments") {
  static readonly layer: Layer.Layer<AppDocuments, never, WindowDesk> = Layer.effect(
    AppDocuments,
    Effect.gen(function* () {
      const open: Documents = yield* Ref.make<ReadonlyMap<string, Open>>(new Map());
      const told = listeners<Closed>();
      return AppDocuments.of({
        add: adding(open, told, yield* WindowDesk),
        get: Effect.fn("AppDocuments.get")(function* (token: string) {
          const found = (yield* Ref.get(open)).get(token);
          if (!found) return yield* new AppDocumentClosed();
          return found.bound;
        }),
        close: Effect.fn("AppDocuments.close")(function* (token: string) {
          const found = (yield* Ref.get(open)).get(token);
          if (found) yield* Scope.close(found.scope, Exit.void);
        }),
        closed: told.heard,
        serve: (url) => Ref.modify(open, (all) => served(all, url)),
      });
    }),
  );
}

type Documents = Ref.Ref<ReadonlyMap<string, Open>>;
type Closed = { readonly token: string; readonly owner: ConversationAddress };

const without = (token: string) => (all: ReadonlyMap<string, Open>) => {
  const rest = new Map(all);
  rest.delete(token);
  return rest;
};

/** Opens a document for the asking connection, in a scope of its own that
 * tells its conversation as it closes. The oldest pages their frames have
 * loaded make room; one none has loaded yet always stays. What its frames may
 * load in Matter's window is the desk's to hold: allowed before the token is
 * given, forgotten as it closes, quietly when the desk is gone. A browser's
 * page has no desk guarding its frames: the document's own policy is its
 * bound, so the desk is asked only for the window's. */
const adding = (open: Documents, told: Listeners<Closed>, desk: WindowDesk["Service"]) =>
  Effect.fn("AppDocuments.add")(function* (bound: Bound, { html, policy, frames }: Page) {
    const bytes = Buffer.byteLength(html);
    if (bytes > APP_DOCUMENT_BYTES) return yield* new AppDocumentTooLarge();
    const roomy = yield* Ref.modify(open, (all) => {
      const kept = new Map(all);
      for (const [token, oldest] of kept) {
        if (pageBytes(kept) + bytes <= DOCUMENTS_BYTES) break;
        if (oldest.page?.loaded) kept.set(token, { ...oldest, page: undefined });
      }
      return [pageBytes(kept) + bytes <= DOCUMENTS_BYTES, kept];
    });
    if (!roomy) return yield* new AppDocumentsBusy();
    const token = randomBytes(16).toString("hex");
    const connection = yield* Connection;
    const guarded = connection.kind === "window";
    const scope = yield* Scope.fork(connection.scope);
    yield* Scope.addFinalizer(
      scope,
      Ref.update(open, without(token)).pipe(
        Effect.andThen(told.tell({ token, owner: bound.owner })),
        Effect.andThen(guarded ? Effect.ignore(desk.forgetFrames(token)) : Effect.void),
      ),
    );
    yield* Ref.update(open, (all) =>
      new Map(all).set(token, {
        bound,
        frames,
        page: { html, policy, bytes, loaded: false },
        scope,
      }),
    );
    if (guarded)
      yield* desk
        .allowFrames(token, frames)
        .pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
    return token;
  });

/** The document a frame's address names, under its policy, and the documents
 * with it marked loaded. */
function served(all: ReadonlyMap<string, Open>, url: URL): [Response, ReadonlyMap<string, Open>] {
  const token = tokenAt(url);
  const found = token === undefined ? undefined : all.get(token);
  if (!token || !found?.page) return [new Response(null, { status: 404 }), all];
  const { page } = found;
  return [
    new Response(page.html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": page.policy,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
    }),
    new Map(all).set(token, { ...found, page: { ...page, loaded: true } }),
  ];
}
