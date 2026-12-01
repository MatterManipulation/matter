// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx

import type { RefObject } from "react";
import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { went } from "./entry-facts.ts";
import type { Row } from "./flow-types.ts";
import type { ConversationActivity } from "./Transcript.tsx";
import type { JournalMessage } from "./types.ts";

export function useSentMessagePlace({
  scroller,
  rows,
  queued,
  messages,
  sent,
  active,
  following,
  setFollowing,
  leap,
  sending,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  rows: readonly Row[];
  queued: readonly JournalMessage[];
  messages: readonly JournalMessage[];
  sent: number;
  active: ConversationActivity | undefined;
  following: RefObject<boolean>;
  setFollowing(now: boolean): void;
  leap: RefObject<boolean>;
  sending: RefObject<boolean>;
}) {
  /** The person's message just sent here, which the room lets reach its place
   * until the answer under it reaches the window's bottom. */
  const pinned = useRef<string>(undefined);
  /** The person's messages already drawn. */
  const drawnMine = useRef<Set<string> | undefined>(undefined);
  /** Sends from this conversation's box whose message hasn't appeared yet. */
  const awaited = useRef({ seen: sent, waiting: 0 });
  /** The person's messages seen waiting while their agent's turn ran, until each leaves the queue. */
  const waited = useRef(new Set<string>());
  // Follows the end while the person is there. A message they send moves to
  // its place, with room under it, and the answer grows below it until it
  // reaches the window's bottom, then the end is followed again. Where they scrolled to
  // themselves holds still, also as earlier rows are drawn above it.
  const receiveMessages = useEffectEvent(() => {
    const element = scroller.current;
    if (!element) return;
    // The person's messages drawn, in rows or waiting at the end.
    const mine = [
      ...rows.flatMap((row) => (row.kind === "user" && !row.entry.remote ? [row.entry] : [])),
      ...queued.filter((message) => message.from.kind === "person" && !message.remote),
    ];
    if (drawnMine.current === undefined) drawnMine.current = new Set(mine.map(({ id }) => id));
    const fresh = mine.filter(({ id }) => !drawnMine.current?.has(id));
    for (const { id } of mine) drawnMine.current.add(id);
    if (sent !== awaited.current.seen) {
      awaited.current.waiting += Math.max(0, sent - awaited.current.seen);
      awaited.current.seen = sent;
    }
    // Each of the person's messages as it is now: one that went no longer
    // waits, though its waiting record may come with it for a moment.
    const theirs = new Map<string, JournalMessage>();
    for (const entry of messages)
      if (entry.from.kind === "person" && !entry.remote)
        if (entry.delivery.state !== "queued" || !theirs.has(entry.id)) theirs.set(entry.id, entry);
    let fromQueue: string | undefined;
    for (const [id, message] of theirs)
      if (message.delivery.state === "queued") {
        if (active) waited.current.add(id);
      } else if (waited.current.delete(id) && went(message.delivery) && !message.delivery.steered)
        fromQueue = id;
    // A message sent here moves to its place as soon as it is drawn, on its way
    // or waiting, the first of the person's to come after the send: one from
    // elsewhere arrives quietly. One waiting for a turn that runs gives the
    // view back to that turn's answer, and moves to its place when it goes by
    // itself, unless the person has scrolled up to read by then. One removed
    // or refused never does.
    const sentHere = fresh
      .filter(({ delivery }) => went(delivery) || delivery.state === "queued")
      .slice(0, awaited.current.waiting)
      .at(-1)?.id;
    if (fresh.length) awaited.current.waiting = Math.max(0, awaited.current.waiting - fresh.length);
    const just = fromQueue ? (following.current ? fromQueue : undefined) : sentHere;
    if (just) {
      pinned.current = just;
      setFollowing(true);
      leap.current = false;
      sending.current = true;
    }
    if (pinned.current !== undefined && waited.current.has(pinned.current))
      pinned.current = undefined;
  });
  useLayoutEffect(() => {
    receiveMessages();
  }, [messages, sent, active?.turn]);

  return { pinned };
}
