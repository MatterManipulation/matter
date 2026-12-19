// The addresses one computer's Matter uses on another's, and the segment
// that names another computer in what the page loads.

import type { ComputerIcon } from "../sdk/computer-icons.ts";
import type { UpdatesView } from "../sdk/updates.ts";

/** Where a pairing link opens, and where a device posts the link's token. */
export const PAIR_PATH = "/pair";

/** The header `PAIR_PATH` answers with, which says Matter runs there and
 * nothing else: another of the person's computers finds Matter by it. */
export const PAIR_HEADER = "matter-pair";

/** Where a paired device asks who the computer is and what Matter it runs
 * (`GET`), before it buys a socket ticket there. */
export const COMPUTER_PATH = "/computer";
/** The header on Matter's own answer that the device asking isn't paired
 * here: a 404 without it is no word of that computer's (a gateway in front
 * of a Matter that is quitting or starting answers 404 too), and never
 * reads as unpaired. Its value is always "1". */
export const NOT_PAIRED_HEADER = "matter-not-paired";

/** Whether `headers` carry Matter's own word that the device isn't paired. */
export const saysNotPaired = (headers: {
  readonly [name: string]: string | readonly string[] | undefined;
}): boolean => headers[NOT_PAIRED_HEADER] === "1";

/** Where a paired device buys a one-use socket ticket (`POST`). */
export const COMPUTER_TICKET_PATH = "/computer/ticket";
/** Where a paired device ends its own pairing (`POST`, no body): the
 * device its session is, and no other. Answered 204 once it is unpaired; a
 * Matter from before it answers the plain 404. */
export const COMPUTER_UNPAIR_PATH = "/computer/unpair";
/** Where a paired device asks what an update of this computer would meet
 * (`GET`), and asks it to restart into the release it names (`POST`). */
export const COMPUTER_UPDATE_PATH = "/computer/update";

/** Where a computer that this one added hands it a one-use pairing link of
 * its own, so this one adds it back (`POST`, `{ link }` and nothing else):
 * from a paired session only. The person's press there, on Allow access, is the yes; that computer's link lets in only this one's ID. */
export const COMPUTER_ADD_BACK_PATH = "/computer/add-back";
/** The most an add-back's body may be: a link is under 2 KiB. */
export const ADD_BACK_MAX_BYTES = 4096;
/** Where a paired device opens one connection to a port of this computer's
 * own loopback (`GET`, upgraded to a WebSocket that carries its bytes, `?port=N`). */
export const COMPUTER_LOOPBACK_PATH = "/computer/loopback";

/** Where a paired device asks for the whole of this computer's page
 * (`GET`): every one of its own files, which a phone keeps by build. */
export const COMPUTER_PAGE_PATH = "/computer/page";
/** Where a paired device asks for a set of missing files from this computer's
 * page in one streamed, framed response (`POST`, `{ page, files }`). */
export const COMPUTER_PAGE_BUNDLE_PATH = "/computer/page/bundle";
/** The most a page-bundle request's JSON body may be: a full page's paths are
 * roughly 60 KiB. */
export const PAGE_BUNDLE_MAX_BYTES = 256 * 1024;
/** The most one framed entry's JSON header in a page bundle may be. */
export const PAGE_BUNDLE_HEADER_MAX_BYTES = 64 * 1024;

/** Where a paired computer exchanges its skills sync manifest (`POST`) and
 * fetches or sends one whole skill bundle (`GET` / `POST`). Both routes are
 * versioned by their own protocol field so computers on different Matter
 * releases still share skills. */
export const COMPUTER_SKILLS_SYNC_MANIFEST_PATH = "/computer/sync/skills/manifest";
export const COMPUTER_SKILLS_SYNC_ITEM_PATH = "/computer/sync/skills/item";

/** The segment of a served address that names another computer, under each
 * of the page's three origins: `app://matter/computers/<id>/quarks/…`,
 * `app://files/computers/<id>/<path>`, `app://mcp-apps/computers/<id>/…`. */
export const COMPUTERS_SEGMENT = "computers";

const AT_COMPUTER =
  /^\/computers\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/.*)$/;

/** The computer a path inside one origin names, and the path it asks there;
 * none for a path that names none. */
export const computerAt = (
  pathname: string,
): { readonly computer: string; readonly path: string } | undefined => {
  const found = AT_COMPUTER.exec(pathname);
  return found ? { computer: found[1] as string, path: found[2] as string } : undefined;
};

/**
 * Who a computer says it is to a paired device: its ID and name, the build
 * its Matter runs, which a page must be to connect, the version Settings →
 * General shows, whether that version is a release's (which orders: a
 * development run's or a checkout's is the hour it started), and the system
 * it runs on. These are the first words two Matters of different versions
 * say to each other, for good: a reader ignores a field it doesn't know,
 * and one that is missing is a Matter from before it was said.
 */
export interface ComputerSaid {
  readonly id: string;
  readonly name: string;
  readonly icon: ComputerIcon;
  readonly build: string;
  readonly version: string;
  readonly release: boolean;
  readonly platform: string;
  /** The ID this computer knows the asker by: its device's here, said to
   * the paired asker, the only one answered; another computer's Matter
   * addresses the conversations it started here by it. */
  readonly you: string;
}

/** What a computer says an update of it would meet, to a paired device
 * (`GET COMPUTER_UPDATE_PATH`): what its own Settings → General shows of
 * its updates, and how many of its agents are working, whose work a
 * restart stops. */
export interface ComputerUpdateSaid {
  readonly updates: UpdatesView;
  readonly working: number;
}

/** What a paired device asks with `POST COMPUTER_UPDATE_PATH`: that the
 * computer, while it still runs release `from`, restart into release `to`,
 * once its own check has `to` ready to run. */
export interface ComputerUpdateAsked {
  readonly from: string;
  readonly to: string;
}

/** Why a computer didn't restart: it no longer runs the release asked
 * from (`changed`), it has no release `to` ready to run once its own check
 * ends (`notReady`), `to` would refuse its home as it is (`otherFormat`),
 * or an agent program is installing (`busy`). */
export type ComputerUpdateRefusal = "changed" | "notReady" | "otherFormat" | "busy";

/** What it answers: it restarts now, or why not, with what it says of its
 * updates then. */
export type ComputerUpdateAnswer =
  | { readonly restarts: true }
  | ({ readonly restarts: false; readonly refusal: ComputerUpdateRefusal } & ComputerUpdateSaid);

/** What a computer's page is, whole, to a paired device (`pageListings`). */
export interface ComputerPage {
  /** The build this Matter runs, which a page must be to connect. */
  readonly build: string;
  /** A fingerprint of this page's content: each listed path with the bytes
   * it is served with, so it changes whenever any of them does. Compared
   * for equality only, never ordered. Two computers on the same release may
   * share it, but nothing may assume they do: a build isn't promised byte
   * for byte alike across systems. A phone keeps the page by it. */
  readonly page: string;
  /** The path of each of the page's own files under its origin, as the page
   * asks it, `/` its document. */
  readonly files: readonly string[];
  /** The served byte count and base64url SHA-256, in `files` order. */
  readonly sizes: readonly number[];
  readonly hashes: readonly string[];
}
