import { useContext, useMemo, useSyncExternalStore } from "react";
import type { AgentControlResult, AgentControlsBridge } from "../../sdk/agent-controls.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import type { ScheduleDraft, ScheduleView } from "../../sdk/schedules.ts";
import { ConversationHostContext } from "./host.ts";

export type SchedulesShown =
  | { status: "loading" }
  /** `unsaved`: Matter can't save the schedules now. */
  | { status: "ready"; schedules: readonly ScheduleView[]; unsaved?: true }
  | { status: "failed"; problem: Problem };

const unavailable: Problem = {
  code: "AGENT_BRIDGE_UNAVAILABLE",
  message: "Matter's schedules are unavailable.",
  guidance: "Open this conversation in Matter.",
};

/** The agents whose schedules a part shows: those of the computer its
 * conversation host is for (`ConversationHost.connection`); none outside
 * Matter's page. */
const useSchedulesAgent = (): AgentControlsBridge | undefined =>
  useContext(ConversationHostContext)?.connection.agent;

/** Every conversation's schedules, read from Matter while anything shows
 * them: a snapshot, and each change main pushes after it. */
class ScheduleBook {
  constructor(private readonly bridge: AgentControlsBridge | undefined) {}
  private shown: SchedulesShown = { status: "loading" };
  private listeners = new Set<() => void>();
  private disconnect: (() => void) | undefined;

  get = () => this.shown;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.disconnect = this.connect();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      this.disconnect?.();
      this.disconnect = undefined;
      this.shown = { status: "loading" };
    };
  };

  private connect() {
    const { bridge } = this;
    if (!bridge) {
      this.publish({ status: "failed", problem: unavailable });
      return undefined;
    }
    let live = true;
    let pushed = false;
    const stop = bridge.schedules.subscribe((book) => {
      pushed = true;
      this.publish({ status: "ready", ...book });
    });
    void bridge.schedules.snapshot().then(
      (book) => {
        if (live && !pushed) this.publish({ status: "ready", ...book });
      },
      (error: unknown) => {
        if (live && !pushed) this.publish({ status: "failed", problem: problemOf(error) });
      },
    );
    return () => {
      live = false;
      stop();
    };
  }

  private publish(next: SchedulesShown) {
    this.shown = next;
    for (const listener of [...this.listeners]) listener();
  }
}
/** Each computer's agents' book, one for the page's life; one for no agents. */
const books = new WeakMap<AgentControlsBridge, ScheduleBook>();
const NO_BOOK = new ScheduleBook(undefined);
const bookOf = (bridge: AgentControlsBridge | undefined): ScheduleBook => {
  if (!bridge) return NO_BOOK;
  const known = books.get(bridge);
  if (known) return known;
  const made = new ScheduleBook(bridge);
  books.set(bridge, made);
  return made;
};
const quiet = () => () => {};
const LOADING: SchedulesShown = { status: "loading" };
const nothing = () => LOADING;

/** Every conversation's schedules on the computer of the part's
 * conversation host, as its Matter last said. */
export const useScheduleBook = (): SchedulesShown => {
  const book = bookOf(useSchedulesAgent());
  return useSyncExternalStore(book.subscribe, book.get);
};

/** The schedules of the conversation `owner` names, as its computer's
 * Matter last said; none read without one. */
export function useSchedules(owner: ConversationAddress | undefined): SchedulesShown {
  const book = bookOf(useSchedulesAgent());
  const shown = useSyncExternalStore(owner ? book.subscribe : quiet, owner ? book.get : nothing);
  const whose = owner && JSON.stringify(owner);
  return useMemo(
    () =>
      shown.status === "ready" && whose
        ? {
            ...shown,
            schedules: shown.schedules.filter(
              (each) => JSON.stringify(each.conversation) === whose,
            ),
          }
        : shown,
    [shown, whose],
  );
}

/** The person's changes to schedules, through the agents of the part's
 * conversation host: the schedule's own computer's. */
export function useScheduleChanges() {
  const bridge = useSchedulesAgent();
  return useMemo(
    () => ({
      add: (owner: ConversationAddress, draft: ScheduleDraft) =>
        ask(bridge, (agents) => agents.schedules.add(owner, draft)),
      update: (id: string, draft: ScheduleDraft) =>
        ask(bridge, (agents) => agents.schedules.update(id, draft)),
      remove: (id: string) => ask(bridge, (agents) => agents.schedules.remove(id)),
      runNow: (id: string) => ask(bridge, (agents) => agents.schedules.runNow(id)),
    }),
    [bridge],
  );
}
async function ask(
  bridge: AgentControlsBridge | undefined,
  request: (bridge: AgentControlsBridge) => Promise<AgentControlResult>,
): Promise<AgentControlResult> {
  if (!bridge) return { ok: false, problem: unavailable };
  try {
    return await request(bridge);
  } catch (error) {
    return { ok: false, problem: problemOf(error) };
  }
}
