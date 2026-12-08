import { useAtomValue } from "@effect/atom-react/Hooks";
import { Button, SettingRow, SettingsCard, StatusDot, Switch } from "@matter/ui";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { isOfficialQuarkRepository } from "../../contract/test-quarks.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import type { DesktopBridge, QuarkSourceView } from "../../sdk/desktop.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { OFFICIAL_MARKETPLACE } from "../../sdk/marketplace.ts";
import { downLine, quarkStanding, standingWords } from "../../sdk/quark-standing.ts";
import { placeOf, quarkNeeds } from "../../sdk/setup.ts";
import { holdFocus } from "../../ui/focus-back.ts";
import { Icon } from "../../ui/icons.tsx";
import { changedLine } from "../changed-quark.tsx";
import { canAskToFix, fixRequest, QuarkProblem } from "../QuarkProblem.tsx";
import { startsAgain, uiFailureWords } from "../quark-runtime.tsx";
import { ReviewCard, useReview } from "../ReviewCard.tsx";
import { sentence } from "../SetupCard.tsx";
import { useComputerId, useConnection, useOnTheComputer } from "../shell/connection.tsx";
import { notificationsAtom, quarkChangesAtom } from "../shell/facts.ts";
import { quarkAtom } from "../shell/matter-state.ts";
import { deviceAtom } from "../shell/registry.tsx";

/** A Git address as people know a repository, without its scheme, account
 * or `.git`: "github.com/acme/quarks". */
const repository = (url: string) =>
  url
    .replace(/^[a-z][\w+.-]*:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/^([^/:]+):(?!\d)/, "$1/")
    .replace(/(\.git)?\/*$/, "");

/** Whether a quark's source is one of Matter's own repositories following a Git
 * ref rather than Matter's signed marketplace listing. */
function isOfficialTestBranch(
  source: QuarkSourceView,
): source is Extract<QuarkSourceView, { kind: "git"; ref: string }> {
  return (
    source.kind === "git" &&
    source.list === undefined &&
    source.ref !== undefined &&
    isOfficialQuarkRepository(source.url)
  );
}

/** Where an installed quark came from, in a few words. "Matter's marketplace"
 * is shown only when the quark follows Matter's official marketplace listing. */
function sourceWords(source: QuarkSourceView): string {
  if (source.kind === "matter") return "Matter";
  if (source.kind === "folder") return changedLine({ source }) ?? "This computer";
  if (source.list?.url === OFFICIAL_MARKETPLACE.url && source.list.ref === undefined)
    return "Matter's marketplace";
  if (isOfficialTestBranch(source)) return `Test branch · ${source.ref}`;
  return repository(source.url);
}

/** What a quark is, as rows of its card: its version and where it came from. */
export function QuarkFacts({ quark }: { quark: QuarkDescriptor }) {
  return (
    <>
      <SettingRow name="Version">
        <span className="settings-state">{quark.manifest.version}</span>
      </SettingRow>
      <SettingRow name="From">
        <span className="settings-state quark-from">{sourceWords(quark.source)}</span>
      </SettingRow>
    </>
  );
}

/** For an official quark installed on a Git test branch, offers switching back
 * to Matter's official marketplace listing through the normal review card.
 * Shown only on the computer's own desktop window, never while away. */
export function ReturnToMarketplace({
  quark,
  onAsk,
  onAskToFix,
}: {
  quark: QuarkDescriptor;
  onAsk: (draft: string) => void;
  onAskToFix: (problem: string) => void;
}) {
  const computer = useComputerId();
  const connection = useConnection();
  const onTheComputer = useOnTheComputer();
  const device = useAtomValue(deviceAtom);
  const snapshot = useAtomValue(quarkChangesAtom(computer));
  if (!onTheComputer || !connection || !isOfficialTestBranch(quark.source)) return null;
  const building = Boolean(snapshot?.building.some((build) => build.quark === quark.manifest.id));
  const canBuild = snapshot?.kit === undefined || snapshot.kit.status === "ready";
  return (
    <ReturnToMarketplaceRow
      quark={quark}
      source={quark.source}
      bridge={connection.matter}
      building={building}
      canBuild={canBuild}
      openExternal={(url) => void device?.openExternal(url)}
      onAsk={onAsk}
      onAskToFix={onAskToFix}
    />
  );
}

function ReturnToMarketplaceRow({
  quark,
  source,
  bridge,
  building,
  canBuild,
  openExternal,
  onAsk,
  onAskToFix,
}: {
  quark: QuarkDescriptor;
  source: Extract<QuarkSourceView, { kind: "git"; ref: string }>;
  bridge: Pick<DesktopBridge, "marketplaces" | "quarks">;
  building: boolean;
  canBuild: boolean;
  openExternal: (url: string) => void;
  onAsk: (draft: string) => void;
  onAskToFix: (problem: string) => void;
}) {
  const reviews = useReview(bridge.quarks);
  const [busy, setBusy] = useState<"preparing" | "installing">();
  const [problem, setProblem] = useState<Problem>();
  const busyRef = useRef(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const prepare = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setProblem(undefined);
    setBusy("preparing");
    const prepared = await bridge.marketplaces
      .prepare({
        url: source.url,
        ...(source.path ? { path: source.path } : {}),
        list: { url: OFFICIAL_MARKETPLACE.url },
      })
      .catch((cause: unknown) => ({ ok: false, problem: problemOf(cause) }) as const);
    busyRef.current = false;
    if (!alive.current) {
      if (prepared.ok) reviews.show(prepared.review);
      return;
    }
    setBusy(undefined);
    if (prepared.ok) {
      if (prepared.review.quark.id !== quark.manifest.id) {
        void bridge.quarks.discard(prepared.review.id).catch(() => {});
        setProblem({
          code: "QUARK_CHANGED",
          message: `Matter's marketplace lists ${prepared.review.quark.id} for this repository, not ${quark.manifest.id}.`,
        });
        return;
      }
      reviews.show(prepared.review);
    } else setProblem(prepared.problem);
  };

  const accept = async () => {
    const taken = reviews.take();
    if (!taken || busyRef.current) return;
    busyRef.current = true;
    setBusy("installing");
    const changed = await bridge.quarks
      .accept(taken.id)
      .catch((cause: unknown) => ({ ok: false, problem: problemOf(cause) }) as const);
    busyRef.current = false;
    if (!alive.current) return;
    setBusy(undefined);
    if (!changed.ok && changed.problem.code !== "QUARK_INSTALL_CANCELLED")
      setProblem(changed.problem);
  };

  return (
    <SettingRow
      name="Matter's marketplace"
      description="Switch back to the official release."
      note={
        problem && (
          <QuarkProblem
            className="settings-notice"
            problem={problem}
            onAskToFix={() => onAskToFix(fixRequest(`${quark.manifest.title}: ${problem.message}`))}
          />
        )
      }
    >
      <Button
        size="sm"
        busy={busy !== undefined}
        disabled={busy !== undefined || building || !canBuild}
        onClick={() => void prepare()}
      >
        {busy === "preparing"
          ? "Preparing…"
          : busy === "installing"
            ? "Installing…"
            : "Back to Matter's marketplace"}
      </Button>
      {reviews.held && (
        <ReviewCard
          held={reviews.held}
          busy={busy !== undefined}
          openExternal={openExternal}
          onAsk={onAsk}
          onCancel={reviews.close}
          onAccept={() => void accept()}
        />
      )}
    </SettingRow>
  );
}

/** One of the quark's guides, as its quark.json writes it: its title as a row
 * that opens its words in place. Opening one only shows it. */
function GuideRow({ title, body }: { title: string; body: string }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <div className="quark-guide">
      <button
        type="button"
        className="quark-guide-toggle"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
      >
        <span className="quark-guide-title">{title}</span>
        <Icon name="chevronRight" className="quark-guide-chevron" />
      </button>
      <div id={panel} className="quark-guide-body" hidden={!open}>
        {open && (
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{ p: ({ children }) => <p className="quark-text">{children}</p> }}
          >
            {body}
          </ReactMarkdown>
        )}
      </div>
    </div>
  );
}

/** A quark's Overview: what it is in its own line, what needs the person
 * now, a card of what it is (its version, where it came from, its data and
 * Remove), and its guides as rows that open in place. */
export function QuarkOverview({
  quarkId,
  onNotifying,
  onSeen,
  onTab,
  onLog,
  onAsk,
  onAskToFix,
  onStartAgain,
  onReload,
  reloading,
  uiProblem,
  update,
  data,
  remove,
}: {
  quarkId: string;
  uiProblem: string | undefined;
  /** Binds it again, while its binding has lost its state. */
  onReload: (() => void) | undefined;
  /** Reload is binding it again now. */
  reloading: boolean;
  update: ReactNode;
  /** Where its data is, when Matter's quarks have said. */
  data: ReactNode;
  /** Remove, for a quark the person added: a row of the card. */
  remove: ReactNode;
  onNotifying: (allowed: boolean) => void;
  onSeen: (id: string) => void;
  onTab: (tab: string, row?: string) => void;
  /** Opens its log, for a quark that writes one. */
  onLog: (() => void) | undefined;
  onAsk: (draft: string) => void;
  onAskToFix: (problem: string) => void;
  onStartAgain: () => void;
}) {
  const computer = useComputerId();
  const quark = useAtomValue(quarkAtom(computer)(quarkId));
  const notifications = useAtomValue(notificationsAtom(computer));
  const column = useRef<HTMLElement>(null);
  if (!quark) return null;
  const notifying = notifications.allowed[quark.installation];
  const unseen = notifications.unseen.filter((each) => each.quark.id === quark.manifest.id);
  const { title, guides } = quark.manifest;
  const notify = `Let ${title} notify you`;
  // A notice's button goes with what it brings: the column holds the focus.
  const holding = (act: () => void) => () => {
    holdFocus(column.current);
    act();
  };
  return (
    <section ref={column} className="quark-column quark-tab">
      <p className="quark-lead">{quark.manifest.description}</p>
      <Notices
        quark={quark}
        uiProblem={uiProblem}
        reloading={reloading}
        onReload={onReload && holding(onReload)}
        onStartAgain={holding(onStartAgain)}
        onAskToFix={onAskToFix}
        onLog={onLog}
      />
      {update}
      {unseen.length > 0 && (
        <ul className="quark-card quark-notifications" aria-label={`What ${title} told you`}>
          {unseen.map(({ id, notification }) => (
            <li key={id} className="quark-notification">
              <div>
                <strong>{notification.title}</strong>
                {notification.body && <p>{notification.body}</p>}
              </div>
              <button
                type="button"
                className="quark-link"
                aria-label={`Dismiss ${notification.title}`}
                onClick={() => onSeen(id)}
              >
                Dismiss
              </button>
            </li>
          ))}
        </ul>
      )}
      {quarkNeeds(quark.setup).map((need) => {
        const place = placeOf(need, quark.manifest);
        return (
          <p key={`${need.page ?? need.setting}:${need.label}`} className="quark-notice">
            <StatusDot tone="warn" />
            {sentence(need.label)}
            {place && (
              <button
                type="button"
                className="quark-link"
                onClick={() => onTab(place.tab, place.row)}
              >
                Set up
              </button>
            )}
          </p>
        );
      })}
      <SettingsCard>
        <QuarkFacts quark={quark} />
        <ReturnToMarketplace quark={quark} onAsk={onAsk} onAskToFix={onAskToFix} />
        {notifying !== undefined && (
          <SettingRow name={notify}>
            <Switch label={notify} checked={notifying} onChange={onNotifying} />
          </SettingRow>
        )}
        {data && <SettingRow name="Data">{data}</SettingRow>}
        {remove}
      </SettingsCard>
      {guides?.length ? (
        <SettingsCard title="Guides">
          {guides.map((guide) => (
            <GuideRow key={guide.title} title={guide.title} body={guide.body} />
          ))}
        </SettingsCard>
      ) : null}
    </section>
  );
}

/** What about the quark needs the person now: it waits, it is down, its UI
 * didn't load, its binding was lost or is coming back. */
function Notices({
  quark,
  uiProblem,
  reloading,
  onReload,
  onStartAgain,
  onAskToFix,
  onLog,
}: {
  quark: QuarkDescriptor;
  uiProblem: string | undefined;
  reloading: boolean;
  onReload: (() => void) | undefined;
  onStartAgain: () => void;
  onAskToFix: (problem: string) => void;
  onLog: (() => void) | undefined;
}) {
  const { title } = quark.manifest;
  // As its windows say it, in one line.
  const standing = quarkStanding(quark);
  const down = downLine(quark);
  return (
    <>
      {standing.kind === "waiting" && (
        <p className="quark-notice" role="status">
          <StatusDot pulse />
          {standing.text}
        </p>
      )}
      {down && (
        <div className="quark-notice" role="alert">
          <StatusDot tone="danger" />
          <span>{down}</span>
          {startsAgain(quark) && (
            <button type="button" className="quark-link" onClick={onStartAgain}>
              Start again
            </button>
          )}
          {(!quark.rebuild?.failed || canAskToFix(quark.rebuild.failed, quark.source)) && (
            <button
              type="button"
              className="quark-link"
              onClick={() => onAskToFix(`${title} doesn't run: ${quark.error ?? "it stopped"}`)}
            >
              Ask Matter to fix it
            </button>
          )}
          {onLog && (
            <button type="button" className="quark-link" onClick={onLog}>
              Its log
            </button>
          )}
        </div>
      )}
      {reloading && (
        <p className="quark-notice" role="status">
          <StatusDot pulse />
          {standingWords.wait("reloading", title)}
        </p>
      )}
      {onReload && (
        <div className="quark-notice" role="alert">
          <StatusDot tone="danger" />
          <span>{title} stopped updating</span>
          <button type="button" className="quark-link" onClick={onReload}>
            Reload
          </button>
        </div>
      )}
      {quark.status !== "failed" && uiProblem && (
        <div className="quark-notice" role="alert">
          <StatusDot tone="danger" />
          <span>{uiFailureWords(quark, title).line}</span>
          <button
            type="button"
            className="quark-link"
            onClick={() => onAskToFix(uiFailureWords(quark, title).line)}
          >
            Ask Matter to fix it
          </button>
        </div>
      )}
    </>
  );
}
