import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Connector, ConnectorAction, ConnectorList } from "../../contract/integrations.ts";
import { FOLLOW_BACKOFF } from "../follow-pace.ts";
import * as codex from "./codex-schemas.ts";
import { type CallFailure, EngineRefused, EngineUnreadable } from "./engine.ts";
import type { JsonRpcPeer } from "./json-rpc.ts";

/** Only Codex's ChatGPT setup route for this exact app, with no tracking
 * or credentials. A missing link leaves the directory itself available. */
const setup = /^https:\/\/chatgpt\.com\/apps\/[\w-]+\/([\w-]+)$/;

/** The app server supplies either a built-in ChatGPT image or a signed
 * directory asset. Leave other origins and arbitrary paths alone. */
export function appIcon(assets: unknown, logo: unknown) {
  const icons = Option.getOrUndefined(codex.readAppIcons(assets));
  for (const value of [icons?.["256_square"], icons?.["256_circle"], icons?.original, logo]) {
    if (typeof value !== "string" || value.length > 2048) continue;
    if (/^(?:https:\/\/chatgpt\.com)?\/images\/ecosystem\/apps\/[\w-]+\/icon\.png$/.test(value))
      return new URL(value, "https://chatgpt.com").href;
    const url = URL.parse(value);
    if (!url || url.username || url.password || url.hash) continue;
    if (
      (url.origin === "https://files.openai.com" && url.pathname === "/content") ||
      (url.origin === "https://chatgpt.com" && url.pathname === "/backend-api/estuary/content")
    )
      return url.href;
  }
}

/** Who a list is for. One email can hold a personal account and a workspace,
 * whose directories differ. */
const accountOf = Effect.fn("Codex.accountOf")(function* (peer: JsonRpcPeer) {
  const { account } = yield* peer.request("account/read", {}, codex.accountRead);
  if (account?.type !== "chatgpt") return undefined;
  const { email, planType, workspaceName } = account;
  if (!email) return {};
  return {
    accountEmail: email,
    account: createHash("sha256")
      .update([email, planType, workspaceName].map((part) => part ?? "").join("\0"))
      .digest("base64url"),
  };
});

/** The names, descriptions and logos of exactly `ids`. */
const detailsOf = (peer: JsonRpcPeer, ids: readonly string[]) =>
  peer.request("app/read", { appIds: ids, includeTools: false }, codex.appDetails).pipe(
    Effect.map(({ apps }) =>
      apps.map(({ iconUrl, iconUrlDark, ...app }) => ({
        ...app,
        icon: appIcon(undefined, iconUrl) ?? appIcon(undefined, iconUrlDark),
      })),
    ),
  );

/** Fresh logo links by app: the directory's are signed and expire. */
export const codexLogos = (peer: JsonRpcPeer, ids: readonly string[]) =>
  detailsOf(peer, ids).pipe(
    Effect.map((apps) =>
      Object.fromEntries(apps.flatMap(({ id, icon }) => (icon ? [[id, icon]] : []))),
    ),
  );

export const codexIntegrations = Effect.fn("Codex.integrations")(function* (
  peer: JsonRpcPeer,
): Effect.fn.Return<ConnectorList, CallFailure> {
  const account = yield* accountOf(peer);
  if (!account) return { signedOut: true, items: [] };
  const { apps } = yield* peer.request(
    "app/installed",
    { forceRefresh: true },
    codex.installedApps,
  );
  // Only this says what is connected. Some private apps appear nowhere else.
  const items = new Map<string, Connector>();
  for (const { id, runtimeName, enabled, callable } of apps) {
    items.set(id, {
      id,
      name: runtimeName || id,
      ...(account.accountEmail ? { switchable: true } : {}),
      state: !enabled ? "disabled" : callable ? "ready" : "enabled",
    });
  }
  // The full catalogue can take minutes. Read names and icons for installed
  // IDs only. Keep the runtime snapshot even if this optional call stalls.
  yield* Effect.gen(function* () {
    const ids = [...items.keys()];
    for (let i = 0; i < ids.length; i += 100) {
      for (const app of yield* detailsOf(peer, ids.slice(i, i + 100))) {
        const { id, name, description, icon, pluginDisplayNames: plugins } = app;
        const item = items.get(id);
        if (!item) continue;
        items.set(id, {
          ...item,
          name: name.trim() || item.name,
          ...(description?.trim() ? { description: description.trim() } : {}),
          ...(icon ? { icon } : {}),
          ...(plugins?.length ? { plugins } : {}),
        });
      }
    }
  }).pipe(
    Effect.timeout("3 seconds"),
    Effect.orElseSucceed(() => undefined),
  );
  return { ...account, items: [...items.values()] };
});

/** Every app the account could add. It says nothing about which are connected:
 * `codexIntegrations` reads that, and it decides. */
export const codexDirectory = Effect.fn("Codex.directory")(function* (
  peer: JsonRpcPeer,
): Effect.fn.Return<ConnectorList, CallFailure> {
  const account = yield* accountOf(peer);
  if (!account) return { signedOut: true, items: [] };
  const items = new Map<string, Connector>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    // Codex sometimes answers this slow read with an internal error, and the
    // same read then works. Ask once more before saying it failed.
    const page: typeof codex.appPage.Type = yield* peer
      .request("app/list", { cursor, limit: 6000, forceRefetch: false }, codex.appPage)
      .pipe(
        Effect.retry({
          times: 1,
          while: (error) => error instanceof EngineRefused,
          schedule: FOLLOW_BACKOFF,
        }),
      );
    for (const app of page.data) {
      const { id, name, description, installUrl } = app;
      const icon = appIcon(app.iconAssets, app.logoUrl);
      items.set(id, {
        id,
        name,
        state: "available",
        ...(icon ? { icon } : {}),
        ...(description ? { description } : {}),
        ...(installUrl && setup.exec(installUrl)?.[1] === id ? { url: installUrl } : {}),
      });
    }
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor))
      return yield* Effect.fail(
        new EngineUnreadable({ message: "Codex repeated a connector page" }),
      );
    if (cursor) seen.add(cursor);
  } while (cursor);
  return { ...account, items: [...items.values()] };
});

/** Codex owns this setting across chats. Check the account and installed ID
 * again before writing. A directory entry alone never authorizes a change. */
export const setCodexIntegration = Effect.fn("Codex.setIntegration")(function* (
  peer: JsonRpcPeer,
  action: Exclude<ConnectorAction, { marketplace: string }>,
) {
  if (!("accountEmail" in action))
    return yield* new EngineRefused({ message: "Missing Codex account." });
  const { account } = yield* peer.request("account/read", {}, codex.accountRead);
  if (account?.type !== "chatgpt" || account.email !== action.accountEmail)
    return yield* new EngineRefused({ message: "The Codex account changed." });
  const { apps } = yield* peer.request(
    "app/installed",
    { forceRefresh: true },
    codex.installedApps,
  );
  if (
    !apps.some((app) => app.id === action.name && app.enabled === (action.kind === "disable-app"))
  )
    return yield* new EngineRefused({ message: "The connector list changed." });
  yield* peer.request(
    "config/value/write",
    {
      keyPath: `apps."${action.name}".enabled`,
      value: action.kind === "enable-app",
      mergeStrategy: "upsert",
    },
    Schema.Struct({ status: Schema.Literal("ok") }),
  );
});
