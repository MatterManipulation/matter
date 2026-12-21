import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type {
  Connector,
  ConnectorAction,
  ConnectorList,
  IntegrationEngine,
  IntegrationSource,
  IntegrationsBridge,
} from "../../contract/integrations.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";

type Page = IntegrationEngine | "codex-plugins" | "claude-plugins";
export const keyOf = (item: Connector) =>
  item.marketplace ? `${item.id}@${item.marketplace}` : item.id;

export type Pending = ConnectorAction["kind"] | "queued";
export type Change =
  | { pending: Pending }
  | { completed: "install" | "uninstall" }
  | { problem: Problem };

interface Snapshot {
  list: ConnectorList;
  checked: number;
  directoryAt?: number;
  /** The available items wait for the person: they stopped the read, or it failed. */
  paused?: "cancelled" | "failed";
  changes?: ReadonlyMap<string, Change>;
  recheck?: IntegrationSource;
  /** The person pressed Refresh: Codex is asked for its directory again. */
  again?: true;
}

// The same bridge can outlive Settings. Keep queued choices with the list
// they came from, even across a tab change or a close and reopen.
function memoryFor(bridge: IntegrationsBridge) {
  const lists = new Map<Page, Snapshot>();
  const listeners = new Set<() => void>();
  const tails = new Map<IntegrationEngine, Promise<void>>();
  const publish = () => {
    for (const listener of listeners) listener();
  };
  function keep(page: Page, next: Snapshot | undefined) {
    if (next) lists.set(page, next);
    else lists.delete(page);
    publish();
  }

  function change(page: Page, item: Connector, action: ConnectorAction, computer: string) {
    const original = lists.get(page);
    const key = keyOf(item);
    const previous = original?.changes?.get(key);
    if (!original || (previous && !("problem" in previous))) return;
    const plugin = action.kind === "install" || action.kind === "uninstall";
    let job: { pending: Pending } = { pending: plugin ? "queued" : action.kind };
    const changes = new Map(original.changes).set(key, job);
    // A removal can put the plugin back in the available list.
    const quick = page === "claude-plugins" || page === "codex-plugins";
    const recheck =
      quick && (action.kind === "uninstall" || original.recheck === page) ? page : first(page);
    keep(page, { ...original, changes, checked: 0, recheck });

    // The engine admits one configuration write at a time. Never use a later
    // selection to reconstruct this request. A disconnect drops waiting jobs.
    const run = async () => {
      const start = lists.get(page);
      if (start?.changes?.get(key) !== job) return;
      // The confirmation closes immediately. Keep progress visible even if
      // the person scrolls away or opens another tab while the engine works.
      const target = `${item.name} on ${computer}`;
      const install = action.kind === "install";
      let notice: string | number | undefined;
      if (plugin) {
        job = { pending: action.kind };
        keep(page, { ...start, changes: new Map(start.changes).set(key, job) });
        notice = toast.loading(`${install ? "Installing" : "Uninstalling"} ${target}…`);
      }
      let failure: Problem | undefined;
      try {
        await bridge.change(action);
      } catch (reason) {
        failure = problemOf(reason);
      }
      const current = lists.get(page);
      if (current?.changes?.get(key) !== job) {
        if (notice !== undefined) toast.dismiss(notice);
        return;
      }
      if (notice !== undefined) {
        if (failure)
          toast.error(`Couldn’t ${action.kind} ${target}`, {
            id: notice,
            description: failure.message,
          });
        else toast.success(`${install ? "Installed" : "Uninstalled"} ${target}`, { id: notice });
      }
      const settled = new Map(current.changes);
      let list = current.list;
      if (failure) settled.set(key, { problem: failure });
      else if (action.kind === "install" || action.kind === "uninstall") {
        settled.set(key, { completed: action.kind });
      } else {
        settled.delete(key);
        const state =
          action.kind === "enable" || action.kind === "enable-app" ? "enabled" : "disabled";
        list = {
          ...list,
          items: list.items.map((row) => (keyOf(row) === key ? { ...row, state } : row)),
        };
      }
      keep(page, { ...current, list, changes: settled });
    };
    const tail = tails.get(action.engine) ?? Promise.resolve();
    tails.set(action.engine, tail.then(run));
  }

  return {
    /** Connectors or plugins, as each engine last showed. */
    kinds: new Map<IntegrationEngine, Page>(),
    get: (page: Page) => lists.get(page),
    keep,
    change,
    clear: () => {
      lists.clear();
      publish();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const saved = new WeakMap<IntegrationsBridge, ReturnType<typeof memoryFor>>();
const FRESH_MS = 5 * 60_000;
const DIRECTORY_MS = 15 * 60_000;
const AGAIN = "codex-directory-again";

const isAvailable = (item: Connector) => item.state === "available";
const sameAccount = (a: ConnectorList, b: ConnectorList) =>
  a.accountEmail === b.accountEmail && a.account === b.account;

/** `next` in the order its items already show, so a refresh moves no row
 * under the person. What is new follows. */
function inPlace(shown: readonly Connector[], next: readonly Connector[]) {
  const left = new Map(next.map((item) => [keyOf(item), item]));
  const kept = shown.flatMap((item) => {
    const now = left.get(keyOf(item));
    left.delete(keyOf(item));
    return now ? [now] : [];
  });
  return [...kept, ...left.values()];
}

function directory(page: Page) {
  if (page === "codex") return "codex-directory";
  if (page === "codex-plugins" || page === "claude-plugins") return page;
}

function first(page: Page): IntegrationSource;
function first(page: Page, snapshot: Snapshot | undefined): IntegrationSource | undefined;
function first(page: Page, snapshot?: Snapshot): IntegrationSource | undefined {
  if (snapshot && Date.now() - snapshot.checked < FRESH_MS) {
    if (snapshot.directoryAt || snapshot.paused || snapshot.list.missing || snapshot.list.signedOut)
      return;
    return directory(page);
  }
  if (page === "codex-plugins" || page === "claude-plugins") return `${page}-installed`;
  return page;
}

// The small installed check is useful on its own. A plugin reported only
// there must stay visible when the much larger marketplace arrives.
function snapshotOf(
  page: Page,
  source: IntegrationSource,
  list: ConnectorList,
  old?: Snapshot,
): Snapshot {
  const checked = Date.now();
  const quick = source === "codex" || source.endsWith("-installed");
  if (list.signedOut || list.missing) return { list, checked };
  // Codex's directory says what could be added, never what is connected.
  if (page === "codex" && source !== page && old) {
    const current = old.list.items.filter((item) => !isAvailable(item));
    const ids = new Set(current.map(keyOf));
    const { stale, ...directory } = list;
    return {
      list: {
        ...directory,
        items: [
          ...current,
          ...inPlace(
            old.list.items.filter(isAvailable),
            list.items.filter((item) => !ids.has(keyOf(item))),
          ),
        ],
      },
      checked: old.checked,
      // A stale one is shown while Codex is asked again.
      ...(stale ? {} : { directoryAt: checked }),
    };
  }
  if (page === "codex-plugins" && source === page && old) {
    const removed = (item: Connector) => {
      const change = old.changes?.get(keyOf(item));
      return !!change && "completed" in change && change.completed === "uninstall";
    };
    const installed = old.list.items.filter((item) => !isAvailable(item) && !removed(item));
    const known = new Set(installed.map(keyOf));
    return {
      list: {
        ...list,
        items: [...installed, ...list.items.filter((item) => !known.has(keyOf(item)))],
      },
      checked,
      directoryAt: checked,
    };
  }
  if (!quick) return { list, checked, directoryAt: checked };
  if (
    !old ||
    (page === "codex" ? !list.accountEmail || !sameAccount(list, old.list) : !old.directoryAt)
  )
    return { list, checked };
  const ids = new Set(list.items.map(keyOf));
  const available = old.list.items.filter((item) => isAvailable(item) && !ids.has(keyOf(item)));
  return {
    list: { ...list, items: [...list.items, ...available] },
    checked,
    ...(old.directoryAt && checked - old.directoryAt < DIRECTORY_MS
      ? { directoryAt: old.directoryAt }
      : {}),
  };
}

export function useIntegrationLists(
  bridge: IntegrationsBridge,
  computer: string,
  engine: IntegrationEngine,
  shown: boolean,
  away: boolean,
  reset: () => void,
) {
  const memory = saved.get(bridge) ?? memoryFor(bridge);
  if (!saved.has(bridge)) saved.set(bridge, memory);
  const [page, setPage] = useState(memory.kinds.get(engine) ?? engine);
  const snapshot = useSyncExternalStore(memory.subscribe, () => memory.get(page));
  const list = snapshot?.list;
  const [requested, setRead] = useState(() => first(page, snapshot));
  const [problem, setProblem] = useState<Problem>();
  const busy =
    snapshot?.changes && [...snapshot.changes.values()].some((change) => "pending" in change);
  const read = busy ? undefined : (snapshot?.recheck ?? requested);
  const catalog = directory(page);
  const readingDirectory =
    !!list && !!read && (read === catalog || read === AGAIN) && !snapshot?.recheck;
  const hasDirectory = !!list?.items.some(isAvailable);

  function select(target: Page) {
    if (page === target) return;
    reset();
    setProblem(undefined);
    memory.kinds.set(engine, target);
    setPage(target);
    setRead(first(target, memory.get(target)));
  }

  function invalidate() {
    if (snapshot) memory.keep(page, { ...snapshot, checked: 0 });
  }
  const receive = useEffectEvent((source: IntegrationSource, result: ConnectorList) => {
    const same = list && sameAccount(list, result) && !result.missing && !result.signedOut;
    if (list && !same) reset();
    if (page === "codex" && source !== page && !same && !result.signedOut && !result.missing) {
      // The account changed between the two reads. Start over with the new one.
      memory.keep(page, undefined);
      setRead(page);
      return;
    }
    const next = snapshotOf(page, source, result, snapshot);
    // Keep rows under the pointer until the engine has finished the batch.
    const active = (item: Connector) => item.state === "ready" || item.state === "enabled";
    next.list = {
      ...next.list,
      items: next.list.items.toSorted((a, b) => Number(active(b)) - Number(active(a))),
    };
    // Keep an error through our own follow-up read. A fresh check by the
    // person replaces the error with the engine's current answer.
    if (same && snapshot?.changes?.size && (snapshot.recheck || readingDirectory)) {
      const failures = new Map([...snapshot.changes].filter(([, change]) => "problem" in change));
      if (failures.size) next.changes = failures;
    }
    memory.keep(page, next);
    if (result.signedOut || result.missing) setRead(undefined);
    else if (result.stale || (source === page && snapshot?.again)) setRead(AGAIN);
    else setRead(source === AGAIN || source === catalog || next.directoryAt ? undefined : catalog);
  });
  // Leaving the page interrupts an in-flight read. An explicit Cancel or
  // a failed directory read waits for a retry instead of restarting on return.
  function pause(paused: "cancelled" | "failed") {
    if (readingDirectory && snapshot) memory.keep(page, { ...snapshot, paused });
    setRead(undefined);
  }
  const fail = useEffectEvent((reason: unknown) => {
    // The list says this one itself, where the available items would be.
    if (readingDirectory) return pause("failed");
    if (snapshot?.recheck) {
      const { recheck: _, ...last } = snapshot;
      memory.keep(page, last);
    } else memory.keep(page, undefined);
    setRead(undefined);
    setProblem(problemOf(reason));
  });
  const clear = useEffectEvent(reset);
  useEffect(() => {
    if (away) {
      clear();
      setProblem(undefined);
      memory.clear();
      setRead(first(page));
      return;
    }
    if (!read || !shown) return;
    const changes = memory.get(page)?.changes;
    const controller = new AbortController();
    const { signal } = controller;
    setProblem(undefined);
    bridge.list(read, signal).then(
      (result) => {
        if (!signal.aborted && memory.get(page)?.changes === changes) receive(read, result);
      },
      (reason) => {
        if (!signal.aborted && memory.get(page)?.changes === changes) fail(reason);
      },
    );
    return () => controller.abort();
  }, [bridge, shown, away, page, read, memory, snapshot?.changes]);
  return {
    page,
    select,
    list,
    read,
    saving: !!busy,
    /** `again`, from the Refresh button, also asks Codex for its slow
     * directory. A check on return or after a change leaves that be. */
    refresh: (again: boolean) => {
      if (snapshot && again && page === "codex") memory.keep(page, { ...snapshot, again });
      // A manual plugin check also retries marketplaces that failed or changed.
      // Automatic checks after a switch still reuse the available rows.
      if (snapshot && (page === "codex-plugins" || page === "claude-plugins")) {
        const { directoryAt: _, ...installed } = snapshot;
        memory.keep(page, installed);
      }
      setRead(first(page));
    },
    changes: snapshot?.changes,
    /** When the engine last answered for this page. */
    checked: snapshot?.checked ?? 0,
    change: (item: Connector, action: ConnectorAction) => {
      if (away) return;
      setProblem(undefined);
      memory.change(page, item, action, computer);
    },
    invalidate,
    problem,
    setProblem,
    cancel: () => pause("cancelled"),
    directoryFailed: snapshot?.paused === "failed" || !!list?.directoryUnavailable,
    loadingDirectory: readingDirectory && !hasDirectory,
    hasDirectory,
    partial: !!catalog && !snapshot?.directoryAt && !hasDirectory,
    resume: () => setRead(page === "codex" && hasDirectory ? AGAIN : catalog),
  };
}
