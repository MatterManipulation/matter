import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { AgentRequest } from "../agent/bridge.ts";
import { ENGINE_IDS, ENGINES } from "../agent/engines.ts";
import type { AgentView } from "../agent/view.ts";
import type { PageBridge } from "../contract/channels.ts";
import { unpressed } from "../contract/computers.ts";
import { checkWords, FEED_STALE } from "../contract/update-words.ts";
import { compareVersions } from "../sdk/date-version.ts";
import type {
  DesktopBridge,
  InstalledQuarkSummary,
  QuarkReview,
  QuarksSnapshot,
} from "../sdk/desktop.ts";
import { problemOf } from "../sdk/errors.ts";
import type { UpdateReady, UpdatesView } from "../sdk/updates.ts";
import { type Device, updatesOf } from "./bridges.ts";
import type { Connection } from "./connections.ts";
import { agentAnsweredAtom, agentViewOfAtom } from "./shell/agent.ts";
import { recordsAtom } from "./shell/computers.ts";
import { quarkChangesAtom, updatesAtom } from "./shell/facts.ts";
import { connectionsAtom } from "./shell/registry.tsx";

/** The quarks with an update waiting, a changed quark's original's too: one
 * on its way has none to take. */
export const waitingUpdates = (quarks: QuarksSnapshot): InstalledQuarkSummary[] =>
  quarks.installed.filter(
    (quark) =>
      (quark.update || quark.upstreamUpdate) &&
      !quarks.building.some((build) => build.quark === quark.id),
  );

/** How many wait, as the mark's menu and Settings → Quarks say it. */
export const updatesLine = (count: number) =>
  count === 1 ? "1 quark update" : `${count} quark updates`;

/** The version change, or that the code changed when the version stayed. */
function changeOf({ changes, current, quark }: QuarkReview) {
  if (changes && changes.version.from !== changes.version.to)
    return `${changes.version.from} → ${changes.version.to}`;
  return current?.source.kind === "git" ? "New changes" : quark.version;
}

type Registry = AtomRegistry.AtomRegistry;
type EngineRequest = Extract<AgentRequest, { type: "update-engine" }>;
type Action =
  | { kind: "engine"; request: EngineRequest }
  | { kind: "quark"; installation: string; review: QuarkReview }
  | { kind: "matter"; ready: UpdateReady; from: string; working: number }
  | {
      kind: "manual";
      download?: true;
      about?: true;
      needsMatter?: true;
      changed?: InstalledQuarkSummary;
    };

export interface Item {
  key: string;
  title: string;
  version?: string;
  note?: string;
  action: Action;
}

export interface Group {
  id: string;
  name: string;
  here: boolean;
  connection?: Connection;
  items: Item[];
  problems: string[];
}

const manual = (key: string, title: string, note: string): Item => ({
  key,
  title,
  note,
  action: { kind: "manual" },
});
const manager = { native: "", brew: "Homebrew", npm: "npm" };

function programs(view: AgentView | null): Item[] {
  const items: Item[] = [];
  for (const engine of ENGINE_IDS) {
    const row = view?.engines[engine];
    if (row?.program.by !== "person") continue;
    const {
      release,
      program: { path, version },
      update,
    } = row;
    const title = ENGINES[engine].title;
    const key = `engine/${engine}`;
    const { latest, by } = release ?? {};
    if (update?.state === "running") items.push(manual(key, title, "Updating…"));
    else if (latest && by) {
      const request: EngineRequest = {
        type: "update-engine",
        engine,
        program: { path, version, latest, by },
      };
      items.push({
        key,
        title,
        version: `${version} → ${latest}`,
        note: manager[by],
        action: { kind: "engine", request },
      });
    } else if (latest)
      items.push({
        ...manual(
          key,
          title,
          engine === "antigravity"
            ? "Antigravity updates itself."
            : "Update it the way you installed it.",
        ),
        version: `${version} → ${latest}`,
      });
  }
  return items;
}

const downloadNeeded = (view: UpdatesView) =>
  view.status.kind === "freshDownload" || view.status.kind === "outOfReach" || view.feedStale;

export const updateCountAtom = Atom.readable((get) => {
  const held = get(connectionsAtom);
  let count = 0;
  for (const {
    computer: { id },
    state,
  } of held.all) {
    if (state.kind !== "live") continue;
    const view = get(updatesAtom(id));
    const quarks = get(quarkChangesAtom(id));
    if (view && (view.ready || downloadNeeded(view) || view.status.kind === "noSpace")) count++;
    if (quarks) count += waitingUpdates(quarks).length;
    const agent = get(agentViewOfAtom(id));
    if (agent)
      for (const row of Object.values(agent.engines))
        if (row.release?.latest || row.update?.state === "running") count++;
  }
  for (const record of get(recordsAtom)) {
    if (
      record.behind?.older === "there" &&
      record.behind.press.kind === "ready" &&
      !record.computer.off
    )
      count++;
  }
  return count;
});

export const updatesLabel = (count: number) => (count === 1 ? "1 update" : `${count} updates`);

/** How many reviews one computer prepares at once. A few: they share its
 * connection, and each download must end within the installer's deadline. */
const REVIEWS_AT_ONCE = 4;

async function reviewQuarks(
  group: Group,
  bridge: DesktopBridge,
  snapshot: QuarksSnapshot,
  signal: AbortSignal,
) {
  const { items, problems } = group;
  if (snapshot.problem) problems.push(snapshot.problem);
  for (const q of snapshot.installed) {
    const key = `quark/${q.id}`;
    if (q.updateNeedsNewerMatter)
      items.push({
        key,
        title: q.title,
        note: "Update Matter first, then review this update.",
        action: { kind: "manual", needsMatter: true },
      });
    else if (q.updateProblem) problems.push(`${q.title} · ${q.updateProblem.message}`);
  }
  const waiting = waitingUpdates(snapshot);
  const kitReady = !snapshot.kit || snapshot.kit.status === "ready";
  // Every review prepared reaches `items` or is discarded below, one that
  // comes after the sheet closed too: closing only starts no more.
  const results = await Effect.runPromise(
    Effect.forEach(
      waiting,
      (q) =>
        Effect.promise(async () =>
          signal.aborted || q.upstreamUpdate || !kitReady
            ? undefined
            : bridge.quarks
                .prepareUpdate(q.id)
                .catch((cause: unknown) => ({ ok: false as const, problem: problemOf(cause) })),
        ),
      { concurrency: REVIEWS_AT_ONCE },
    ),
  );
  for (const [index, q] of waiting.entries()) {
    const key = `quark/${q.id}`;
    if (q.upstreamUpdate) {
      items.push({
        key,
        title: q.title,
        note: "Your version",
        action: { kind: "manual", changed: q },
      });
      continue;
    }
    if (snapshot.kit && snapshot.kit.status !== "ready") {
      items.push(
        manual(
          key,
          q.title,
          snapshot.kit.status === "failed"
            ? snapshot.kit.problem.message
            : "Preparing tools. Check again in a moment.",
        ),
      );
      continue;
    }
    const result = results[index];
    if (!result) continue;
    if (!result.ok) {
      problems.push(`${q.title} · ${result.problem.message}`);
      continue;
    }
    const { review } = result;
    if (review.kind !== "update" || review.quark.id !== q.id || review.taken) {
      problems.push(
        `${q.title} · ${review.taken?.message ?? "Review the replacement in Settings → Quarks."}`,
      );
      await bridge.quarks.discard(review.id).catch((cause: unknown) => {
        problems.push(problemOf(cause).message);
      });
      continue;
    }
    items.push({
      key,
      title: q.title,
      version: changeOf(review),
      action: { kind: "quark", installation: q.installation, review },
    });
  }
}

async function current<T>(read: () => Promise<T>, group: Group) {
  try {
    return await read();
  } catch (cause) {
    group.problems.push(problemOf(cause).message);
    return undefined;
  }
}

async function inspect(
  group: Group,
  device: Device,
  view: UpdatesView | undefined,
  local: UpdatesView | undefined,
) {
  const { connection, items, problems, here, id } = group;
  const target = local?.ready?.how === "restart" ? local.ready.version : local?.version;
  const roster = device.computers;
  const matter = (ready: UpdateReady, from: string, working: number) => {
    items.push({
      key: "matter",
      title: "Matter",
      version: ready.version,
      note:
        ready.how === "install"
          ? "Closes Matter and opens the installer."
          : !connection
            ? "Restarts immediately, even if agents are working."
            : undefined,
      action: { kind: "matter", ready, from, working },
    });
  };
  if (here && view?.ready && roster.kind === "link") {
    matter(view.ready, view.version, 0);
  } else if (
    !here &&
    roster.kind === "link" &&
    target &&
    local?.status.kind !== "off" &&
    (!view || compareVersions(view.version, target) < 0)
  ) {
    const read = await current(() => roster.pressFor(id, target), group);
    if (read?.kind === "press") {
      if (read.press.kind === "ready" && read.from)
        matter({ version: target, how: "restart" }, read.from, read.press.working);
      else if (read.press.kind !== "ready")
        items.push(manual("matter", "Matter", unpressed(read.press.kind, target)));
    }
  }
  if (view) {
    if (view.ready && !items.length) {
      const about = roster.kind !== "link" && view.ready.how === "restart";
      items.push({
        ...manual(
          "matter",
          `Matter ${view.ready.version}`,
          about ? "Restart it in Settings → About." : "Update on that computer.",
        ),
        ...(about ? { action: { kind: "manual", about } } : {}),
      });
    }
    if (downloadNeeded(view))
      items.push({
        key: "download",
        title: "Matter",
        note: view.feedStale ? FEED_STALE : (checkWords(view.status) ?? ""),
        action: { kind: "manual", download: true },
      });
    else if (view.status.kind === "failed" || view.status.kind === "noSpace")
      problems.push(checkWords(view.status) ?? "");
    else if (view.status.kind === "unpacking" || view.status.kind === "downloading")
      items.push(manual("downloading", "Matter", checkWords(view.status) ?? ""));
  }
}

/** Check all three sources together. Opening the sheet normally just reads
 * the facts the mark is already showing, including on a remote computer. */
async function readComputer({ connection, id }: Group, registry: Registry, check: boolean) {
  if (!connection) return;
  const { matter: bridge, agent } = connection;
  if (check) return updatesOf(bridge).check();
  const [matter, quarks, programs] = await Promise.all([
    registry.get(updatesAtom(id)) ?? bridge.updates.snapshot(),
    registry.get(quarkChangesAtom(id)) ?? bridge.quarks.snapshot(),
    registry.get(agentAnsweredAtom(id)) ? registry.get(agentViewOfAtom(id)) : agent?.view(),
  ]);
  return { matter, quarks, agent: programs ?? null };
}

/** One read per press. The sheet owns the copies until submission or close.
 * A late review still belongs to the read it started with. */
export type PickUpdates = "all" | "check" | { computer: string; ids: readonly string[] };
export async function readPlan(
  registry: Registry,
  device: Device,
  pick: PickUpdates,
  signal: AbortSignal,
) {
  const check = pick === "check";
  const { here, all } = registry.get(connectionsAtom);
  const groups: Group[] = all
    .filter((c) => c === here || c.state.kind === "live")
    .map((c) => ({
      id: c.computer.id,
      name: c.computer.name,
      connection: c,
      here: c === here,
      items: [],
      problems: [],
    }));
  if (typeof pick === "object") {
    const group = groups.find((g) => g.id === pick.computer);
    const bridge = group?.connection?.matter;
    if (!group || !bridge) return [];
    await current(async () => {
      const snapshot = await bridge.quarks.snapshot();
      await reviewQuarks(
        group,
        bridge,
        { ...snapshot, installed: snapshot.installed.filter((q) => pick.ids.includes(q.id)) },
        signal,
      );
    }, group);
    return [group];
  }
  for (const { computer, behind } of registry.get(recordsAtom)) {
    if (computer.off || behind?.older !== "there" || groups.some((g) => g.id === computer.id))
      continue;
    groups.push({
      id: computer.id,
      name: computer.name,
      here: false,
      items: [],
      problems: ["Connect after restarting to check quarks and agent programs."],
    });
  }
  const reads = groups.map((group) => current(() => readComputer(group, registry, check), group));
  const local = here ? (await reads[0])?.matter : undefined;
  await Promise.all(
    groups.map((group, index) =>
      current(async () => {
        const snapshot = await reads[index];
        if (signal.aborted) return;
        await inspect(group, device, snapshot?.matter, local);
        if (!snapshot || !group.connection) return;
        const { agent, quarks, problem } = snapshot;
        if (problem) group.problems.push(problem);
        if (agent) {
          group.items.push(...programs(agent));
          for (const row of Object.values(agent.engines))
            if (row.release?.problem) group.problems.push(row.release.problem);
        }
        await reviewQuarks(group, group.connection.matter, quarks, signal);
      }, group),
    ),
  );
  return groups;
}

export function discardReviews(groups: Group[], failed: (why: string) => void) {
  for (const { connection, items } of groups)
    for (const { action } of items) {
      if (action.kind === "quark")
        void connection?.matter.quarks
          .discard(action.review.id)
          .catch((cause: unknown) => failed(problemOf(cause).message));
    }
}

export const REVIEW_AFTER_RESTART = "matter:review-after-restart";

export type Progress =
  | "Queued"
  | "Updating"
  | "Updated"
  | "Restarting"
  | "Skipped"
  | { error: string };
type Report = (item: Item, status: Progress) => void;

export async function applyPlan(
  registry: Registry,
  groups: Group[],
  signal: AbortSignal,
  report: Report,
) {
  const own = registry.get(connectionsAtom).here?.matter;
  let failed = false;
  const say: Report = (item, status) => {
    if (typeof status === "object") failed = true;
    report(item, status);
  };

  const runEngine = async (group: Group, item: Item) => {
    if (item.action.kind !== "engine") return;
    if (signal.aborted) {
      say(item, "Skipped");
      return;
    }
    say(item, "Updating");
    try {
      const reply = await group.connection?.agent?.request(item.action.request);
      say(item, reply?.ok ? "Updated" : { error: reply?.problem.message ?? "Not connected." });
    } catch (cause) {
      say(item, { error: problemOf(cause).message });
    }
  };

  const runQuarks = async (group: Group) => {
    const items = group.items.filter((item) => item.action.kind === "quark");
    if (!items.length || !group.connection) return;
    if (signal.aborted) {
      for (const item of items) say(item, "Skipped");
      discardReviews([{ ...group, items }], (why) => {
        group.problems.push(why);
      });
      return;
    }
    for (const item of items) say(item, "Updating");
    const ids = items.flatMap(({ action }) => (action.kind === "quark" ? [action.review.id] : []));
    try {
      const results = await (group.connection.matter as PageBridge).quarks.applyUpdates(ids);
      items.forEach((item, index) => {
        const error = results[index];
        say(
          item,
          error === null ? "Updated" : { error: error ?? "Matter couldn't confirm the update." },
        );
      });
    } catch (cause) {
      discardReviews([{ ...group, items }], (why) => group.problems.push(why));
      for (const item of items) say(item, { error: problemOf(cause).message });
    }
  };

  // Run computers in parallel; on each computer run quarks alongside CLI lanes
  // (native updaters run concurrently; shared package managers serialize per machine).
  await Promise.all(
    groups.map((group) => {
      const lanes = new Map<string, Item[]>();
      for (const item of group.items) {
        if (item.action.kind !== "engine") continue;
        const { by } = item.action.request.program;
        const lane = by === "native" ? `native:${item.key}` : by;
        const list = lanes.get(lane);
        if (list) list.push(item);
        else lanes.set(lane, [item]);
      }
      const engineWork = [...lanes.values()].map(async (laneItems) => {
        for (const item of laneItems) await runEngine(group, item);
      });
      return Promise.all([...engineWork, runQuarks(group)]);
    }),
  );

  // No restart may cut an installation short. Restart other computers in
  // parallel first, then restart this computer last only once every reply succeeds.
  const runMatter = async (group: Group) => {
    for (const item of group.items) {
      if (item.action.kind !== "matter") continue;
      if (failed || signal.aborted || !own) {
        say(item, "Skipped");
        continue;
      }
      const { ready, from } = item.action;
      say(item, "Restarting");
      try {
        if (group.here) {
          const review = groups.some((g) =>
            g.items.some((i) => i.action.kind === "manual" && i.action.needsMatter),
          );
          if (review) {
            try {
              localStorage.setItem(REVIEW_AFTER_RESTART, ready.version);
            } catch {
              /* The mark will still offer the quarks after restart. */
            }
          }
          if (!(await updatesOf(own).applyReviewed(ready)))
            say(item, { error: unpressed("busy", ready.version) });
        } else {
          const answer = await own.computers.update(group.id, from, ready.version);
          if (answer.kind !== "restarting")
            say(item, {
              error:
                answer.kind === "refused"
                  ? unpressed(answer.why, ready.version)
                  : answer.kind === "changed"
                    ? "The version changed. Check again."
                    : "No answer. Check whether Matter restarted.",
            });
        }
      } catch (cause) {
        say(item, { error: problemOf(cause).message });
      }
    }
  };

  await Promise.all(groups.filter((g) => !g.here).map(runMatter));
  for (const group of groups.filter((g) => g.here)) await runMatter(group);
}
