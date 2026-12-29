import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";
import { type Answers, declared } from "../door/dispatch.ts";
import { matterConversation, workshopOf } from "../home/conversation-files.ts";
import { helperFiles, loadHelper } from "../home/helpers.ts";
import { Home } from "../home/home.ts";
import type { HomeFiles } from "../home/home-files.ts";
import { loadTree } from "../home/linked-trees.ts";
import { agentFiles, loadRecord } from "../home/quark-agents.ts";
import { sideFiles } from "../home/sides.ts";
import { toolImagePath } from "../home/tool-images.ts";
import { WORKSHOP_OWN } from "../installer/workshop.ts";
import type { ProcessLedger } from "../owned-process.ts";
import { Router } from "../quark-host/router.ts";
import type { FolderFound } from "../sdk/agent-controls.ts";
import { isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import {
  type ConversationAddress,
  type ParentConversation,
  targetKey,
} from "../sdk/conversations.ts";
import { problemOf } from "../sdk/errors.ts";
import { Agent } from "./agent.ts";
import { readAnswerImage, readImageFile } from "./answer-images.ts";
import { OpenDesk } from "./desks.ts";
import { type FolderListing, matchListing, readFolder } from "./folder-entries.ts";
import { insideFolder } from "./inside-folder.ts";

class ConversationGone extends matterFailure<ConversationGone>()("AGENT_GONE", {
  message: "This conversation is gone.",
  guidance: "Open it again.",
}) {}
class FileNotOpened extends matterFailure<FileNotOpened>()("FILE_NOT_OPENED", {
  fields: { report: Schema.String },
  message: "That file couldn't be opened",
}) {}

/** Where a parent conversation keeps its files, and the folder its agent
 * works in: Matter's agent's, or that life of a quark's agent. None for one
 * that's gone. */
const parentPlacesOf = (owner: ParentConversation) =>
  Effect.gen(function* () {
    const { path: home } = yield* Home;
    if (owner.kind === "matter")
      return { files: matterConversation(home).folder, works: workshopOf(home) };
    const recorded = yield* loadRecord(home, owner.installation, owner.key);
    // That life of a quark's agent alone: one made again under its key is another.
    return recorded?.id === owner.record
      ? {
          files: agentFiles(home, owner.installation, owner.key).folder,
          works: recorded.descriptor.folder,
        }
      : undefined;
  });

/** Where a conversation keeps its files, and the folder its agent works in,
 * from its address alone: that life of a quark's agent, a side question open
 * now, a helper of a parent that is. None for one that's gone. */
const placesOf = (owner: ConversationAddress) =>
  Effect.gen(function* () {
    const { path: home } = yield* Home;
    switch (owner.kind) {
      case "matter":
      case "quark":
        return yield* parentPlacesOf(owner);
      // It works where the conversation it was asked from did then.
      case "side": {
        const works = yield* (yield* Agent).sideFolder(owner);
        return works === undefined
          ? undefined
          : { files: sideFiles(home, owner.side).folder, works };
      }
      // It works in the copy its record names, else in its parent's folder;
      // its files are under its parent's.
      case "helper": {
        // A tree another computer started works where it asked, else where
        // this computer's Matter conversation works.
        if (owner.parent.kind === "computer") {
          const tree = yield* loadTree(home, owner.parent).pipe(
            Effect.orElseSucceed(() => undefined),
          );
          return (
            tree && {
              files: helperFiles(home, owner).folder,
              works: tree.origin.folder ?? workshopOf(home),
            }
          );
        }
        const parent = yield* parentPlacesOf(owner.parent);
        if (!parent) return undefined;
        const copy = (yield* loadHelper(home, owner))?.copy;
        return { files: helperFiles(home, owner).folder, works: copy?.folder ?? parent.works };
      }
    }
  });

/** The folder a conversation's agent works in; a conversation that is gone
 * has none, and nothing stands in for it. */
const folderOf = (owner: ConversationAddress) =>
  Effect.flatMap(placesOf(owner), (places) =>
    places ? Effect.succeed(places.works) : Effect.fail(new ConversationGone()),
  );

/** A file opened in the person's app for it, or why it wasn't. */
const opened = (path: string) =>
  Effect.flatMap(
    OpenDesk.use((desk) => desk.file(path)),
    (problem) => (problem ? Effect.fail(new FileNotOpened({ report: problem })) : Effect.void),
  );

/** Kept folder listings for `@` searches, one per folder path, dropped after
 * 10 s of disuse. One that failed or was too large or slow to read isn't kept:
 * the next key reads again, as a slow disk's second read may finish in time. */
export const makeFolderListings = (workshop: string) =>
  Effect.gen(function* () {
    const listings: RcMap.RcMap<
      string,
      FolderListing,
      Effect.Error<ReturnType<typeof readFolder>>
    > = yield* RcMap.make({
      lookup: (folder: string) =>
        readFolder(folder, {
          leaveOut: folder === workshop ? Object.values(WORKSHOP_OWN) : [],
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit) || exit.value.tooLarge
              ? RcMap.invalidate(listings, folder)
              : Effect.void,
          ),
        ),
      idleTimeToLive: "10 seconds",
    });
    return listings;
  });

/**
 * What a window reaches by a conversation's address alone: its pictures, the
 * files of the folder its agent works in, and Run in that folder. Main reads
 * the folder from the address, here and nowhere else, so a window never names
 * one, and a conversation that is gone has none.
 */
export function registerConversationIpc(
  answer: Answers<Home | HomeFiles | Agent | Router | ProcessLedger | OpenDesk>["answer"],
  listings: Effect.Success<ReturnType<typeof makeFolderListings>>,
) {
  answer("matter.readImage", (request) =>
    Effect.gen(function* () {
      const places = request.owner
        ? yield* placesOf(request.owner).pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
      // A call's picture is the copy kept in its conversation's own folder;
      // an answer's relative path is read from the folder its agent works in.
      if ("image" in request)
        return places
          ? yield* readImageFile(toolImagePath(places.files, request.image))
          : undefined;
      return yield* readAnswerImage({ src: request.src, folder: places?.works }, process.platform);
    }),
  );
  // Run on a shell code block: the block's code, in its conversation's folder.
  answer("matter.runShell", (code, owner) =>
    declared(
      Effect.flatMap(folderOf(owner), (folder) =>
        Router.use((router) => router.runShell(code, folder)),
      ),
    ),
  );
  // Only a path inside the conversation's own folder opens.
  answer("matterAgent.files.open", (owner, path) =>
    folderOf(owner).pipe(
      Effect.flatMap((folder) =>
        // It throws only its coded refusals: anything else is Matter's bug.
        Effect.sync(() => insideFolder(folder, path)).pipe(
          Effect.catchDefect((error) =>
            isCodedFailure(error) ? Effect.fail(error) : Effect.die(error),
          ),
        ),
      ),
      Effect.flatMap(opened),
      Effect.as({ ok: true as const }),
      Effect.catch((error) => Effect.succeed({ ok: false as const, problem: problemOf(error) })),
    ),
  );
  // What `@` finds in a conversation's box: under its agent's own folder
  // alone, and in Matter's workshop the person's own things, not Matter's.
  // One search fiber per conversation, sharing a kept listing per folder:
  // an empty query (`@` just typed) invalidates and reads fresh; later
  // keystrokes reuse the in-flight or kept listing. A superseded or dropped
  // search ends its wait without cancelling an in-flight read, which stays
  // bounded by `SEARCH_BOUND` (2 s) and the 10 s idle time.
  const searching = new Map<string, Fiber.Fiber<FolderFound, unknown>>();
  answer("matterAgent.files.find", (owner, query) =>
    Effect.scoped(
      Effect.gen(function* () {
        const key = targetKey(owner);
        const before = searching.get(key);
        if (before) yield* Fiber.interrupt(before);
        const search = yield* Effect.forkScoped(
          Effect.scoped(
            folderOf(owner).pipe(
              Effect.flatMap((folder) =>
                (query === "" ? RcMap.invalidate(listings, folder) : Effect.void).pipe(
                  Effect.andThen(RcMap.get(listings, folder)),
                  Effect.map((listing) => matchListing(listing, query)),
                ),
              ),
            ),
          ),
        );
        searching.set(key, search);
        const exit = yield* Fiber.await(search).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (searching.get(key) === search) searching.delete(key);
            }),
          ),
        );
        if (Exit.isSuccess(exit)) return exit.value;
        if (Exit.hasInterrupts(exit))
          return { ok: false as const, problem: { message: "A newer search took its place." } };
        return { ok: false as const, problem: problemOf(Cause.squash(exit.cause)) };
      }),
    ),
  );
}
