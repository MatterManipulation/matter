import { draftFits, handIntoDraft } from "@matter/ui/host";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { ATTACHMENT_MAX_BYTES } from "../../sdk/attachments.ts";
import { matterFailure, matterFailureOf } from "../../sdk/coded-error.ts";
import type { QuarkClient } from "../../sdk/contracts.ts";
import type { DesktopBridge } from "../../sdk/desktop.ts";
import { fileUrl } from "../../sdk/disk.ts";
import { decodeDraftHandoff } from "../../sdk/draft-handoff-schema.ts";
import { NotListed } from "../../sdk/failures.ts";
import { isIpcFailure } from "../../sdk/ipc-failure.ts";
import { placeOf } from "../../sdk/setup.ts";
import { type Connection, connectionOf } from "../connections.ts";
import { openQuark } from "../use-window-area.ts";
import { type ChooserAsk, chooseOn, showOn } from "./chooser.ts";
import { showFile } from "./file-sheet.ts";
import { everyQuarkAtom } from "./matter-state.ts";
import { connectionsAtom, deviceOfPage } from "./registry.tsx";
import { conversationOpensAtom, openSettingsAtom } from "./settings.ts";

class AgentNotRunningYet extends matterFailure<AgentNotRunningYet>()("AGENT_UNAVAILABLE", {
  message: "Matter's agent isn't running yet.",
  guidance: "Try again in a moment.",
}) {}
/** `file`: the attachment's name; `reason`: why main refused it. */
class AttachmentRefused extends matterFailure<AttachmentRefused>()("ATTACHMENT_REFUSED", {
  fields: { file: Schema.String, reason: Schema.String },
  unsent: ["file", "reason"],
  message: ({ file, reason }) => `${file} couldn't be attached: ${reason}.`,
}) {}

const MATTER = { kind: "matter" } as const;

/** What a quark's window hands an agent's conversation: into its message
 * box for the person to send or change, and its window comes forward, on
 * the handing quark's computer (Matter's own conversation there too).
 * Nothing is copied for a message it won't fit. */
async function handToDraft(
  registry: AtomRegistry.AtomRegistry,
  /** The handing quark's computer, whose agents hold the draft's conversation. */
  connection: Connection,
  handoff: Parameters<QuarkClient["handToDraft"]>[0],
): Promise<void> {
  const { to, items, images = [] } = decodeDraftHandoff(handoff);
  const { agent } = connection;
  const computer = connection.computer.id;
  if (!agent) throw new AgentNotRunningYet();
  const address = await agent.draftTarget(to);
  const target =
    address.kind === "matter"
      ? MATTER
      : { kind: "quark" as const, installation: address.installation, key: address.key };
  draftFits(computer, target, items.length, images.length);
  const kept = await Promise.all(
    images.map((image) => agent.attach({ name: image.name, bytes: image.bytes })),
  );
  const refused = kept.find((result) => !result.ok);
  if (refused && !refused.ok)
    throw new AttachmentRefused({ file: refused.name, reason: refused.message });
  handIntoDraft(
    computer,
    target,
    items.map(({ title, text }) => ({ kind: "text" as const, title, text })),
    kept.flatMap((result) => (result.ok ? [result.attachment] : [])),
  );
  if (address.kind === "matter") return registry.set(conversationOpensAtom, { computer });
  const owner = registry
    .get(everyQuarkAtom)
    .find((quark) => quark.enabled && quark.installation === address.installation);
  // The draft's own quark's window comes forward, on its own computer.
  if (owner)
    openQuark(registry, { action: "open", quark: owner.manifest.id, computer: owner.computer });
}

/** A quark's client asked for something once its computer is no longer one
 * the page is connected to. */
class QuarkNotReached extends matterFailure<QuarkNotReached>()("QUARK_NOT_REACHED", {
  message: "This quark's computer isn't connected.",
  guidance: "Try again once it is.",
}) {}
/** A quark's client asked for something once that installation of the quark
 * is gone from its computer: removed, or installed again as another. */
class QuarkGone extends matterFailure<QuarkGone>()("QUARK_GONE", {
  message: "This quark was removed or installed again.",
  guidance: "Open it again from Matter's menu.",
}) {}

/** A file placed on a quark's computer while that computer is away. */
class ComputerAway extends matterFailure<ComputerAway>()("COMPUTER_UNREACHABLE", {
  fields: { computer: Schema.String },
  unsent: ["computer"],
  message: ({ computer }) => `${computer} isn't reachable.`,
  guidance: "Try again once it is.",
}) {}
/** A file over the bound a copy is sent within (`matter.files.receive`). */
class FileTooLarge extends matterFailure<FileTooLarge>()("FILE_TOO_LARGE", {
  fields: { computer: Schema.String },
  unsent: ["computer"],
  message: ({ computer }) =>
    `That file is over ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB, too large to send to ${computer}.`,
}) {}
/** What was dropped can't be read as a file: a folder, as a browser hands
 * one, or a file gone or unreadable since. */
class NotAFile extends matterFailure<NotAFile>()("NOT_A_FILE", {
  fields: { file: Schema.String, computer: Schema.String },
  unsent: ["file", "computer"],
  message: ({ file, computer }) =>
    `${file} couldn't be read here to send to ${computer}. A folder can't be sent, only a file.`,
}) {}

/** A dropped file sent to `connection`'s computer, kept there as a new copy:
 * its path there. Refused before a byte is read when that computer is away
 * or the file is over the bound. */
async function sentTo(connection: Connection, file: File): Promise<string> {
  const computer = connection.computer.name;
  if (connection.state.kind === "away") throw new ComputerAway({ computer });
  if (file.size > ATTACHMENT_MAX_BYTES) throw new FileTooLarge({ computer });
  const bytes = await file.arrayBuffer().then(
    (read) => new Uint8Array(read),
    () => {
      throw new NotAFile({ file: file.name, computer });
    },
  );
  return (await connection.matter.files.receive({ name: file.name, bytes })).path;
}

/** The client a quark's UI is handed, by its installation: it opens the
 * quark's pages in Settings and reaches the person's files, on the quark's
 * own computer, through its connection. The same object for the page's
 * life, reading the quark as it is when asked. */
export const clientAtom = Atom.family((installation: string) =>
  Atom.keepAlive(
    Atom.make((get): QuarkClient => {
      const { registry } = get;
      /** The computer the quark was last seen on: once it isn't, whether
       * that computer or the quark went. */
      let seenOn: string | undefined;
      /** The quark now, and its computer's connection. */
      const reached = () => {
        const quark = registry
          .get(everyQuarkAtom)
          .find((each) => each.installation === installation);
        const held = registry.get(connectionsAtom);
        if (quark) seenOn = quark.computer;
        const connection = seenOn === undefined ? undefined : connectionOf(held, seenOn);
        if (!connection) throw seenOn === undefined ? new QuarkGone() : new QuarkNotReached();
        if (!quark) throw new QuarkGone();
        return { quark, connection };
      };
      const bridge = () => reached().connection.matter;
      /** An act on its computer's connection, which rejects, never throws: a
       * refusal that crossed as data rejects as the kit's coded failure, so
       * a quark's `catch` reads its code and words. */
      const onIts = <A>(act: (connection: Connection) => Promise<A>): Promise<A> => {
        try {
          return act(reached().connection).catch((cause: unknown) => {
            throw isIpcFailure(cause) ? matterFailureOf(cause) : cause;
          });
        } catch (error) {
          return Promise.reject(error);
        }
      };
      /** A call on its computer's bridge, as `onIts`. */
      const on = <A>(call: (bridge: DesktopBridge) => Promise<A>): Promise<A> =>
        onIts((connection) => call(connection.matter));
      // What acts on the device in front of the person, a link or a file it
      // dropped, is the device's (`Device`), whatever computer the quark is on.
      const device = deviceOfPage(get);
      /** At the quark's computer, `there` on its desktop; anywhere else,
       * `away` in Matter's page, for that computer's connection. */
      const atItOr = <A>(
        there: (bridge: DesktopBridge) => Promise<A>,
        away: (connection: Connection) => Promise<A>,
      ): Promise<A> => {
        try {
          return atIt() ? on(there) : away(reached().connection);
        } catch (error) {
          return Promise.reject(error);
        }
      };
      /** The system's chooser at the quark's computer, else Matter's own of its folders. */
      const choose = (
        system: (bridge: DesktopBridge) => Promise<string | null>,
        ask: ChooserAsk,
      ): Promise<string | null> =>
        atItOr(system, (connection) => chooseOn(registry, connection, ask));
      /** Whether the person is at the quark's computer: Matter's own window of it. */
      const atIt = () =>
        device.inApp && reached().connection === registry.get(connectionsAtom).here;
      return {
        openSettings: (section) => {
          const { quark, connection } = reached();
          const { manifest } = quark;
          // Settings open at the quark's own computer, on its page.
          const on = { computer: connection.computer.id };
          const quarkId = manifest.id;
          if (typeof section === "object") {
            const { key } = section.setting;
            const place = placeOf({ setting: key }, manifest);
            // Drawing a need never throws (`placeOf`); asking for a row that isn't one does.
            if (!place) throw new NotListed({ field: "settings", key });
            return registry.set(openSettingsAtom, { target: { quark: quarkId, ...place }, on });
          }
          const pages = manifest.settingsPages;
          if (section !== undefined && !pages?.some((entry) => entry.id === section))
            throw new Error("Settings section is not one of this quark's pages");
          registry.set(openSettingsAtom, { target: { quark: quarkId, tab: section }, on });
        },
        // The system's chooser where the person is at the computer; Matter's
        // own, answered by that computer, wherever else they are.
        pickDirectory: (title) =>
          choose((there) => there.pickDirectory(title), {
            kind: "choose",
            files: false,
            ...(title ? { title } : {}),
          }),
        pickFile: (request) =>
          choose((there) => there.pickFile(request), {
            kind: "choose",
            files: true,
            ...(request?.title ? { title: request.title } : {}),
            ...(request?.extensions ? { extensions: request.extensions } : {}),
          }),
        pickSaveFile: (request) =>
          choose((there) => there.pickSaveFile(request), {
            kind: "save",
            ...(request?.title ? { title: request.title } : {}),
            ...(request?.suggestedName ? { suggestedName: request.suggestedName } : {}),
            ...(request?.extensions ? { extensions: request.extensions } : {}),
          }),
        // A dropped file's path is the device's: none for a computer the person isn't at.
        pathOf: (file) => (atIt() ? device.pathOf(file) : null),
        // Its own path at the quark's computer, where no bytes move; else a
        // copy sent there, as for a file with no path (a pasted picture).
        placeFile: (file) => {
          try {
            const own = atIt() ? device.pathOf(file) : null;
            return own ? Promise.resolve(own) : onIts((connection) => sentTo(connection, file));
          } catch (error) {
            return Promise.reject(error);
          }
        },
        fileUrl: (path) => fileUrl(bridge().served.files, path),
        // The computer's desktop where the person is at it; anywhere else,
        // the file in Matter's sheet from where its computer serves it, and
        // its folder in Matter's own chooser, listed by that computer (`showOn`).
        openPath: (path) =>
          atItOr(
            (there) => there.openPath(path),
            async (connection) => showFile(registry, connection, path),
          ),
        showInFolder: (path) => onIts((connection) => showOn(registry, connection, path)),
        openExternal: (url) => device.openExternal(url),
        handToDraft: (handoff) => {
          try {
            return handToDraft(registry, reached().connection, handoff);
          } catch (error) {
            return Promise.reject(error);
          }
        },
      };
    }),
  ),
);
