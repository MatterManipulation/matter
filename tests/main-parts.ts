import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type { DeskService } from "../src/contract/desk.ts";
import type { QuarkIdentity } from "../src/contract/quark-identity.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { QuarkLogs } from "../src/quark-host/quark-log.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { AttentionDesk } from "../src/server/attention.ts";

/** A quark installed under `identity`, titled `title`, as the host's state
 * holds it: all an owner that names quarks reads of one. */
export const installedQuark = (identity: QuarkIdentity, title: string) =>
  ({
    installation: identity.installation,
    revision: identity.revision,
    manifest: { id: identity.id, title },
  }) as unknown as InstalledQuark;

/** The quarks installed, which a test changes as it goes. */
export const quarkStates = (installed: readonly InstalledQuark[]) =>
  Effect.map(Ref.make(installed), (now) => ({
    installed: now,
    layer: Layer.succeed(QuarkStates, { installed: now } as unknown as QuarkStates["Service"]),
  }));

/** Each quark's own log, as lines `<quark> <level>: <message>`. */
export const quarkLogsInto = (lines: string[]) =>
  Layer.succeed(QuarkLogs, {
    write: (quarkId: string, level: string, message: string) =>
      Effect.sync(() => void lines.push(`${quarkId} ${level}: ${message}`)),
  } as unknown as QuarkLogs["Service"]);

/** The desk's attention, drawing nobody and posting nothing, but for what
 * `own` gives itself. */
export const quietAttention = (own: Partial<DeskService<"attention">> = {}) =>
  Layer.succeed(AttentionDesk, {
    badge: () => Effect.void,
    notify: () => Effect.void,
    close: () => Effect.void,
    attend: Effect.void,
    nudge: Effect.void,
    front: Effect.void,
    ...own,
  });
