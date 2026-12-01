import { useAtomValue } from "@effect/atom-react/Hooks";
import { SettingRow, SettingsCard, StatusDot, Switch } from "@matter/ui";
import { type ReactNode, useId, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import type { QuarkSourceView } from "../../sdk/desktop.ts";
import { OFFICIAL_MARKETPLACE } from "../../sdk/marketplace.ts";
import { downLine, quarkStanding, standingWords } from "../../sdk/quark-standing.ts";
import { placeOf, quarkNeeds } from "../../sdk/setup.ts";
import { holdFocus } from "../../ui/focus-back.ts";
import { Icon } from "../../ui/icons.tsx";
import { changedLine } from "../changed-quark.tsx";
import { canAskToFix } from "../QuarkProblem.tsx";
import { startsAgain, uiFailureWords } from "../quark-runtime.tsx";
import { useComputerId } from "../shell/connection.tsx";
import { notificationsAtom } from "../shell/facts.ts";
import { quarkAtom } from "../shell/matter-state.ts";

export const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** A Git address as people know a repository, without its scheme, account
 * or `.git`: "github.com/acme/quarks". */
const repository = (url: string) =>
  url
    .replace(/^[a-z][\w+.-]*:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/^([^/:]+):(?!\d)/, "$1/")
    .replace(/(\.git)?\/*$/, "");

/** Where an installed quark came from, in a few words. */
function sourceWords(source: QuarkSourceView): string {
  if (source.kind === "matter") return "Matter";
  if (source.kind === "folder") return changedLine({ source }) ?? "This computer";
  return source.url === OFFICIAL_MARKETPLACE.url ? "Matter's marketplace" : repository(source.url);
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
