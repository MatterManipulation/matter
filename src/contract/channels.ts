import * as Schema from "effect/Schema";
import type { AgentBridge } from "../agent/bridge.ts";
import {
  agentRequestSchema,
  forkRequestSchema,
  personActSchema,
  windowAgentRequestSchema,
} from "../agent/protocol.ts";
import { appServerSchema } from "../home/app-servers.ts";
import { STRICT } from "../home/file.ts";
import { identitySchema } from "../quark-host/identity.ts";
import { AgentEngine } from "../sdk/agents.ts";
import type { Appearance } from "../sdk/appearance.ts";
import { appearanceSchema } from "../sdk/appearance-schema.ts";
import { ATTACHMENT_MAX_BYTES } from "../sdk/attachments.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { ComputerIconSchema } from "../sdk/computer-icons.ts";
import { confirmationResolutionSchema } from "../sdk/confirmations-schema.ts";
import {
  conversationAddressSchema,
  conversationTargetSchema,
  quarkConversationSchema,
  sideAddressSchema,
  sideFromSchema,
} from "../sdk/conversations-schema.ts";
import { DATE_VERSION } from "../sdk/date-version.ts";
import type { DesktopBridge, QuarksSnapshot } from "../sdk/desktop.ts";
import {
  DICTATION_MAX_SECONDS,
  DICTATION_PREVIEW_SECONDS,
  DICTATION_SAMPLE_RATE,
} from "../sdk/dictation.ts";
import { dictationKeySchema, recordingFailureSchema } from "../sdk/dictation-schema.ts";
import { isDiskPath } from "../sdk/disk.ts";
import { WIRE_TEXT_MAX } from "../sdk/errors.ts";
import { GLUON_LIMITS } from "../sdk/gluons.ts";
import { gluonAddressSchema, gluonSearchSchema } from "../sdk/gluons-schema.ts";
import { toolImageSchema } from "../sdk/images-schema.ts";
import { isJsonValue } from "../sdk/json.ts";
import { agentAddressSchema } from "../sdk/notifications-schema.ts";
import { onboardingSchema } from "../sdk/onboarding-schema.ts";
import { pageInputSchema, pageThemeSchema } from "../sdk/pages-schema.ts";
import { PALETTE_LIMITS } from "../sdk/palette.ts";
import { personSchema } from "../sdk/person-schema.ts";
import {
  agentPreferencesSchema,
  shortcutKeysSchema,
  viewPreferencesSchema,
} from "../sdk/preferences-schema.ts";
import { installationSchema } from "../sdk/quark-id.ts";
import { scheduleDraftSchema } from "../sdk/schedules-schema.ts";
import { SHELL_CODE_MAX } from "../sdk/shell-hook.ts";
import { PAGE_SHORTCUTS_LIMIT } from "../sdk/shortcuts.ts";
import { type UpdatesView, updateReadySchema } from "../sdk/updates.ts";
import { webHandleSchema } from "../sdk/web-schema.ts";
import type { AboutCommands, AboutLicences } from "./about.ts";
// Adds Matter's own members to `window.matter`'s type, outside the kit.
import type {} from "./computers.ts";
import type { Shape } from "./frames.ts";
import { connectorAction, type IntegrationsBridge, integrationList } from "./integrations.ts";
import {
  givenSkillsSchema,
  personalSkillSchema,
  type SkillsBridge,
  shownSkillSchema,
  skillChangeSchema,
  skillDescriptionSchema,
  skillPathSchema,
  skillRevisionSchema,
  skillSourceSchema,
  skillTextSchema,
} from "./skills.ts";

/** What the page asks to keep, parsed where it arrives: a file's bytes. */
const attachSourceSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMaxCodePoints(1024)),
  bytes: Schema.declare((value): value is Uint8Array => value instanceof Uint8Array),
});

/** A file dropped or pasted on a quark's window elsewhere, sent to its
 * computer: within an attachment's bound, refused here past it, before any
 * handler holds it. The kit refuses it first, in words (`placeFile`). */
const receivedSchema = Schema.Struct({
  name: attachSourceSchema.fields.name,
  bytes: Schema.declare(
    (value): value is Uint8Array =>
      value instanceof Uint8Array && value.byteLength <= ATTACHMENT_MAX_BYTES,
  ),
});

/** A request whose arguments don't fit the table's schema: the client's bug. */
export class RequestUnreadable extends matterFailure<RequestUnreadable>()("INVALID_INPUT", {
  message: "Matter couldn't read that request",
}) {}

/** Matter's window's bridge as the wire carries it: the kit's
 * `DesktopBridge`, and what only Matter's own page asks, which no quark
 * reads: Check for updates, which settles once the check has ended, a
 * restart asked from a page that isn't that computer's window, and
 * Settings → Providers's lists and About's reads (commands on PATH, shipped
 * open-source licences).
 * The kit is stamped, so its declarations stay as they are. */
export type PageBridge = DesktopBridge & {
  integrations: IntegrationsBridge;
  quarks: DesktopBridge["quarks"] & {
    /** One answer per review, in the order sent, once every build has ended.
     * Each is null for success or the same failure line as the install card. */
    applyUpdates(reviews: string[]): Promise<(string | null)[]>;
  };
  updates: DesktopBridge["updates"] & {
    check(): Promise<{
      matter: UpdatesView;
      quarks: QuarksSnapshot;
      agent: Awaited<ReturnType<AgentBridge["view"]>>;
      problem?: string;
    }>;
    applyReviewed(shown: typeof updateReadySchema.Type): Promise<boolean>;
    /** False, and nothing restarts, while an agent program or a quark installs there. */
    restart(version: string): Promise<boolean>;
  };
  appearance: DesktopBridge["appearance"] & {
    /** The look from before each change an agent made, after the change is told. */
    onAgentChange(listener: (before: Appearance) => void): () => void;
    /** Turns "Change Matter's look" on or off. */
    setChangeLook(allowed: boolean): Promise<void>;
  };
  about: {
    commands(): Promise<AboutCommands>;
    licences(): Promise<AboutLicences>;
    licenceText(id: string): Promise<string>;
  };
  skills: SkillsBridge;
};

/** The bridges Matter's window gets, each under its global's name. */
export interface Bridges {
  matter: PageBridge;
  matterAgent: AgentBridge;
}
/** Bridge members the page gives itself, none a table entry: what its start
 * gives it (`Start`, `start.ts`), from its preload in the app or on its own in
 * a browser, and how it answers what the server asks it (`answerWindows`). */
type Own = {
  matter: "platform" | "pathOf" | "windowState" | "served" | "inApp" | "answerWindows";
  matterAgent: never;
};

/** Where an entry's act happens: on the server, whichever device asked; on
 * the device that asked (its browser, its window, its microphone); or on a
 * desktop on the server's machine, whose pickers name its paths and which
 * opens its files and draws its web surfaces, and whose window alone holds
 * the sessions this computer keeps on others. In this release every
 * connection is the owner's, so this is the one mark an entry carries, and
 * only Matter's window, on that desktop, is let in to what acts there
 * (`refusal`, `door/dispatch.ts`). */
export type Where = "server" | "device" | "desktop";

/** A request a client makes of the server, answered once: where it acts, and
 * its arguments' schema, which the door parses before any handler runs; the
 * handler gets `Out`. */
interface Request<
  Out extends readonly unknown[] = readonly unknown[],
  In extends readonly unknown[] = Out,
> {
  readonly kind: "request";
  readonly where: Where;
  readonly decode: (args: unknown) => Out;
  /** Never set: what the bridge sends must fit the schema's input, `In`. */
  readonly accepts?: (args: In) => void;
}
/** What a client takes once, from the snapshot that opens its connection:
 * only what its first paint needs. */
interface Read {
  readonly kind: "read";
  readonly where: Where;
  /** The push beside it that carries its whole value whenever it changes:
   * a client keeps the read current with it from its first frame on, whether
   * or not anything listens, so a read made late is never older than what
   * that connection heard. */
  readonly heard?: string;
}
/** Whom a push goes to: every connection, as everyone's state does (quarks,
 * cards, schedules, updates, notices, the palette, logs, apps allowed), or one, as its own answers do (a service's frames, its gluons'
 * changes, what only Matter's window hears). A connection's `push` takes
 * only a push to `one`, and `Connections.everyone` only one to `everyone`. */
type To = "everyone" | "one";
/** What the server sends a client, as the bridge's listener hears it. */
interface Push<T extends To = To> {
  readonly kind: "push";
  readonly to: T;
}
export type Leaf = Request | Read | Push;

const request = <const Schemas extends readonly Schema.Codec<unknown, unknown>[]>(
  where: Where,
  ...schemas: Schemas
): Request<Schema.Tuple<Schemas>["Type"], Schema.Tuple<Schemas>["Encoded"]> => {
  const tuple = Schema.Tuple(schemas);
  const decode = Schema.decodeUnknownSync(tuple, STRICT);
  return {
    kind: "request",
    where,
    decode: (args) => {
      try {
        return decode(args);
      } catch (error) {
        if (!Schema.isSchemaError(error)) throw error;
        throw new RequestUnreadable();
      }
    },
  };
};
const read = (where: Where, heard?: string): Read => ({
  kind: "read",
  where,
  ...(heard ? { heard } : {}),
});
const push = <const T extends To>(to: T): Push<T> => ({ kind: "push", to });

type Fn = (...args: never[]) => unknown;
/** A request's arguments as they cross: a last `AbortSignal` is the
 * caller's, which cancels the call (`bridge.ts`), and never crosses. */
type Sent<Args extends readonly unknown[]> = Args extends readonly [...infer Head, AbortSignal]
  ? Head
  : Args;
/** A bridge namespace holds methods; a read is plain data. */
// Every key counted as present, so data whose fields are all optional (Person)
// still reads as data rather than as a namespace of nothing.
type Namespace<T> = { [K in keyof T]-?: T[K] extends Fn ? true : never }[keyof T] extends never
  ? false
  : true;
/** What the table holds for a bridge member: a push for a subscription (a
 * listener in, an unsubscribe out), a request for a method answering a
 * promise, a read for data, a plain value's too, and a table for a namespace. */
type EntryFor<M> = M extends (listener: (...heard: infer _Heard) => void) => () => void
  ? Push
  : M extends (...args: infer Args) => Promise<unknown>
    ? Request<readonly unknown[], Sent<Args>>
    : M extends Fn
      ? never
      : M extends string | number | boolean
        ? Read
        : Namespace<M> extends true
          ? TableFor<M, never>
          : Read;
type TableFor<B, Skip extends PropertyKey> = { [K in Exclude<keyof B, Skip>]-?: EntryFor<B[K]> };

// The table checks what the bridge's types promise; a limit a person or a
// quark can reach (a URL typed in, a call's size) is its owner's, which
// answers it as that request's own failure.
const text = Schema.String.check(Schema.isBetweenCodePoints(1, 2048));
/** An identifier Matter gave the window: a quark's, a review's, a notification's. */
const id = Schema.String.check(Schema.isBetweenCodePoints(1, 256));
const reviewIds = Schema.mutable(Schema.Array(id)).check(Schema.isBetweenLength(1, 1_000));
const computerId = Schema.String.check(Schema.isUUID());
/** An MCP server as its engine names it, and an app's `ui://` resource. */
/** An app document main opened, by the token it gave it. */
const appDocument = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));
/** A dictation take, by the ID main gave it. */
// Keep the wire's UUID spelling rules, including the lowercase maximum UUID.
const take = Schema.String.check(
  Schema.isPattern(
    /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/,
  ),
);
/** One call of a quark's method (`MethodCall`). */
const methodCall = {
  service: id,
  member: id,
  input: Schema.optional(Schema.Unknown.check(Schema.makeFilter(isJsonValue))),
};
/** What an app passes one of its server's tools: JSON, as MCP sends it. */
// Validate before Record copies fields: a Date would otherwise become an empty record.
const appArguments = Schema.Unknown.check(Schema.makeFilter(isJsonValue)).pipe(
  Schema.decodeTo(Schema.Record(Schema.String, Schema.Unknown)),
);
/** Printable text of one line, as a dialog shows it. */
const printable = (value: string) =>
  Array.from(value).every((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint >= 32 && codePoint !== 127;
  });
const dialogTitle = Schema.Trim.check(
  Schema.isBetweenCodePoints(1, 80),
  Schema.makeFilter(printable),
);
const dialogExtensions = Schema.mutable(
  Schema.Array(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9+_-]{0,15}$/))),
).check(
  Schema.isBetweenLength(1, 16),
  Schema.makeFilter((extensions) => new Set(extensions).size === extensions.length),
);
/** A file a quark names to open or show: a path on the disk, never a share's. */
const diskPath = Schema.String.check(
  Schema.isMaxCodePoints(4096),
  Schema.makeFilter((path) => isDiskPath(path, process.platform)),
);

/**
 * Every request, read and push between Matter's clients and its server, by
 * the bridge member it serves: the wire's contract. A channel is its path
 * (`matter.quarks.setEnabled`); a client builds its bridge from this table's
 * shape (`bridge.ts`), and the door parses each request's arguments by its
 * schema before the handler sees them (`door/dispatch.ts`), so a member, its
 * channel and its checks can't differ. A member of a bridge missing here, or
 * here but not in the bridge, doesn't compile. Replies and pushes keep their
 * bridges' TypeScript types and cross as `codec.ts` carries them.
 */
export const IPC = {
  matter: {
    // The machine the server runs on: a page in a browser is on another.
    machine: read("server"),
    onWindowState: push("one"),
    // Where a copy the window saved went, from the shell: the window alone.
    onSaved: push("one"),
    requestSettingSecret: request(
      "server",
      identitySchema,
      Schema.String.check(Schema.isBetweenCodePoints(1, 200)),
    ),
    // Matter's own log's newest lines, within `MATTER_LOG_SHOWN`: what a
    // failure nobody declared left there, for a person not at this computer.
    matterLog: { read: request("server") },
    quarkLogs: {
      read: request("server", id),
      subscribe: push("everyone"),
      write: request(
        "server",
        id,
        Schema.String.check(Schema.isBetweenCodePoints(1, WIRE_TEXT_MAX)),
      ),
    },
    confirmations: {
      snapshot: request("server"),
      subscribe: push("everyone"),
      resolve: request("server", confirmationResolutionSchema),
    },
    onShowWaiting: push("one"),
    onShowConversation: push("one"),
    onFinished: push("everyone"),
    onSound: push("everyone"),
    notifications: {
      snapshot: request("server"),
      subscribe: push("everyone"),
      inFront: request("server", Schema.NullOr(id)),
      seen: request("server", id),
      allow: request("server", id, Schema.Boolean),
      onShow: push("everyone"),
    },
    gluons: {
      search: request("server", id, gluonSearchSchema),
      watch: request(
        "server",
        Schema.mutable(Schema.Array(gluonAddressSchema)).check(
          Schema.isMaxLength(GLUON_LIMITS.watches),
        ),
      ),
      retry: request("server", gluonAddressSchema),
      onChange: push("one"),
    },
    state: request("server"),
    subscribe: push("everyone"),
    // Main bounds its size, and the host checks it against what it declares.
    call: request("server", id, Schema.Struct({ ...methodCall, run: Schema.Int })),
    watch: request("server", id, id, id, id, Schema.Int, methodCall.input),
    unwatch: request("server", id, id),
    subscribeServices: push("one"),
    // Matter's own chooser, wherever the person isn't at the computer: one
    // folder of it per ask, answered by its server (`listFolder`).
    folders: {
      list: request(
        "server",
        Schema.Struct({
          path: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(4096))),
          files: Schema.Boolean,
          hidden: Schema.Boolean,
          prefix: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(256))),
          extensions: Schema.optional(
            Schema.Array(Schema.String.check(Schema.isBetweenCodePoints(1, 32))).check(
              Schema.isMaxLength(64),
            ),
          ),
        }),
      ),
    },
    // A file dropped or pasted on a quark's window, kept as a new copy on
    // this computer for a quark here (`receiveFile`).
    files: { receive: request("server", receivedSchema) },
    pickDirectory: request(
      "desktop",
      Schema.optional(Schema.String.check(Schema.isMaxCodePoints(200))),
    ),
    pickFile: request(
      "desktop",
      Schema.optional(
        Schema.Struct({
          title: Schema.optional(dialogTitle),
          extensions: Schema.optional(dialogExtensions),
        }),
      ),
    ),
    pickSaveFile: request(
      "desktop",
      Schema.optional(
        Schema.Struct({
          title: Schema.optional(dialogTitle),
          suggestedName: Schema.optional(
            Schema.String.check(
              Schema.isBetweenCodePoints(1, 255),
              Schema.makeFilter((name) => printable(name) && !/[\\/]/.test(name)),
            ),
          ),
          extensions: Schema.optional(dialogExtensions),
        }),
      ),
    ),
    openPath: request("desktop", diskPath),
    // A picture a conversation draws, read for the page, which never loads a
    // path: an answer's, relative to the folder of the conversation it is in,
    // or a call's, by its record, from the copy kept with its conversation.
    readImage: request(
      "server",
      Schema.Union([
        Schema.Struct({
          src: Schema.String.check(Schema.isBetweenCodePoints(1, 8192)),
          owner: Schema.optional(conversationAddressSchema),
        }),
        Schema.Struct({ image: toolImageSchema, owner: conversationAddressSchema }),
      ]),
    ),
    // Shell code a conversation's block shows, run in that conversation's
    // folder, which is main's to resolve from the address.
    runShell: request(
      "server",
      Schema.String.check(Schema.isBetweenCodePoints(1, SHELL_CODE_MAX)),
      conversationAddressSchema,
    ),
    web: {
      shortcuts: request(
        "desktop",
        Schema.Array(shortcutKeysSchema).check(Schema.isMaxLength(PAGE_SHORTCUTS_LIMIT)),
      ),
      onShortcut: push("one"),
      shown: request("desktop", Schema.Struct({ handle: webHandleSchema, shown: Schema.Boolean })),
      take: request(
        "desktop",
        Schema.Struct({
          handle: webHandleSchema,
          kind: Schema.Literals(["mouseDown", "mouseWheel", "keyDown"]),
        }),
      ),
      onFocusBack: push("one"),
      /** A surface's page started or stopped being recorded. */
      onRecording: push("one"),
    },
    pages: {
      show: request(
        "desktop",
        Schema.Struct({ html: pageInputSchema.fields.html, theme: pageThemeSchema }),
      ),
      drop: request("desktop", text),
      onHeight: push("one"),
      onWheel: push("one"),
      onEscape: push("one"),
    },
    loopback: {
      show: request("desktop", computerId),
      check: request(
        "desktop",
        computerId,
        Schema.String.check(Schema.isBetweenCodePoints(1, 2048)),
      ),
      hide: request("desktop", computerId),
      forward: request(
        "desktop",
        computerId,
        installationSchema,
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
      ),
      forwardEnds: request("desktop", id),
      unforward: request("desktop", id),
    },
    showInFolder: request("desktop", diskPath),
    openExternal: request("device", text),
    connectCommands: request("server"),
    presence: request(
      "server",
      Schema.Struct({ visible: Schema.Boolean, focused: Schema.Boolean }),
    ),
    // An installation, the package revision its row showed, an action, on or off.
    setPermission: request("server", id, id, id, Schema.Boolean),
    seen: request("server", Schema.mutable(Schema.Array(id)).check(Schema.isMaxLength(1000))),
    quarks: {
      snapshot: request("server"),
      subscribe: push("everyone"),
      cancelInstall: request("server", id),
      refresh: request("server"),
      installFolder: request("desktop"),
      setEnabled: request("server", id, Schema.Boolean),
      restart: request("server"),
      startAgain: request("server", id),
      prepareUpdate: request("server", id),
      accept: request("server", id),
      applyUpdates: request("server", reviewIds),
      discard: request("server", id),
      remove: request(
        "server",
        identitySchema,
        Schema.Struct({ data: Schema.Literals(["keep", "delete"]) }),
      ),
    },
    marketplaces: {
      snapshot: request("server"),
      subscribe: push("everyone"),
      read: request(
        "server",
        Schema.optional(
          Schema.Struct({ url: Schema.optional(text), again: Schema.optional(Schema.Boolean) }),
        ),
      ),
      // The person types this source: the marketplaces check it as they check any Git source.
      add: request(
        "server",
        Schema.Struct({ url: Schema.String, ref: Schema.optional(Schema.String) }),
      ),
      remove: request("server", text),
      page: request("server", text, Schema.optional(text)),
      prepare: request(
        "server",
        Schema.Struct({
          url: text,
          ref: Schema.optional(text),
          path: Schema.optional(text),
          list: Schema.optional(Schema.Struct({ url: text, ref: Schema.optional(text) })),
        }),
      ),
    },
    appearance: {
      snapshot: read("server", "onChange"),
      save: request("server", appearanceSchema),
      onChange: push("everyone"),
      // The look from before an agent changed it, for its Undo.
      onAgentChange: push("everyone"),
      setChangeLook: request("server", Schema.Boolean),
    },
    onboarding: {
      snapshot: read("server", "onChange"),
      save: request("server", onboardingSchema),
      onChange: push("everyone"),
    },
    person: {
      snapshot: read("server", "onChange"),
      save: request("server", personSchema),
      onChange: push("everyone"),
    },
    viewPreferences: {
      snapshot: read("server", "onChange"),
      save: request("server", viewPreferencesSchema),
      restoreDefaults: request("server"),
      onChange: push("everyone"),
    },
    agentPreferences: {
      snapshot: read("server", "onChange"),
      save: request("server", agentPreferencesSchema),
      restoreDefaults: request("server"),
      onChange: push("everyone"),
    },
    dictation: {
      snapshot: request("server"),
      subscribe: push("everyone"),
      download: request("server"),
      cancelDownload: request("server"),
      removeModel: request("server"),
      setKey: request("server", dictationKeySchema),
      dismiss: request("server"),
      toggle: request("device"),
      openMicrophoneSettings: request("device"),
      recorded: request(
        "server",
        take,
        // A second over the limit: the window stops a moment after main says so.
        Schema.declare(
          (pcm): pcm is Float32Array =>
            pcm instanceof Float32Array &&
            pcm.length <= (DICTATION_MAX_SECONDS + 1) * DICTATION_SAMPLE_RATE,
        ),
      ),
      recordingFailed: request("server", take, recordingFailureSchema),
      preview: request(
        "server",
        take,
        // A second over, as the window's slices round up to its blocks.
        Schema.declare(
          (pcm): pcm is Float32Array =>
            pcm instanceof Float32Array &&
            pcm.length <= (DICTATION_PREVIEW_SECONDS + 1) * DICTATION_SAMPLE_RATE,
        ),
      ),
    },
    updates: {
      snapshot: request("server"),
      subscribe: push("everyone"),
      apply: request("desktop", updateReadySchema),
      applyReviewed: request("desktop", updateReadySchema),
      download: request("device"),
      check: request("server"),
      // A restart into exactly the version shown, from any page of the
      // person's: it acts on no screen, and takes nothing else, never an install.
      restart: request("server", Schema.String.check(Schema.isPattern(DATE_VERSION))),
    },
    integrations: {
      list: request("server", integrationList),
      icon: request("server", id),
      change: request("server", connectorAction),
    },
    // Settings → About: this computer's terminal commands and shipped licences.
    about: {
      commands: request("server"),
      licences: request("server"),
      licenceText: request("server", id),
    },
    // Settings → Skills. Importing opens the desktop's folder chooser.
    skills: {
      yours: request("server"),
      quarks: request("server"),
      guide: request("server"),
      read: request("server", shownSkillSchema),
      remove: request("server", personalSkillSchema, id),
      giveToAll: request("server", AgentEngine, givenSkillsSchema),
      importFolder: request("desktop"),
      sync: request("server"),
      setSync: request("server", Schema.Boolean),
      onSync: push("everyone"),
      tree: request("server", skillSourceSchema),
      file: request("server", skillSourceSchema, skillPathSchema),
      save: request(
        "server",
        personalSkillSchema,
        skillPathSchema,
        skillRevisionSchema,
        skillTextSchema,
        Schema.optional(skillDescriptionSchema),
      ),
      change: request("server", personalSkillSchema, skillChangeSchema),
    },
    // The palette's index; a run names an entry, never what it does.
    palette: {
      snapshot: request("server"),
      subscribe: push("everyone"),
      run: request(
        "server",
        Schema.Struct({
          quark: id,
          generation: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
          entry: Schema.String.check(Schema.isBetweenCodePoints(1, PALETTE_LIMITS.idChars)),
          action: Schema.optional(
            Schema.String.check(Schema.isBetweenCodePoints(1, PALETTE_LIMITS.idChars)),
          ),
        }),
      ),
    },
    // The devices the person paired: only the person's connections make a
    // link, and Matter is opened to devices by their switch or at their yes
    // to an agent's card; no command or file does either.
    devices: {
      // Both asked as Settings → Connections opens: only that page needs them.
      snapshot: request("server"),
      reach: request("server"),
      // The paired device a page is on: none for Matter's window.
      here: read("server"),
      onChange: push("everyone"),
      onPaired: push("everyone"),
      // A device opened the link: every sheet showing it gives way to the card.
      onLinkSpent: push("everyone"),
      // The reach after each turn of Serve's forward, whoever turned it.
      onTurned: push("everyone"),
      // A link an agent asked the person to pair with, for Matter's window
      // alone, which shows it in a sheet with nothing to copy.
      onPairAsked: push("one"),
      link: request("server"),
      // Turns Tailscale Serve's forward of Matter on or off: the person's
      // switch. An agent's tool turns it only at the person's yes on a card.
      serve: request("server", Schema.Boolean),
      hideLink: request("server"),
      // A pairing sheet shows on this connection's page, any computer's link
      // on it, or has left it: while one shows, no window of this computer
      // reaches an agent. Named by the page, one ID to a sheet.
      sheet: request("server", Schema.String.check(Schema.isUUID()), Schema.Boolean),
      // The person's link, whichever page made it, ends early: End it.
      endLink: request("server"),
      // How long the person's link still works, and each change but the
      // clock's: one fact every connection reads.
      linkLeft: request("server"),
      onLink: push("everyone"),
      unpair: request("server", Schema.String.check(Schema.isUUID())),
      // The devices the person saw in Unpair all's ask, by ID, but the one
      // whose page asks; far more than anyone pairs.
      unpairOthers: request(
        "server",
        Schema.Array(Schema.String.check(Schema.isUUID())).check(Schema.isMaxLength(1000)),
      ),
      // The name the person gives a device, trimmed and kept as a computer's is.
      rename: request(
        "server",
        Schema.String.check(Schema.isUUID()),
        Schema.String.check(Schema.isBetweenCodePoints(1, 256)),
      ),
    },
    // Who this computer is to every other: in every connection's first frame,
    // and told to every connection as the person renames it or picks its icon.
    computer: read("server", "onComputer"),
    onComputer: push("everyone"),
    // The sessions this computer keeps for its window on other computers:
    // Matter's window alone asks (`where: "desktop"`), so a device paired here
    // isn't offered them and buys nothing with them. Naming this computer and
    // picking its icon (`rename`, `icon`) act on the server (`where: "server"`),
    // so a paired device can change them from where the person is.
    computers: {
      snapshot: request("desktop"),
      onChange: push("one"),
      // The third is the agent's ask the sheet was shown for, if it was;
      // the fourth the computer whose Pair again it is, if it is.
      add: request(
        "desktop",
        Schema.String.check(Schema.isBetweenCodePoints(1, 2048)),
        Schema.String.check(Schema.isPattern(/^[0-9]{4}$/)),
        Schema.NullOr(Schema.String.check(Schema.isUUID())),
        Schema.NullOr(Schema.String.check(Schema.isUUID())),
      ),
      // A computer of the person's own on their Tailscale network, by its
      // name there or its address, asked with no link: the person's own
      // press in Add a computer or on its card, never an agent's.
      // The fourth is the computer a card's knock is for, by its ID: one that
      // answers as another is refused, and nothing of it kept.
      knock: request(
        "desktop",
        Schema.String.check(Schema.isBetweenCodePoints(1, 253)),
        Schema.String.check(Schema.isPattern(/^[0-9]{4}$/)),
        Schema.NullOr(Schema.String.check(Schema.isUUID())),
        Schema.NullOr(Schema.String.check(Schema.isUUID())),
      ),
      // Which of the person's computers holds that name or address on their
      // Tailscale network now, as a card's knock names it before it asks.
      knockAt: request("desktop", Schema.String.check(Schema.isBetweenCodePoints(1, 253))),
      // What Add a computer finds on the person's Tailscale network, read as
      // it opens and heard while it is open.
      found: request("desktop"),
      // Let a computer added here open this one, at the person's press on
      // its card's switch: a one-use link handed to it over the session
      // kept there, which no page sees.
      letIn: request("desktop", Schema.String.check(Schema.isUUID())),
      onFound: push("one"),
      // An agent asked the person to add a computer (`{ ask }`), or its ask
      // ended unanswered (`{ ended }`): Matter's window alone hears it. The
      // link never leaves the sheet.
      onAddAsked: push("one"),
      // Add a computer shows, and closes, for an agent's ask or the
      // person's own: while it shows, no window reaches an agent.
      addShown: request("desktop", Schema.NullOr(Schema.String.check(Schema.isUUID()))),
      addClosed: request("desktop", Schema.NullOr(Schema.String.check(Schema.isUUID()))),
      // The page showed no sheet for an ask: the first-open screens hold it
      // (`away`), or the person is adding one already (`busy`).
      addDeclined: request(
        "desktop",
        Schema.String.check(Schema.isUUID()),
        Schema.Literals(["away", "busy"]),
      ),
      remove: request("desktop", Schema.String.check(Schema.isUUID())),
      turn: request("desktop", Schema.String.check(Schema.isUUID()), Schema.Boolean),
      ticket: request("desktop", Schema.String.check(Schema.isUUID())),
      behind: request("desktop", Schema.String.check(Schema.isUUID())),
      // That computer told the page it goes by another name: asked, and kept.
      named: request("desktop", Schema.String.check(Schema.isUUID())),
      // The page gave up its connection to that computer, why, and how many
      // requests were under way: a line in this computer's log.
      lost: request(
        "desktop",
        Schema.String.check(Schema.isUUID()),
        Schema.Literals(["unanswered", "closed"]),
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000 })),
      ),
      // What a press to a release would meet there, as the sheet that
      // updates several computers opens.
      pressFor: request(
        "desktop",
        Schema.String.check(Schema.isUUID()),
        Schema.String.check(Schema.isPattern(DATE_VERSION)),
      ),
      // The releases the person saw on its row: the one it runs, and this one's.
      update: request(
        "desktop",
        Schema.String.check(Schema.isUUID()),
        Schema.String.check(Schema.isPattern(DATE_VERSION)),
        Schema.String.check(Schema.isPattern(DATE_VERSION)),
      ),
      // The name this computer goes by, which the person gives it (from its window or a paired device).
      rename: request("server", Schema.String.check(Schema.isBetweenCodePoints(1, 256))),
      // The icon the person picks for this computer, as they name it.
      icon: request("server", ComputerIconSchema),
    },
    windows: { setSeeWindows: request("server", Schema.Boolean) },
  },
  matterAgent: {
    request: request("server", agentRequestSchema),
    // An engine's choices as its catalogue reads them: Settings → Providers's
    // models, and a new conversation's picker before its agent exists.
    // `chosen`: the person uses the engine for a conversation, a new box
    // open on it, which readies what it needs first
    // (`ConversationHost.engineOptions`).
    options: request(
      "server",
      AgentEngine,
      Schema.optionalKey(Schema.Struct({ chosen: Schema.optionalKey(Schema.Boolean) })),
    ),
    subscribe: push("everyone"),
    view: request("server"),
    attach: request("server", attachSourceSchema),
    keepDrafts: request("device"),
    openAttachment: request("desktop", Schema.Struct({ id: text, name: text })),
    quarkAgents: { snapshot: request("server"), subscribe: push("everyone") },
    quarkActivity: { snapshot: request("server"), subscribe: push("everyone") },
    // Reading a conversation names which one; what changes it names the life the window shows.
    conversation: {
      snapshot: request(
        "server",
        conversationTargetSchema,
        Schema.optional(Schema.Struct({ feed: Schema.String, seq: Schema.Int })),
      ),
      earlier: request("server", conversationAddressSchema, Schema.Int),
      entries: request(
        "server",
        conversationAddressSchema,
        Schema.Array(Schema.String.check(Schema.isBetweenCodePoints(1, 256))).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(200),
        ),
      ),
      request: request("server", conversationAddressSchema, windowAgentRequestSchema),
      news: push("everyone"),
    },
    // Where a quark's window hands what the person collected: the agent's conversation as it is now.
    draftTarget: request("server", Schema.optional(agentAddressSchema)),
    // Only the person answers an agent or changes its mode: from this window alone.
    act: request("server", conversationAddressSchema, personActSchema),
    // And only the person's box takes back what Stop gave back.
    takeBack: request(
      "server",
      conversationAddressSchema,
      Schema.String.check(Schema.isBetweenCodePoints(1, 256)),
    ),
    // And copies back one of the person's messages, for Edit.
    copyBack: request(
      "server",
      conversationAddressSchema,
      Schema.String.check(Schema.isBetweenCodePoints(1, 256)),
    ),
    schedules: {
      snapshot: request("server"),
      subscribe: push("everyone"),
      add: request("server", conversationAddressSchema, scheduleDraftSchema),
      update: request("server", take, scheduleDraftSchema),
      remove: request("server", take),
      // Only the person's window runs one now: no agent tool does.
      runNow: request("server", take),
      continueAt: request("server", conversationAddressSchema, id),
    },
    fork: request("server", quarkConversationSchema, forkRequestSchema),
    side: { open: request("server", sideFromSchema), close: request("server", sideAddressSchema) },
    // The folder is main's to resolve from the address, never the window's to name.
    files: {
      open: request("desktop", conversationAddressSchema, diskPath),
      // What is typed after `@`, as long as a path may be.
      find: request(
        "server",
        conversationAddressSchema,
        Schema.String.check(Schema.isMaxCodePoints(4096)),
      ),
    },
    // An app's frame reaches its own server through the conversation's engine.
    apps: {
      open: request("server", conversationAddressSchema, id),
      call: request("server", appDocument, id, appArguments),
      close: request("server", appDocument),
      // The servers whose apps change things unasked, for Settings, where the person takes one back.
      allowed: request("server"),
      onAllowed: push("everyone"),
      revoke: request("server", appServerSchema),
    },
  },
} as const satisfies { [G in keyof Bridges]: TableFor<Bridges[G], Own[G]> };

type Table = typeof IPC;
/** Every entry's path of one kind, as `global.member` or `global.namespace.member`. */
type Paths<T, Match extends Partial<Leaf>, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends Match
    ? `${Prefix}${K}`
    : T[K] extends Leaf
      ? never
      : Paths<T[K], Match, `${Prefix}${K}.`>;
}[keyof T & string];
type At<T, P extends string> = P extends `${infer Head}.${infer Rest}`
  ? Head extends keyof T
    ? At<T[Head], Rest>
    : never
  : P extends keyof T
    ? T[P]
    : never;

export type RequestPath = Paths<Table, { kind: "request" }>;
export type ReadPath = Paths<Table, { kind: "read" }>;
export type PushPath = Paths<Table, { kind: "push" }>;
/** A push to every connection. */
export type EveryonePush = Paths<Table, Push<"everyone">>;
/** A push to one connection. */
export type OnePush = Paths<Table, Push<"one">>;
/** A request's arguments as its handler gets them: parsed. */
export type ArgsAt<P extends RequestPath> = At<Table, P> extends Request<infer Args> ? Args : never;
/** What a request answers, as the bridge's promise resolves. */
export type Reply<P extends RequestPath> = Awaited<
  ReturnType<At<Bridges, P> extends Fn ? At<Bridges, P> : never>
>;
/** What a read answers, as the bridge holds it. */
export type ReadValue<P extends ReadPath> = At<Bridges, P>;
/** What a push carries, as the bridge's listener hears it. */
export type Heard<P extends PushPath> =
  At<Bridges, P> extends (listener: (...args: infer Args) => void) => unknown ? Args : never;

function entries(table: object, prefix: string[] = []): { path: string[]; leaf: Leaf }[] {
  return Object.entries(table).flatMap(([key, value]: [string, Leaf | object]) =>
    "kind" in value
      ? [{ path: [...prefix, key], leaf: value as Leaf }]
      : entries(value, [...prefix, key]),
  );
}
const leaves = new Map(
  (Object.keys(IPC) as (keyof Bridges)[]).flatMap((global) =>
    entries(IPC[global]).map(({ path, leaf }) => [[global, ...path].join("."), leaf] as const),
  ),
);
/** The table's entry at a path a client named, if there is one. */
export const leafAt = (path: string): Leaf | undefined => leaves.get(path);

/** The push that keeps a read at `path` current, as the read names it beside itself. */
const heardOf = (path: string[], leaf: Leaf): string[] | undefined =>
  leaf.kind === "read" && leaf.heard ? [...path.slice(0, -1), leaf.heard] : undefined;
// A read kept current names a push beside it that every connection hears.
for (const global of Object.keys(IPC) as (keyof Bridges)[])
  for (const { path, leaf } of entries(IPC[global])) {
    const heard = heardOf(path, leaf);
    const push = heard && leaves.get([global, ...heard].join("."));
    if (heard && (push?.kind !== "push" || push.to !== "everyone"))
      throw new Error(`${[global, ...path].join(".")} names no push to everyone beside it`);
  }

/** The table's shape, which the bridges are built from. */
export const shape = (): Shape =>
  (Object.keys(IPC) as (keyof Bridges)[]).flatMap((global) =>
    entries(IPC[global]).map(({ path, leaf }) => {
      const heard = heardOf(path, leaf);
      return { global, path, kind: leaf.kind, ...(heard ? { heard } : {}) };
    }),
  );
