import {
  Button,
  Icon,
  ListState,
  Pill,
  ProblemNotice,
  SearchField,
  SettingsCard,
  useEscapeToClose,
} from "@matter/ui";
import { ComputerAwayContext } from "@matter/ui/host";
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type AboutCommands,
  type AboutLicences,
  type CommandStanding,
  filterLicencePackages,
  type LicencePackageSummary,
  MATTER_BUG_URL,
  MATTER_PHONE_APPS_URL,
  MATTER_PRIVACY_DOC_URL,
  MATTER_REPO_URL,
  MATTER_SECURITY_URL,
} from "../../contract/about.ts";
import type { PageUpdatesView } from "../../contract/channels.ts";
import { MATTER_SITE_REQUEST_NOTE, PRIVACY_CONNECTIONS } from "../../contract/privacy.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { useShownWait } from "../../ui/shown-wait.ts";
import { WaitingLine } from "../../ui/waiting.tsx";
import type { AboutBridge } from "../bridges.ts";
import { MatterPanel } from "../MatterUpdates.tsx";
import type { SettingId } from "./catalog.ts";
import { HeldWhileAway, SettingsPart, useFound } from "./Setting.tsx";

/** Asynchronous load state for a single server read on About. */
type ReadState<T> =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly value: T }
  | { readonly kind: "failed"; readonly problem: Problem };

/** Plain-English status shown beside each terminal command. */
const COMMAND_STATUS_WORDS: Record<CommandStanding["status"], string> = {
  onPath: "Works in your terminal",
  notOnPath: "Your terminal doesn't find it",
  shadowed: "Another program answers to this name",
  missing: "Not there yet",
};

/** Threshold above which an expanded licence notice clamps to a bounded height
 * with a "Show all" control. */
const LONG_LICENCE_LINES = 24;
const LONG_LICENCE_CHARS = 1800;

function isLongLicence(text: string): boolean {
  return text.length > LONG_LICENCE_CHARS || text.split("\n").length > LONG_LICENCE_LINES;
}

function commandDetail(command: CommandStanding, binDir: string): string {
  switch (command.status) {
    case "onPath":
      return command.target ? `${command.path} → ${command.target}` : command.path;
    case "shadowed":
      return `Runs ${command.path} first. Matter's is at ${command.launcher}.`;
    case "notOnPath":
      return command.launcher;
    case "missing":
      return binDir;
  }
}

function terminalDraft(commands: AboutCommands): { label: string; draft: string } | undefined {
  const notFound = commands.commands.filter((cmd) => cmd.status === "notOnPath");
  const shadowed = commands.commands.filter((cmd) => cmd.status === "shadowed");
  if (notFound.length > 0 && shadowed.length === 0) {
    const names = notFound.map((cmd) => cmd.name).join(" and ");
    return {
      label:
        notFound.length === 1
          ? `Ask Matter to add ${names} to my terminal`
          : "Ask Matter to add them to my terminal",
      draft: `Add ${commands.binDir} to my terminal's PATH so I can run ${names}.`,
    };
  }
  if (shadowed.length > 0) {
    const first = shadowed[0] as Extract<CommandStanding, { status: "shadowed" }>;
    const extra =
      notFound.length > 0 ? ` Also add ${commands.binDir} to PATH for the other command.` : "";
    return {
      label: "Ask Matter to fix this in my terminal",
      draft: `Check why ${first.path} runs instead of ${first.launcher} for ${first.name} in my terminal and help me fix it.${extra}`,
    };
  }
  return undefined;
}

/** One calm clickable row with its title, optional description, and a quiet
 * directional icon at the end (no framed button). When `settingId` is set,
 * Settings search and palette picks scroll it into view, focus it and light it. */
function AboutLinkRow({
  settingId,
  buttonRef,
  title,
  description,
  icon,
  ariaLabel,
  onClick,
}: {
  settingId?: SettingId;
  buttonRef?: React.RefObject<HTMLButtonElement | null>;
  title: string;
  description?: string;
  icon: "chevronRight" | "ownWindow";
  ariaLabel?: string;
  onClick(): void;
}) {
  const internalRef = useRef<HTMLButtonElement>(null);
  const ref = buttonRef ?? internalRef;
  const found = useFound(settingId ?? "source");
  const activeFound = settingId ? found : undefined;
  useEffect(() => {
    if (activeFound === undefined) return;
    ref.current?.scrollIntoView?.({ block: "center" });
    ref.current?.focus({ preventScroll: true });
  }, [activeFound, ref]);
  return (
    <button
      ref={ref}
      type="button"
      className="about-link-row"
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {activeFound !== undefined && (
        <span key={activeFound} className="matter-setting-found" aria-hidden="true" />
      )}
      <span className="about-link-copy">
        <span className="about-link-title">{title}</span>
        {description && <span className="about-link-desc">{description}</span>}
      </span>
      <Icon name={icon} className="about-link-icon" />
    </button>
  );
}

/** Settings → About's terminal commands card: command name and plain-English
 * status first, path quiet underneath, broken states drawing the eye, and an
 * Ask Matter link when something needs terminal setup. */
function CommandsSection({
  heading,
  state,
  onRetry,
  onAsk,
}: {
  heading: string;
  state: ReadState<AboutCommands>;
  onRetry(): void;
  onAsk?: (draft: string) => void;
}) {
  const waiting = useShownWait(state.kind === "loading" ? "Checking commands…" : null);
  const remedy = state.kind === "ready" ? terminalDraft(state.value) : undefined;
  return (
    <SettingsPart id="commands" title={heading}>
      <HeldWhileAway>
        <SettingsCard>
          {state.kind === "loading" ? (
            <div className="about-state-row">
              {waiting !== null ? <WaitingLine>{waiting}</WaitingLine> : null}
            </div>
          ) : state.kind === "failed" ? (
            <div className="about-state-row about-error-row">
              <ProblemNotice problem={state.problem} />
              <Button size="sm" variant="ghost" onClick={onRetry}>
                Try again
              </Button>
            </div>
          ) : (
            <>
              {state.value.commands.map((command) => {
                const detail = commandDetail(command, state.value.binDir);
                return (
                  <div
                    key={command.name}
                    className="about-command-row"
                    data-status={command.status}
                  >
                    <div className="about-command-main">
                      <code className="about-command-name">{command.name}</code>
                      <span className="about-command-status" data-status={command.status}>
                        {COMMAND_STATUS_WORDS[command.status]}
                      </span>
                    </div>
                    <span className="about-command-path" title={detail}>
                      {detail}
                    </span>
                  </div>
                );
              })}
              {remedy && (
                <div className="about-card-note about-remedy">
                  {onAsk ? (
                    <Button size="sm" variant="link" onClick={() => onAsk(remedy.draft)}>
                      {remedy.label}
                    </Button>
                  ) : (
                    <span>
                      Add <code className="about-inline-code">{state.value.binDir}</code> to your
                      terminal settings to run them directly.
                    </span>
                  )}
                </div>
              )}
              {state.value.pathUnread && (
                <p className="about-card-note">
                  Matter couldn't read your login shell's settings, so it checked its own.
                </p>
              )}
            </>
          )}
        </SettingsCard>
      </HeldWhileAway>
    </SettingsPart>
  );
}

/** Settings → About's Privacy card: one short true sentence, one closed-by-default
 * disclosure organised by when connections happen, and a link to the full list. */
function PrivacySection({ openExternal }: { openExternal(url: string): void }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  return (
    <SettingsPart id="privacy">
      <SettingsCard>
        <p className="about-privacy-lead">
          Matter has no account and no analytics; its makers get nothing about you or what you do.
        </p>
        <div className="about-disclosure">
          <div className="about-disclosure-bar">
            <button
              type="button"
              className="about-disclosure-toggle"
              aria-expanded={detailsOpen}
              aria-controls={detailsId}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              <Icon name="chevronRight" className="about-chevron" />
              What connects to where
            </button>
            <Button
              size="sm"
              variant="link"
              className="about-privacy-link"
              onClick={() => openExternal(MATTER_PRIVACY_DOC_URL)}
            >
              Read the full list
              <Icon name="ownWindow" className="about-inline-icon" />
            </Button>
          </div>
          <div id={detailsId} className="about-disclosure-body" hidden={!detailsOpen}>
            {detailsOpen && (
              <>
                <div className="about-when-groups">
                  {PRIVACY_CONNECTIONS.map((group) => (
                    <div key={group.heading} className="about-when-group">
                      <h4 className="about-when-heading">{group.heading}</h4>
                      <ul className="about-when-list">
                        {group.items.map((item) => (
                          <li key={item.text}>
                            <span>{item.text}</span>
                            {item.hosts && item.hosts.length > 0 && (
                              <span className="about-host-tags">
                                {item.hosts.map((host) => (
                                  <code key={host} className="about-host-tag">
                                    {host}
                                  </code>
                                ))}
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
                <p className="about-site-note">{MATTER_SITE_REQUEST_NOTE}</p>
              </>
            )}
          </div>
        </div>
      </SettingsCard>
    </SettingsPart>
  );
}

/** Fixed-width licence notice body that preserves original line breaks
 * (horizontal scroll instead of zig-zag re-wrap) and clamps very long notices
 * with an expandable "Show all" control. */
function LicenceNoticeText({ text }: { text: string }) {
  const long = isLongLicence(text);
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="about-licence-body">
      <pre className="about-licence-text" data-clamped={long && !expanded ? "true" : undefined}>
        {text}
      </pre>
      {long && (
        <Button
          size="sm"
          variant="link"
          className="about-show-all"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? "Show less" : "Show all"}
        </Button>
      )}
    </div>
  );
}

/** One expandable package row inside the open-source licences viewer: fetches
 * its notice text from the server on demand when opened. */
function LicencePackageRow({
  pkg,
  open,
  textState,
  onToggle,
  onRetry,
  openExternal,
}: {
  pkg: LicencePackageSummary;
  open: boolean;
  textState: ReadState<string> | undefined;
  onToggle(): void;
  onRetry(): void;
  openExternal(url: string): void;
}) {
  const panelId = useId();
  return (
    <div className="about-licence-row" data-open={open || undefined}>
      <button
        type="button"
        className="about-licence-trigger"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`${pkg.name} ${pkg.version}, ${pkg.licence}`}
        onClick={onToggle}
      >
        <Icon name="chevronRight" className="about-chevron" />
        <span className="about-pkg-title">
          <span className="about-pkg-name">{pkg.name}</span>
          <code className="about-pkg-version">{pkg.version}</code>
        </span>
        <span className="about-pkg-licence">{pkg.licence}</span>
      </button>
      <div id={panelId} className="about-licence-panel" hidden={!open}>
        {open && (
          <>
            {pkg.source && (
              <div className="about-licence-source">
                <Button size="xs" variant="link" onClick={() => openExternal(pkg.source as string)}>
                  Project source
                </Button>
              </div>
            )}
            {textState?.kind === "ready" ? (
              <LicenceNoticeText text={textState.value} />
            ) : textState?.kind === "failed" ? (
              <div className="about-error-row">
                <ProblemNotice problem={textState.problem} />
                <Button size="sm" variant="ghost" onClick={onRetry}>
                  Try again
                </Button>
              </div>
            ) : (
              <WaitingLine atOnce>Reading licence…</WaitingLine>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** Searchable viewer for Matter's own MIT licence and the bundled third-party
 * notices shipped in `dist/THIRD-PARTY-NOTICES.txt`. Package texts are fetched
 * on demand so opening and scrolling stay instant. Moves keyboard focus into
 * the viewer immediately on open (and into its search box once loaded). */
function LicenceViewer({
  about,
  openExternal,
  onBack,
  initialQuery = "",
  initialPackage,
}: {
  about: AboutBridge;
  openExternal(url: string): void;
  onBack(): void;
  initialQuery?: string;
  initialPackage?: string;
}) {
  const [state, setState] = useState<ReadState<AboutLicences>>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState(initialQuery);
  const [matterOpen, setMatterOpen] = useState(false);
  const [openPackage, setOpenPackage] = useState<string | null>(initialPackage ?? null);
  const [texts, setTexts] = useState<ReadonlyMap<string, ReadState<string>>>(() => new Map());
  const matterPanelId = useId();
  const mounted = useRef(true);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusedSearch = useRef(false);

  useEffect(() => {
    mounted.current = true;
    // Place focus inside the viewer immediately so it never falls to document.body
    // while the package list is loading.
    backButtonRef.current?.focus();
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (state.kind === "ready" && !focusedSearch.current) {
      focusedSearch.current = true;
      searchRef.current?.focus();
    }
  }, [state.kind]);

  useEscapeToClose(onBack, true);

  useEffect(() => {
    let active = true;
    setState({ kind: "loading" });
    void about
      .licences()
      .then((value) => {
        if (active) setState({ kind: "ready", value });
      })
      .catch((cause) => {
        if (active) setState({ kind: "failed", problem: problemOf(cause) });
      });
    return () => {
      active = false;
    };
  }, [about, attempt]);

  const loadPackageText = useCallback(
    (id: string) => {
      setTexts((current) => {
        const next = new Map(current);
        next.set(id, { kind: "loading" });
        return next;
      });
      void about
        .licenceText(id)
        .then((value) => {
          if (!mounted.current) return;
          setTexts((current) => {
            const next = new Map(current);
            next.set(id, { kind: "ready", value });
            return next;
          });
        })
        .catch((cause) => {
          if (!mounted.current) return;
          setTexts((current) => {
            const next = new Map(current);
            next.set(id, { kind: "failed", problem: problemOf(cause) });
            return next;
          });
        });
    },
    [about],
  );

  // Load initial package text if opened directly on one (e.g. in tests/captures).
  const initialLoaded = useRef(false);
  useEffect(() => {
    if (state.kind !== "ready" || !initialPackage || initialLoaded.current) return;
    initialLoaded.current = true;
    loadPackageText(initialPackage);
  }, [state.kind, initialPackage, loadPackageText]);

  const packages = state.kind === "ready" ? state.value.packages : [];
  const filtered = useMemo(() => filterLicencePackages(packages, query), [packages, query]);
  const waiting = useShownWait(state.kind === "loading" ? "Reading open-source licences…" : null);

  const togglePackage = (id: string) => {
    if (openPackage === id) {
      setOpenPackage(null);
      return;
    }
    setOpenPackage(id);
    const existing = texts.get(id);
    if (!existing || existing.kind === "failed") loadPackageText(id);
  };

  return (
    <div className="about-licences-view">
      <div className="about-licences-bar">
        <button
          ref={backButtonRef}
          type="button"
          className="about-back-link"
          aria-label="Back to About"
          onClick={onBack}
        >
          <Icon name="chevronLeft" className="about-back-icon" />
          Back
        </button>
        <h3 className="about-licences-heading">Open-source licences</h3>
      </div>

      {state.kind === "loading" ? (
        <SettingsCard>
          <div className="about-state-row">
            {waiting !== null ? <WaitingLine>{waiting}</WaitingLine> : null}
          </div>
        </SettingsCard>
      ) : state.kind === "failed" ? (
        <SettingsCard>
          <div className="about-state-row about-error-row">
            <ProblemNotice problem={state.problem} />
            <Button size="sm" variant="ghost" onClick={() => setAttempt((count) => count + 1)}>
              Try again
            </Button>
          </div>
        </SettingsCard>
      ) : (
        <>
          <SettingsCard>
            <div className="about-licence-row" data-open={matterOpen || undefined}>
              <button
                type="button"
                className="about-licence-trigger"
                aria-expanded={matterOpen}
                aria-controls={matterPanelId}
                onClick={() => setMatterOpen((open) => !open)}
              >
                <Icon name="chevronRight" className="about-chevron" />
                <span className="about-pkg-title">
                  <span className="about-pkg-name">Matter</span>
                </span>
                <span className="about-pkg-licence">MIT</span>
              </button>
              <div id={matterPanelId} className="about-licence-panel" hidden={!matterOpen}>
                {matterOpen && <LicenceNoticeText text={state.value.matterLicence} />}
              </div>
            </div>
          </SettingsCard>

          <SettingsCard
            title="Third-party notices"
            action={
              <span className="about-licence-count">
                {filtered.length === packages.length
                  ? `${packages.length} packages`
                  : `${filtered.length} of ${packages.length}`}
              </span>
            }
          >
            <div className="about-licence-search">
              <SearchField
                ref={searchRef}
                label="Search third-party licences"
                placeholder="Search packages"
                value={query}
                onValue={setQuery}
              />
            </div>
            {filtered.length > 0 ? (
              filtered.map((pkg) => (
                <LicencePackageRow
                  key={pkg.id}
                  pkg={pkg}
                  open={openPackage === pkg.id}
                  textState={texts.get(pkg.id)}
                  onToggle={() => togglePackage(pkg.id)}
                  onRetry={() => loadPackageText(pkg.id)}
                  openExternal={openExternal}
                />
              ))
            ) : (
              <div className="about-state-row">
                <ListState>No packages match that search.</ListState>
              </div>
            )}
          </SettingsCard>
        </>
      )}
    </div>
  );
}

/** Settings → About: Matter's Alpha note, version and update row, phone apps
 * link (desktop only), terminal commands on this computer, short privacy note
 * with disclosure, open-source licences viewer and source/reporting links. */
export function AboutSettings({
  updates,
  applying,
  onApply,
  onLeaveTestBuilds,
  onDownload,
  onCheck,
  about,
  inApp,
  own = true,
  computerName,
  openExternal,
  onAsk,
  initialLicences,
}: {
  updates: PageUpdatesView | undefined;
  applying: boolean;
  onApply?: () => void;
  onLeaveTestBuilds?: () => void;
  onDownload(): void;
  onCheck(): Promise<void>;
  about: AboutBridge;
  /** True in Matter's desktop app window; false on a phone or paired browser. */
  inApp: boolean;
  /** True when Settings is showing this computer; false for another connected computer. */
  own?: boolean;
  /** The chosen computer's name, used in section headings when viewing another computer. */
  computerName?: string | undefined;
  openExternal(url: string): void;
  /** Puts a ready draft in Matter's conversation on the chosen computer without sending it. */
  onAsk?: (draft: string) => void;
  /** Optional initial state for the licence viewer (used in tests/captures). */
  initialLicences?: { readonly query?: string; readonly pkg?: string };
}) {
  const away = useContext(ComputerAwayContext);
  const [commands, setCommands] = useState<ReadState<AboutCommands>>({ kind: "loading" });
  const [commandsAttempt, setCommandsAttempt] = useState(0);
  const [showingLicences, setShowingLicences] = useState(Boolean(initialLicences));
  const licencesButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    let active = true;
    setCommands({ kind: "loading" });
    void about
      .commands()
      .then((value) => {
        if (active) setCommands({ kind: "ready", value });
      })
      .catch((cause) => {
        if (active) setCommands({ kind: "failed", problem: problemOf(cause) });
      });
    return () => {
      active = false;
    };
  }, [about, commandsAttempt]);

  useEffect(() => {
    if (!showingLicences && returnFocus.current) {
      returnFocus.current = false;
      licencesButton.current?.focus();
    }
  }, [showingLicences]);

  if (showingLicences) {
    return (
      <LicenceViewer
        about={about}
        openExternal={openExternal}
        onBack={() => {
          returnFocus.current = true;
          setShowingLicences(false);
        }}
        {...(initialLicences?.query ? { initialQuery: initialLicences.query } : {})}
        {...(initialLicences?.pkg ? { initialPackage: initialLicences.pkg } : {})}
      />
    );
  }

  const commandsHeading = !own && computerName ? `On ${computerName}` : "On this computer";

  return (
    <>
      <SettingsCard>
        <div className="about-identity">
          <div className="about-identity-head">
            <Icon name="matter" className="about-mark" />
            <span className="about-name">Matter</span>
            <Pill size="xs">Alpha</Pill>
          </div>
          <p className="about-alpha-promise">
            Your conversations and settings are kept when Matter updates. The tools for building
            quarks may still change, and each change is written down.
          </p>
        </div>
        <HeldWhileAway>
          <MatterPanel
            view={updates}
            applying={applying}
            away={away}
            {...(onApply ? { onApply } : {})}
            {...(onLeaveTestBuilds ? { onLeaveTestBuilds } : {})}
            onDownload={onDownload}
            onCheck={onCheck}
          />
        </HeldWhileAway>
        {inApp && (
          <AboutLinkRow
            settingId="phoneApps"
            title="Phone apps"
            description="Use Matter on iPhone or Android."
            icon="ownWindow"
            ariaLabel="Phone apps — Use Matter on iPhone or Android"
            onClick={() => openExternal(MATTER_PHONE_APPS_URL)}
          />
        )}
      </SettingsCard>

      <CommandsSection
        heading={commandsHeading}
        state={commands}
        onRetry={() => setCommandsAttempt((count) => count + 1)}
        {...(onAsk ? { onAsk } : {})}
      />

      <PrivacySection openExternal={openExternal} />

      <SettingsCard title="Source and licences">
        <HeldWhileAway>
          <AboutLinkRow
            settingId="licences"
            buttonRef={licencesButton}
            title="Open-source licences"
            description="Matter and the open-source libraries it uses."
            icon="chevronRight"
            ariaLabel="Open-source licences"
            onClick={() => setShowingLicences(true)}
          />
        </HeldWhileAway>
        <AboutLinkRow
          settingId="source"
          title="Source code"
          description="Read the code on GitHub."
          icon="ownWindow"
          ariaLabel="Source code on GitHub"
          onClick={() => openExternal(MATTER_REPO_URL)}
        />
        <AboutLinkRow
          title="Report a bug"
          description="Open a public issue on GitHub."
          icon="ownWindow"
          ariaLabel="Report a bug on GitHub"
          onClick={() => openExternal(MATTER_BUG_URL)}
        />
        <AboutLinkRow
          title="Report a vulnerability"
          description="Report security issues privately, never in a public issue."
          icon="ownWindow"
          ariaLabel="Report a vulnerability privately on GitHub"
          onClick={() => openExternal(MATTER_SECURITY_URL)}
        />
      </SettingsCard>
    </>
  );
}
