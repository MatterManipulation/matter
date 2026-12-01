import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Ref from "effect/Ref";
import type { QuarkIdentity } from "../contract/desk-web.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { InvalidInput } from "../sdk/failures.ts";
import {
  WEB_LIMITS,
  type WebAnswer,
  type WebPermission,
  type WebRequestOfPage,
} from "../sdk/web.ts";
import { liveGuest, type Surface, tell } from "./web-surface.ts";

class WebRequestGone extends matterFailure<WebRequestGone>()("WEB_REQUEST_GONE", {
  message: "That request isn't waiting any more.",
  guidance: "The page moved on, closed, or waited too long: it was refused.",
}) {}

/** What a page asks its quark: a permission, a sign-in, another app. */
export type Asked =
  | { kind: "permission"; permissions: WebPermission[]; site: string }
  | { kind: "sign-in"; url: string; realm: string }
  | { kind: "external-app"; url: string };

/** A request of a page's that waits for its quark's answer. */
interface Waiting {
  readonly request: WebRequestOfPage;
  readonly surface: Surface;
  /** The guest or popup window whose page asked: its navigating or closing ends it. */
  readonly contents: number;
  /** Answers Chromium: undefined refuses. */
  readonly settle: (answer: WebAnswer | undefined) => void;
}

type Pending = Ref.Ref<ReadonlyMap<string, Waiting>>;
type Deadlines = FiberMap.FiberMap<string>;

/** A request no longer waits: refused, and its quark hears so. Its deadline
 * goes with it, unless it is the deadline that ends it. */
const ending = (pending: Pending, deadlines: Deadlines, id: string, byDeadline = false) =>
  Effect.gen(function* () {
    const found = yield* Ref.modify(pending, (all) => {
      const rest = new Map(all);
      rest.delete(id);
      return [all.get(id), rest];
    });
    if (!found) return;
    if (!byDeadline) yield* FiberMap.remove(deadlines, id);
    found.settle(undefined);
    yield* tell(found.surface, { type: "request-ended", id });
  });

/** Holds what a page asks for its quark's answer, refused at once past the
 * page's limit or while it has no page. */
const asking = (
  pending: Pending,
  deadlines: Deadlines,
  surface: Surface,
  contents: number,
  asked: Asked,
  settle: (answer: WebAnswer | undefined) => void,
) =>
  Effect.gen(function* () {
    const waiting = [...(yield* Ref.get(pending)).values()].filter(
      (each) => each.surface === surface,
    );
    if (!liveGuest(yield* Ref.get(surface.state)) || waiting.length >= WEB_LIMITS.requestsWaiting)
      return settle(undefined);
    const id = randomUUID();
    const request: WebRequestOfPage = {
      id,
      handle: surface.handle,
      deadline: (yield* Clock.currentTimeMillis) + WEB_LIMITS.requestMs,
      ...asked,
    };
    yield* Ref.update(pending, (all) =>
      new Map(all).set(id, { request, surface, contents, settle }),
    );
    yield* FiberMap.run(
      deadlines,
      id,
      Effect.andThen(Effect.sleep(WEB_LIMITS.requestMs), ending(pending, deadlines, id, true)),
    );
    yield* tell(surface, { type: "request", request });
  });

/** The quark's answer to its page's request, which must still wait, of its own surface. */
const answering = Effect.fn("WebRequests.answer")(function* (
  pending: Pending,
  deadlines: Deadlines,
  identity: QuarkIdentity,
  id: string,
  answer: WebAnswer,
) {
  const found = (yield* Ref.get(pending)).get(id);
  if (!found || found.surface.run.identity.installation !== identity.installation)
    return yield* new WebRequestGone();
  if (found.request.kind !== answer.kind)
    return yield* new InvalidInput({
      description: `That request takes a ${found.request.kind} answer.`,
    });
  yield* Ref.update(pending, (all) => {
    const rest = new Map(all);
    rest.delete(id);
    return rest;
  });
  yield* FiberMap.remove(deadlines, id);
  found.settle(answer);
});

/** What pages ask their quarks, each held until its quark answers, the page's
 * document changes, its surface closes or `WEB_LIMITS.requestMs` passes on
 * the Clock: then Chromium hears no. Past `WEB_LIMITS.requestsWaiting` a page
 * is refused at once. Built in the scope the deadlines live in. */
export const makeAsks = Effect.gen(function* () {
  const pending: Pending = yield* Ref.make<ReadonlyMap<string, Waiting>>(new Map());
  const deadlines = yield* FiberMap.make<string>();
  /** Ends each request `which` picks. */
  const endWhere = (which: (waiting: Waiting) => boolean) =>
    Effect.gen(function* () {
      for (const [id, each] of yield* Ref.get(pending))
        if (which(each)) yield* ending(pending, deadlines, id);
    });
  return {
    ask: (
      surface: Surface,
      contents: number,
      asked: Asked,
      settle: (answer: WebAnswer | undefined) => void,
    ) => asking(pending, deadlines, surface, contents, asked, settle),
    answer: (identity: QuarkIdentity, id: string, answer: WebAnswer) =>
      answering(pending, deadlines, identity, id, answer),
    /** A surface closed, its guest went or crashed: what it asked ends. */
    endOf: (surface: Surface) => endWhere((each) => each.surface === surface),
    /** A guest's or popup window's page navigated or went: what it asked ends. */
    endOfContents: (contents: number) => endWhere((each) => each.contents === contents),
  };
});

export type Asks = Effect.Success<typeof makeAsks>;
