import { StatusDot } from "@matter/ui";
import type { CSSProperties } from "react";
import type { MatterState, QuarkDescriptor } from "../sdk/contracts.ts";
import type { UnseenNotification } from "../sdk/notifications.ts";
import { firstNeed } from "./quark-page-helpers.ts";
import {
  bindingLost,
  hasUi,
  needsUpdate,
  type Runtime,
  reloading,
  startsAgain,
  uiFailure,
  uiFailureWords,
} from "./quark-runtime.tsx";
import { type WaitingItem, whoAsks } from "./waiting.ts";

type StatusTone = "ok" | "active" | "warn" | "danger" | "dim";

interface StatusItem {
  id: string;
  /** The quark it is about; absent for Matter's host. */
  quark?: string;
  label: string;
  tone: StatusTone;
  summary: string;
  detail?: string;
  action?: { label: string; run: () => void };
  /** What is wrong, in one line the menu leads with; absent when nothing is. */
  problem?: string;
}

/** A failed lifecycle, said of `name`. */
const failure = (name: string, status: string) =>
  status === "stopped" ? `${name} stopped` : `${name} couldn't start`;

export function statusColor(tone: StatusTone): string {
  if (tone === "ok") return "var(--matter-ok)";
  if (tone === "active") return "var(--matter-accent)";
  if (tone === "warn") return "var(--matter-warn)";
  if (tone === "danger") return "var(--matter-danger)";
  return "var(--matter-text-faint)";
}

function lifecycleStatus(status: QuarkDescriptor["status"] | MatterState["hostStatus"]): {
  tone: StatusTone;
  summary: string;
} {
  if (status === "ready") return { tone: "ok", summary: "Ready" };
  if (status === "starting") return { tone: "active", summary: "Starting" };
  if (status === "stopping") return { tone: "active", summary: "Stopping" };
  if (status === "failed" || status === "unavailable")
    return { tone: "danger", summary: "Couldn't start" };
  if (status === "stopped") return { tone: "danger", summary: "Stopped" };
  return { tone: "dim", summary: "Off" };
}

/** How a quark that is on stands, from its process and then its UI: the
 * state's name, its tone and the words for it, the one answer the menu and
 * Settings both show. A quark without a UI has no renderer to wait for. */
export function quarkStanding(
  quark: QuarkDescriptor,
  runtime: Runtime | undefined,
): { state: string; tone: StatusTone; summary: string } {
  // Another Matter's kit built its package: this one builds it again, or couldn't.
  if (quark.rebuild)
    return quark.rebuild.failed
      ? { state: "unavailable", tone: "danger", summary: "Not ready for this Matter" }
      : { state: "starting", tone: "active", summary: "Getting ready" };
  if (quark.status !== "ready" || !hasUi(quark))
    return { state: quark.status, ...lifecycleStatus(quark.status) };
  if (!runtime || runtime.phase === "loading")
    return {
      state: "loading",
      tone: "active",
      summary: reloading(runtime) ? "Reloading" : "Opening",
    };
  // Its Controller is gone with it, as are its windows, until Reload.
  if (bindingLost(runtime)) return { state: "lost", tone: "danger", summary: "Stopped updating" };
  if (runtime.phase === "ready" && uiFailure(runtime) === undefined)
    return { state: "ready", ...lifecycleStatus("ready") };
  return {
    state: "failed",
    tone: "danger",
    summary: uiFailureWords(quark, quark.manifest.title).summary,
  };
}

/** Matter's state as the nucleus's menu shows it: the host and each quark
 * that is on, worst first in its tone, with what the person can do about it:
 * a quark whose process failed starts again, one that can't and whose
 * marketplace offers an update takes it, any other that fails shows why.
 * Those that need an update for this Matter lead (`needUpdate`), several as
 * one line. */
export function matterStatus(
  status: MatterState,
  runtimes: Record<string, Runtime>,
  onRestart: () => void,
  onOpenQuark: (id: string) => void,
  onStartAgain: (id: string) => void,
  /** Asks Matter's agent to fix what `problem` says. */
  onAskToFix: (problem: string) => void,
  updates: {
    /** The quarks whose marketplace offers an update not on its way. */
    offered: ReadonlySet<string>;
    /** Opens these quarks' updates for the person to review. */
    review(quarkIds: string[]): void;
  },
) {
  const host = lifecycleStatus(status.hostStatus);
  const items: StatusItem[] = [
    {
      id: "host",
      label: "Matter",
      tone: host.tone,
      summary: host.summary,
      detail: status.hostError,
      action:
        status.hostStatus === "failed" ||
        status.hostStatus === "unavailable" ||
        status.hostStatus === "stopped"
          ? { label: "Restart quarks", run: onRestart }
          : undefined,
      ...(host.tone === "danger" ? { problem: failure("Quarks", status.hostStatus) } : {}),
    },
    ...status.quarks
      .filter((quark) => quark.enabled)
      .map((quark): StatusItem => {
        const runtime = runtimes[quark.installation];
        const lifecycle = lifecycleStatus(quark.status);
        const renderer = quarkStanding(quark, runtime);
        const lost = renderer.state === "lost" ? bindingLost(runtime) : undefined;
        return {
          id: `quark:${quark.manifest.id}`,
          quark: quark.manifest.id,
          label: quark.manifest.title,
          tone: renderer.tone === "ok" && quark.warnings?.length ? "warn" : renderer.tone,
          summary: renderer.summary,
          detail:
            (quark.status === "ready" ? (uiFailure(runtime) ?? quark.error) : quark.error) ??
            quark.warnings?.join("\n"),
          action:
            renderer.tone !== "danger"
              ? undefined
              : lost
                ? { label: "Reload", run: lost.reconnect }
                : needsChanges(quark)
                  ? {
                      label: "Ask Matter to fix it",
                      run: () => onAskToFix(changesLine([quark], "agent")),
                    }
                  : startsAgain(quark)
                    ? { label: "Start again", run: () => onStartAgain(quark.manifest.id) }
                    : updates.offered.has(quark.manifest.id)
                      ? { label: "Update", run: () => updates.review([quark.manifest.id]) }
                      : { label: "See why", run: () => onOpenQuark(quark.manifest.id) },
          ...(() => {
            const name = quark.manifest.title;
            if (renderer.tone === "danger")
              return {
                problem: quark.rebuild?.failed
                  ? needsChanges(quark)
                    ? changesLine([quark])
                    : needsUpdate(quark)
                      ? `${name} needs an update`
                      : `${name} isn't ready for this Matter`
                  : lifecycle.tone === "danger"
                    ? failure(name, quark.status)
                    : lost
                      ? `${name} stopped updating`
                      : uiFailureWords(quark, name).line,
              };
            const warning = quark.warnings?.[0];
            return renderer.tone === "ok" && warning ? { problem: `${name}: ${warning}` } : {};
          })(),
        };
      }),
  ];
  const issues = items.filter((item) => item.tone !== "ok" && item.tone !== "active").length;
  const changing = items.filter((item) => item.tone === "active").length;
  const first = items.find((item) => item.tone === "active");
  // Any quark being built again for this Matter, on or off: an off one has no
  // item, and Matter is busy with it all the same.
  const rebuilding = status.quarks.some((quark) => quark.rebuild && !quark.rebuild.failed);
  const tone: StatusTone =
    issues > 0
      ? items.some((item) => item.tone === "danger")
        ? "danger"
        : "warn"
      : changing > 0 || rebuilding
        ? "active"
        : "ok";
  // The worst first: what failed, then what warns. Quarks from a marketplace
  // that need its update lead, several as one line, which the menu's one
  // line of updates then is; then any other failure. Those made from a folder
  // that need changes are a line of their own (`changes`), for Matter's agent,
  // which leads only when nothing else does. While Matter still builds any
  // quark again for this Matter, on or off, none is counted or offered yet.
  const enabled = status.quarks.filter((quark) => quark.enabled);
  const behind = enabled.filter((quark) => needsUpdate(quark) && !needsChanges(quark));
  const toChange = enabled.filter(needsChanges);
  const changes: StatusItem | undefined = toChange.length
    ? {
        id: "changes",
        label: "Quarks",
        tone: "danger",
        summary: "Not ready for this Matter",
        problem: changesLine(toChange),
        action: {
          label: "Ask Matter to fix it",
          run: () => onAskToFix(changesLine(toChange, "agent")),
        },
      }
    : undefined;
  const others = items.filter(
    (item) => !toChange.some((quark) => item.quark === quark.manifest.id),
  );
  const worst: StatusItem | undefined = rebuilding
    ? undefined
    : behind.length > 1
      ? {
          id: "behind",
          label: "Quarks",
          tone: "danger",
          summary: "Not ready for this Matter",
          problem: `${behind.length} quarks need an update`,
        }
      : (items.find((item) => item.quark !== undefined && item.quark === behind[0]?.manifest.id) ??
        others.find((item) => item.tone === "danger" && item.problem) ??
        changes ??
        others.find((item) => item.tone === "warn" && item.problem));
  const title = rebuilding
    ? "Updating your quarks for this Matter"
    : issues > 0
      ? (worst?.problem ?? "Matter needs attention")
      : first
        ? `${first.label} is ${first.summary.toLowerCase()}`
        : enabled.length
          ? "All quarks running"
          : "Matter is ready";
  return {
    items,
    tone,
    title,
    issues,
    changing,
    worst,
    needUpdate: rebuilding ? 0 : behind.length,
    changes: rebuilding ? undefined : changes,
  };
}

/** A quark made from a folder, by the person or an agent, that Matter couldn't
 * build again for this Matter: its source needs changes, which Matter's agent
 * makes. */
const needsChanges = (quark: QuarkDescriptor) =>
  needsUpdate(quark) && quark.source.kind === "folder";

/** What quarks that need changes say: to the person, one by name, more by
 * how many; asking Matter's agent, each by name, for this Matter. */
function changesLine(quarks: readonly QuarkDescriptor[], to?: "agent"): string {
  const names = quarks.map((quark) => quark.manifest.title);
  if (to === "agent")
    return names.length === 1
      ? `${names[0]} needs changes for this Matter`
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)} need changes for this Matter`;
  return names.length === 1 ? `${names[0]} needs changes` : `${names.length} quarks need changes`;
}

/** Each service's state and what to do about it, under the menu's status
 * line. Each row is an item of the menu, reached by its arrows; one with a fix
 * runs it, one without says only how it stands. */
export function StatusDetails({
  items,
  act,
}: {
  items: StatusItem[];
  act: (run: () => void) => () => void;
}) {
  return (
    <fieldset className="global-status-rows" aria-label="Matter status">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className="global-status-row"
          aria-disabled={item.action ? undefined : true}
          onClick={item.action ? act(item.action.run) : undefined}
          style={{ "--global-status-row-color": statusColor(item.tone) } as CSSProperties}
        >
          <span className="global-status-system">
            <StatusDot
              size="sm"
              glow={item.tone === "active" || item.tone === "warn" || item.tone === "danger"}
              pulse={item.tone === "active"}
              style={{ "--matter-status-color": statusColor(item.tone) } as CSSProperties}
            />
            <span className="global-status-system-label">{item.label}</span>
          </span>
          <span className="global-status-copy">
            <span className="global-status-summary">{item.summary}</span>
            {item.detail && <span className="global-status-detail">{item.detail}</span>}
          </span>
          {item.action && <span className="global-status-action">{item.action.label}</span>}
        </button>
      ))}
    </fieldset>
  );
}

/** The first thing a quark still needs set up, with the quark's name as the
 * person knows it and where it is set up: a tab of its page in Settings, and
 * the row on it for a need that names a setting. */
export interface QuarkSetup {
  name: string;
  tab: string;
  row?: string;
  label: string;
}

/** The first thing each quark still needs set up, as its backend said (`QuarkDescriptor.setup`). */
export function setupNeeds(quarks: readonly QuarkDescriptor[]): Record<string, QuarkSetup> {
  return Object.fromEntries(
    quarks.flatMap((quark) => {
      const setup = firstNeed(quark);
      if (!setup) return [];
      const name = quark.manifest.title;
      const { tab, row } = setup.place;
      return [
        [
          quark.manifest.id,
          { name, tab, ...(row ? { row } : {}), label: setup.need.label },
        ] as const,
      ];
    }),
  );
}

/** What the nucleus says first: a failure, then what still needs setting up,
 * then how Matter is. Its name and its menu's status line both read it. */
export function headline(
  summary: ReturnType<typeof matterStatus>,
  needs: Record<string, QuarkSetup>,
): { line: string; tone: StatusTone; attention: boolean } {
  if (summary.issues > 0) return { line: summary.title, tone: summary.tone, attention: true };
  const [need] = Object.values(needs);
  if (need)
    return {
      line: `${need.name} needs setup`,
      tone: "warn",
      attention: true,
    };
  return { line: summary.title, tone: summary.tone, attention: false };
}

/** What the mark says, as it colours it: what waits first, then a quark that
 * failed, then the newest notification, then Matter's `health`. */
export function markHeading(
  health: ReturnType<typeof headline>,
  oldest: WaitingItem | undefined,
  newest: UnseenNotification | undefined,
): ReturnType<typeof headline> & { lead: "waiting" | "notification" | "health" } {
  if (oldest)
    return {
      lead: "waiting",
      line: `${whoAsks(oldest).join(" · ")} is waiting for you`,
      tone: "warn",
      attention: true,
    };
  if (newest && !(health.attention && health.tone === "danger"))
    return {
      lead: "notification",
      line: `${newest.quark.title}: ${newest.notification.title}`,
      tone: "warn",
      attention: true,
    };
  return { lead: "health", ...health };
}
