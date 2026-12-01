import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { type Listeners, listeners } from "../listeners.ts";
import { AgentEngine } from "../sdk/agents.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { serverIdentitySchema } from "../sdk/mcp-apps-schema.ts";
import { text, type Unsaved } from "./file.ts";
import { type HomeFiles, held, opened } from "./home-files.ts";

const FILE = "app-servers.json";
/** An MCP server, as an engine knows it among the person's servers: its name
 * and its identity. The same name on another engine, declared elsewhere, or
 * reached another way, is another server, which the person is asked about anew. */
const serverFields = {
  engine: AgentEngine,
  server: text(256),
  identity: serverIdentitySchema,
};
export const appServerSchema = Schema.Struct(serverFields);
export type AppServer = typeof appServerSchema.Type;
const recordSchema = Schema.Struct({
  ...serverFields,
  unasked: Schema.Literal(true),
});
const formatSchema = Schema.Struct({
  allowed: Schema.Array(recordSchema).check(Schema.isMaxLength(1_000)),
});

/** Whether two are one server: its name on one engine, and what declares and reaches it. */
const same = (a: AppServer, b: AppServer) =>
  a.engine === b.engine && a.server === b.server && a.identity.digest === b.identity.digest;
const copy = ({ engine, server, identity }: AppServer): AppServer => ({
  engine,
  server,
  identity: { digest: identity.digest, declared: identity.declared, reached: identity.reached },
});

/** `app-servers.json` couldn't be read as Matter started: no server's app
 * runs a changing tool without asking, and none is saved over it. */
export class AppServersUnreadable extends matterFailure<AppServersUnreadable>()(
  "APP_SERVERS_UNREADABLE",
  {
    message:
      "Matter can't read which apps you let act without asking, so each asks again and it won't save over them.",
    agentGuidance:
      "app-servers.json can only be edited or restored with Matter stopped: tell the person.",
  },
) {}

/**
 * The MCP servers whose apps may run their server's tools that change things
 * without asking each time, as the person chose on one's approval card, which
 * main alone keeps and changes, and the person takes back in Settings. A
 * missing file means none. A change holds once it is written.
 */
export class AppServers extends Context.Service<
  AppServers,
  {
    /** Whether `server`'s apps change things without asking. */
    readonly allows: (server: AppServer) => Effect.Effect<boolean>;
    /** Counts the person's Removes: a call captures it as it starts, so an
     * Always allow chosen during it is kept only if no Remove came since. */
    readonly revision: Effect.Effect<number>;
    /** Every such server, in the order the person allowed them. */
    readonly current: Effect.Effect<readonly AppServer[]>;
    /** Hears each change, once it is written. */
    readonly heard: Listeners<readonly AppServer[]>["heard"];
    /** The person lets `server`'s apps change things without asking, chosen
     * during a call that started at the revision `since`: written before it
     * holds, and dropped when a Remove came since, which the call's choice
     * never undoes. */
    readonly allow: (
      server: AppServer,
      since: number,
    ) => Effect.Effect<void, Unsaved | AppServersUnreadable>;
    /** The person takes back `server`'s allow: written before its apps' next
     * calls, which ask again. A call already on its way goes as it was sent. */
    readonly revoke: (server: AppServer) => Effect.Effect<void, Unsaved | AppServersUnreadable>;
  }
>()("@matter/AppServers") {
  static readonly layer: Layer.Layer<AppServers, never, HomeFiles> = Layer.effect(
    AppServers,
    Effect.gen(function* () {
      const read = yield* opened(
        FILE,
        formatSchema,
        { allowed: [] },
        () => new AppServersUnreadable(),
      );
      const allowed = yield* held<
        readonly AppServer[],
        typeof formatSchema.Type,
        AppServersUnreadable
      >(
        FILE,
        formatSchema,
        read.value.allowed.map(copy),
        (servers) => ({
          allowed: servers.map((server) => ({ ...copy(server), unasked: true as const })),
        }),
        read.refused,
      );
      const removals = yield* Ref.make(0);
      const told = listeners<readonly AppServer[]>();
      const change = (
        next: (now: readonly AppServer[], removals: number) => Option.Option<readonly AppServer[]>,
      ) =>
        allowed
          .change((now) => Effect.map(Ref.get(removals), (count) => next(now, count)))
          .pipe(Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: told.tell })));
      return {
        allows: (server) =>
          Effect.map(allowed.current, (now) => now.some((each) => same(each, server))),
        revision: Ref.get(removals),
        current: allowed.current,
        heard: told.heard,
        allow: Effect.fn("AppServers.allow")((server, since) =>
          change((allowed, removals) =>
            since !== removals || allowed.some((each) => same(each, server))
              ? Option.none()
              : Option.some([...allowed, copy(server)]),
          ),
        ),
        revoke: Effect.fn("AppServers.revoke")(function* (server) {
          yield* Ref.update(removals, (count) => count + 1);
          yield* change((allowed) => {
            const kept = allowed.filter((each) => !same(each, server));
            return kept.length === allowed.length ? Option.none() : Option.some(kept);
          });
        }),
      };
    }),
  );
}
