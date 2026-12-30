import { RegistryContext } from "@effect/atom-react/RegistryContext";
import {
  type PageName,
  type QuarkPeers,
  QuarkPeersContext,
  useComputerAway,
  type WindowLocation,
  WindowRouteContext,
} from "@matter/ui/host";
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { QuarkClient, QuarkDescriptor, QuarkUiModule } from "../sdk/contracts.ts";
import type { QuarkConversationTarget } from "../sdk/conversations.ts";
import { AwayPlace } from "./AwayWindow.tsx";
import { QuarkContribution, type Runtime } from "./quark-runtime.tsx";
import { sameSource } from "./same-source.ts";
import { wayBackOf, windowDrew } from "./way-back.ts";
import type { WindowId } from "./window-area.ts";

interface QuarkWindowViewProps {
  id: WindowId;
  quark: QuarkDescriptor;
  runtime: Runtime | undefined;
  client: QuarkClient;
  location: WindowLocation | null;
  navigate(id: WindowId, next: WindowLocation): void;
  open(id: WindowId, next: WindowLocation, options?: { readonly mini?: boolean }): void;
  /** Its quark's runs the window may read: its own computer's first. */
  peers: QuarkPeers;
  /** A view of the window reads everywhere now (`useEverywhere`). */
  readsEverywhere: boolean;
  close(id: WindowId): void;
  /** `ui` is the quark's UI as loaded that names the window. */
  name(id: WindowId, given: string | null, at: WindowLocation, ui: object): void;
  /** The view draws `conversation` at `at`, until the answer is called. */
  drawn(
    id: WindowId,
    conversation: QuarkConversationTarget,
    at: WindowLocation | null,
    page?: PageName,
  ): () => void;
  /** The view of the quark's installation failed to render at `at`, or,
   * with null, no longer stands failed there. */
  onViewFailure(
    installation: string,
    id: WindowId,
    at: WindowLocation | null,
    error: Error | null,
  ): void;
  /** Hands the problem to Matter's agent: only for this computer's quarks. */
  onAskToFix?: ((problem: string) => void) | undefined;
  onStartAgain(quarkId: string): void;
  /** Opens its marketplace's update for review: given while it has one. */
  onUpdate?: (quarkId: string) => void;
}

/**
 * A quark's view in one of its windows, at the place Matter holds for it.
 * Drawn again only when what it shows changes: a drag, a divider or another
 * window draws the window area again, never the quarks' views, so every prop
 * is one that stays the same object across those (the callbacks take the
 * window's ID rather than closing over it).
 */
export const QuarkWindowView = memo(function QuarkWindowView({
  id,
  quark,
  runtime,
  client,
  location,
  navigate,
  open,
  peers,
  readsEverywhere,
  close,
  name,
  drawn,
  onViewFailure,
  onAskToFix,
  onStartAgain,
  onUpdate,
}: QuarkWindowViewProps) {
  const quarkId = quark.manifest.id;
  const installation = quark.installation;
  const shown = useKeptCode(quark, runtime, readsEverywhere);
  // The window's name is recorded against its runtime's own UI, as the page reads it.
  const ui = runtime?.ui;
  // A view fails at one place: shown another, or closed, the window draws afresh.
  useEffect(
    () => () => onViewFailure(installation, id, location, null),
    [installation, id, location, onViewFailure],
  );
  const route = useMemo(
    () => ({
      quark: { id: quarkId, installation },
      location,
      navigate: (next: WindowLocation) => navigate(id, next),
      open: (next: WindowLocation, options?: { readonly mini?: boolean }) =>
        open(id, next, options),
      close: () => close(id),
      name: (given: string | null, at: WindowLocation) => ui && name(id, given, at, ui),
      drawn: (conversation: QuarkConversationTarget, page?: PageName) =>
        drawn(id, conversation, location, page),
    }),
    [id, quarkId, installation, location, navigate, open, close, name, drawn, ui],
  );
  const reportRenderError = useCallback(
    (error: Error) => onViewFailure(installation, id, location, error),
    [installation, id, location, onViewFailure],
  );
  const registry = useContext(RegistryContext);
  const away = useComputerAway();
  const { computer, name: computerName } = peers.owner;
  const shownHere = useCallback(() => {
    if (location) windowDrew(registry, id, { computer, at: location });
  }, [registry, id, computer, location]);
  const reload = useCallback(
    () => onViewFailure(installation, id, location, null),
    [installation, id, location, onViewFailure],
  );
  return (
    <WindowRouteContext.Provider value={route}>
      <QuarkPeersContext.Provider value={peers}>
        <QuarkContribution
          mode="view"
          window={id}
          descriptor={quark}
          runtime={shown}
          client={client}
          onRenderError={reportRenderError}
          onReload={reload}
          onShown={shownHere}
          away={away && <AwayPlace name={computerName} back={wayBackOf(registry, id)} />}
          onAskToFix={onAskToFix}
          onStartAgain={onStartAgain}
          {...(onUpdate ? { onUpdate } : {})}
        />
      </QuarkPeersContext.Provider>
    </WindowRouteContext.Provider>
  );
});

/**
 * The runtime a window draws: `runtime`, but with the code it drew last when
 * the window changed installation to one of the same source (`sameSource`)
 * while a view of it reads everywhere (`reads`). Each computer's quark loads
 * its own copy of its code; such a window draws on with the copy it has, so
 * what that code mounted stays mounted, and only what it reads, through the
 * run's port, is the other computer's. The copy is kept with the descriptor
 * it came from, whatever that computer did since. Within one installation
 * (an update or a rebuild in place) and in a window that reads nowhere else,
 * the ready code always draws, drawn afresh as before.
 */
function useKeptCode(
  quark: QuarkDescriptor,
  runtime: Runtime | undefined,
  reads: boolean,
): Runtime | undefined {
  const kept = useRef<{ from: QuarkDescriptor; module: QuarkUiModule } | null>(null);
  const ready = runtime?.phase === "ready" ? runtime : undefined;
  const was = kept.current;
  const keeps =
    reads &&
    ready !== undefined &&
    was !== null &&
    was.from.installation !== quark.installation &&
    was.module !== ready.ui.module &&
    sameSource(was.from, quark);
  const module = keeps ? was.module : ready?.ui.module;
  const from = keeps ? was.from : quark;
  useLayoutEffect(() => {
    if (module) kept.current = { from, module };
  }, [from, module]);
  return useMemo(
    () =>
      ready && module && module !== ready.ui.module
        ? { ...ready, ui: { ...ready.ui, module } }
        : runtime,
    [ready, module, runtime],
  );
}
