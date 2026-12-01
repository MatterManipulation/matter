import { Button, Icon, Tooltip } from "@matter/ui";
import {
  PlacesContext,
  QuarkPeersContext,
  type WindowLocation,
  type WindowRoute,
  WindowRouteContext,
} from "@matter/ui/host";
import {
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Computer } from "../contract/computers.ts";
import {
  type CallTool,
  type CardShowing,
  type CardSurfaceProps,
  cardShowing,
  type OpenedWindow,
  type ToolCard,
} from "../sdk/cards.ts";
import type {
  GluonSurfaceProps,
  QuarkClient,
  QuarkDescriptor,
  QuarkRun,
} from "../sdk/contracts.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { failureError, invalidInput } from "../sdk/errors.ts";
import type { GluonRef } from "../sdk/gluons.ts";
import { isJsonValue } from "../sdk/json.ts";
import { standingWords } from "../sdk/quark-standing.ts";
import { serviceAddress } from "../sdk/routes.ts";
import { TOOLS_SERVICE } from "../sdk/tool-names.ts";
import { useOnScreen } from "../ui/on-screen.ts";
import { WaitingLine } from "../ui/waiting.tsx";
import { heldPeers, unplaced } from "./quark-peers.ts";
import {
  ContributionBoundary,
  type LoadedUi,
  QuarkScope,
  type Runtime,
  showing,
} from "./quark-runtime.tsx";
import { useSeenQuark } from "./SeenQuarks.tsx";
import { parseToolAnswer } from "./view-slot-schema.ts";

/** What Matter's page knows of its own computer's quarks, for the views it
 * draws outside their windows: calls' cards and held gluons. */
export interface SlotPlace {
  quarks: readonly QuarkDescriptor[];
  /** Every quark UI's runtime, by installation. */
  runtimes: Readonly<Record<string, Runtime>>;
  /** This computer, which every card and gluon drawn here lives on. */
  computer: Pick<Computer, "id" | "name" | "icon">;
  /** Whether the person looking is at it (Matter's own window of it): what
   * `useHere` answers in a card or a gluon drawn here. */
  here: boolean;
  /** The client a quark's UI is handed, by its installation. */
  client(installation: string): QuarkClient;
  /** Brings the person to the quark's window, at `at` when given: the
   * quark on this computer, or on `computer`, another, by its ID. */
  open(quarkId: string, at?: WindowLocation, computer?: string): void;
  /** Turns the quark on, as Settings does; settles once Matter has taken it,
   * having told the person if it couldn't. */
  turnOn(quarkId: string): Promise<void>;
  /** One of the quark's tools, called as its window calls it, in `run`: the
   * run that drew what calls it. */
  callTool(quarkId: string, run: number, ...call: Parameters<CallTool>): ReturnType<CallTool>;
}
export const SlotPlaceContext = createContext<SlotPlace | null>(null);

/** A quark view drawn outside its window: a call's card, fed the call's
 * input and result, or a held gluon, fed its ID. */
export type SlotView = { kind: "card"; card: ToolCard } | { kind: "gluon"; gluon: GluonRef };

/** What a slot shows: its quark's view itself, or why not, which leaves
 * nothing stale on screen. */
export type SlotShowing =
  | {
      kind: "card";
      quark: QuarkDescriptor;
      ui: LoadedUi;
      /** The run its UI is bound to: the card calls this run, and a new one draws it again. */
      run: QuarkRun;
      Card: ComponentType<CardSurfaceProps>;
      data: Exclude<CardShowing, { kind: "too-large" }>;
      call: ToolCard["call"];
      caller: ToolCard["caller"];
    }
  | {
      kind: "gluon";
      quark: QuarkDescriptor;
      ui: LoadedUi;
      Gluon: ComponentType<GluonSurfaceProps>;
      id: string;
    }
  /** It shows once the quark is up: a wait, shown at once. */
  | { kind: "waiting"; text: string }
  /** The quark is turned off: the person may turn it on. */
  | { kind: "off"; text: string }
  /** Its binding lost its state: Reload binds it again. */
  | { kind: "lost"; text: string; reload: () => void }
  | { kind: "missing"; text: string };
type Unshown = Extract<SlotShowing, { kind: "waiting" | "off" | "lost" | "missing" }>;

/** What the slot of `view` shows, given its quark as installed and loaded now. */
export function slotShowing(
  view: SlotView,
  quark: QuarkDescriptor | undefined,
  runtime: Runtime | undefined,
): SlotShowing {
  if (view.kind === "card") {
    const { card } = view;
    const { title } = card.quark;
    if (!quark) return { kind: "missing", text: `${title} was removed.` };
    if (!quark.manifest.cards?.[card.view])
      return { kind: "missing", text: `${title} can no longer show this.` };
    const data = cardShowing(card);
    if (data.kind === "too-large")
      return { kind: "missing", text: "This step was too large to show." };
    const drawn = uiOf(quark, runtime);
    if (drawn.kind !== "drawn") return drawn;
    const { ui, run } = drawn;
    const Card = ui.module.default.cards?.[card.view];
    if (!Card) return { kind: "missing", text: `${title} can't show this.` };
    return { kind: "card", quark, ui, run, Card, data, caller: card.caller, call: card.call };
  }
  const { gluon } = view;
  const { title } = gluon.quark;
  // Another installation under the same ID is another quark, whose items these aren't.
  if (quark?.installation !== gluon.quark.installation)
    return { kind: "missing", text: `${title} was removed.` };
  if (!quark.manifest.gluons?.[gluon.kind])
    return { kind: "missing", text: `${title} no longer offers this.` };
  const drawn = uiOf(quark, runtime);
  if (drawn.kind !== "drawn") return drawn;
  const { ui } = drawn;
  const Gluon = ui.module.default.gluons?.[gluon.kind];
  if (!Gluon) return { kind: "missing", text: `${title} can't show this.` };
  return { kind: "gluon", quark, ui, Gluon, id: gluon.id };
}

/** The quark's UI as it runs now, or why it can't draw, as its windows say
 * it: drawn only while the quark runs and is bound to its run, so it mounts
 * afresh after a restart, which it waits through as a window does. */
function uiOf(
  quark: QuarkDescriptor,
  runtime: Runtime | undefined,
): { kind: "drawn"; ui: LoadedUi; run: QuarkRun } | Unshown {
  const { title } = quark.manifest;
  if (quark.status === "disabled") return { kind: "off", text: `${standingWords.off(title)}.` };
  const shown = showing(quark, runtime, { mode: "slot" });
  if (shown.kind === "ready") return { kind: "drawn", ui: shown.ui, run: shown.run };
  if (shown.kind === "loading")
    return { kind: "waiting", text: standingWords.wait(shown.wait, title) };
  return typeof shown.reload === "function"
    ? { kind: "lost", text: `${shown.heading}.`, reload: shown.reload }
    : { kind: "missing", text: `${shown.heading}.` };
}

/** Where the owner's window shows `gluon`: its kind's place, with the item's
 * ID in the kind's param; none while `quark`, its owner as installed now,
 * isn't that installation or no longer offers the kind. */
export function gluonPlace(
  gluon: GluonRef,
  quark: QuarkDescriptor | undefined,
): WindowLocation | undefined {
  if (quark?.installation !== gluon.quark.installation) return undefined;
  const kind = quark.manifest.gluons?.[gluon.kind];
  return kind && { view: kind.place, params: { [kind.param]: gluon.id } };
}

/** A call's card, drawn by its quark's UI in Matter's page, under the
 * call, whose step row holds its way to the quark's window (`CardOpener`). */
export function QuarkCard({ card }: { card: ToolCard }) {
  return <ViewSlot view={{ kind: "card", card }} />;
}

/** A call's way to its quark's window, at the end of the call's own step
 * row, as the same quiet icon as a held card's Open in <quark>. A window the
 * call opened opens where the person is, at its place, wherever that isn't
 * the computer's own window, where it opened; a press there is the person's
 * own open, and a refusal says why. Otherwise its card's quark's window:
 * while the quark runs or starts, has a window, and it isn't the window
 * drawing it. */
export function CardOpener({ card, opened }: { card?: ToolCard; opened?: OpenedWindow }) {
  const place = useContext(SlotPlaceContext);
  // The actual window's owner stays the same through nested quark views;
  // their component scopes name the view's owner instead.
  const route = useContext(WindowRouteContext);
  if (place && opened && !place.here)
    return (
      <OpenIn
        title={opened.quark.title}
        open={() => place.open(opened.quark.id, opened.at, opened.computer)}
      />
    );
  if (!card) return null;
  const owner = card.quark;
  const quark = place?.quarks.find((each) => each.manifest.id === owner.id);
  if (!place || !quark?.manifest.window) return null;
  const shown = slotShowing({ kind: "card", card }, quark, place.runtimes[quark.installation]);
  const here = route?.quark?.id === owner.id && route.quark.installation === quark.installation;
  if (here || !(quark.status === "ready" || shown.kind === "waiting")) return null;
  return <OpenIn title={quark.manifest.title} open={() => place.open(owner.id)} />;
}

function OpenIn({ title, open }: { title: string; open: () => void }) {
  return (
    <Tooltip label={`Open in ${title}`}>
      <Button
        size="xs"
        className="conversation-tool-open"
        aria-label={`Open in ${title}`}
        icon={<Icon name="ownWindow" />}
        onClick={open}
      />
    </Tooltip>
  );
}

/** A held gluon, drawn by its owner's UI wherever it is held: what holds it
 * gives the way to the owner's window, and says when it frames it. */
export function QuarkGluon({
  gluon,
  fill = false,
  framed = true,
}: {
  gluon: GluonRef;
  fill?: boolean;
  framed?: boolean;
}) {
  const box = <ViewSlot view={{ kind: "gluon", gluon }} fill={fill} framed={framed} />;
  return (
    <div className="quark-gluon" data-fill={fill || undefined}>
      {box}
    </div>
  );
}

/** One of a quark's views outside its window, or why it can't show. Its
 * view draws in a frame that stays through a wait, at the size the view last
 * drew at, so a restart or a new build moves nothing around it. What holds
 * it gives the way to the quark's window. */
function ViewSlot({
  view,
  fill = false,
  framed = true,
}: {
  view: SlotView;
  fill?: boolean;
  framed?: boolean;
}) {
  const place = useContext(SlotPlaceContext);
  const [turning, setTurning] = useState(false);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const owner = view.kind === "card" ? view.card.quark : view.gluon.quark;
  const quark = place?.quarks.find((each) => each.manifest.id === owner.id);
  const shown = place && slotShowing(view, quark, quark && place.runtimes[quark.installation]);
  const client = quark && place?.client(quark.installation);
  const drawn = (shown?.kind === "card" || shown?.kind === "gluon") && client !== undefined;
  const onScreen = useOnScreen(view.kind === "gluon" ? frame : null);
  useSeenQuark(view.kind === "gluon" && drawn ? owner.id : undefined, onScreen);
  useHeldSize(frame, drawn, fill);
  if (!place || !shown) return null;
  const turnOn = async () => {
    setTurning(true);
    try {
      await place.turnOn(owner.id);
    } finally {
      setTurning(false);
    }
  };
  const waiting = shown.kind === "waiting";
  return (
    <>
      {shown.kind === "card" || shown.kind === "gluon" || waiting ? (
        (waiting || client) && (
          <div ref={setFrame} className="quark-slot-view">
            {shown.kind === "waiting" ? (
              <WaitingLine>{shown.text}</WaitingLine>
            ) : (
              client && (
                // Drawn again by each run: what one run drew never calls the next.
                <DrawnView
                  key={shown.kind === "card" ? String(shown.run) : undefined}
                  quark={shown.quark}
                  ui={shown.ui}
                  computer={place.computer}
                  here={place.here}
                >
                  {shown.kind === "card" ? (
                    <shown.Card
                      client={client}
                      input={shown.data.input}
                      {...(shown.data.kind === "answered" ? { result: shown.data.result } : {})}
                      caller={shown.caller}
                      {...(shown.call ? { call: { id: shown.call } } : {})}
                      callTool={cardCall(place, owner.id, shown.run)}
                    />
                  ) : (
                    <shown.Gluon
                      client={client}
                      id={shown.id}
                      // Small boxes are for looking; holder-sized panes are for using.
                      place={fill ? "pane" : "preview"}
                      framed={framed}
                      open={(at) => place.open(owner.id, at)}
                    />
                  )}
                </DrawnView>
              )
            )}
          </div>
        )
      ) : (
        <p className="quark-slot-state" role={turning ? "status" : undefined}>
          {turning && shown.kind === "off" ? `Turning on ${owner.title}…` : shown.text}
          {shown.kind === "off" && !turning && (
            <Button size="xs" variant="ghost" onClick={() => void turnOn()}>
              Turn on
            </Button>
          )}
          {shown.kind === "lost" && (
            <Button size="xs" variant="ghost" onClick={shown.reload}>
              Reload
            </Button>
          )}
        </p>
      )}
    </>
  );
}

/** Holds `frame`, while what it draws waits, at the size it last drew at:
 * at least its height, and its width, which a holder that fits its content,
 * as a message does, keeps too, never wider than the holder. The size is
 * measured as it changes and set on the frame itself, so the quark's view
 * isn't drawn again for each change. */
function useHeldSize(frame: HTMLElement | null, drawn: boolean, fill: boolean) {
  const size = useRef<{ width: number; height: number } | undefined>(undefined);
  useLayoutEffect(() => {
    if (!frame) return;
    const held = drawn || fill ? undefined : size.current;
    frame.style.minHeight = held ? `${held.height}px` : "";
    frame.style.width = held ? `${held.width}px` : "";
    frame.style.maxWidth = held ? "100%" : "";
    if (fill || !drawn || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.borderBoxSize[0];
      if (box?.blockSize) size.current = { width: box.inlineSize, height: box.blockSize };
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame, drawn, fill]);
}

/** The quark's own view, in its scope: its styles, its services, and its
 * own boundary, so a failed drawing stays in its place with Try again. It is
 * held, never the window that holds it, through what every quark's bundle
 * reads of the page: on this computer (`heldPeers`), with no place to move
 * (`PlacesContext`) and the route only as whose window it is, so nothing it
 * draws names, moves or records itself as that window's. */
function DrawnView({
  quark,
  ui,
  computer,
  here,
  children,
}: {
  quark: QuarkDescriptor;
  ui: LoadedUi;
  computer: SlotPlace["computer"];
  here: boolean;
  children: ReactNode;
}) {
  const { title } = quark.manifest;
  const { installation } = quark;
  const peers = useMemo(
    () => heldPeers(computer, installation, here, ui.port),
    [computer, installation, here, ui.port],
  );
  const window = useContext(WindowRouteContext)?.quark;
  const route = useMemo(
    (): WindowRoute => ({
      ...(window ? { quark: window } : {}),
      location: null,
      navigate: unplaced,
      open: unplaced,
    }),
    [window],
  );
  return (
    <ContributionBoundary quark={quark.installation} title={title} retry>
      <QuarkScope quark={quark} port={ui.port} className="quark-slot-content">
        <QuarkPeersContext.Provider value={peers}>
          <WindowRouteContext.Provider value={route}>
            <PlacesContext.Provider value={null}>{children}</PlacesContext.Provider>
          </WindowRouteContext.Provider>
        </QuarkPeersContext.Provider>
      </QuarkScope>
    </ContributionBoundary>
  );
}

/** How a card drawn in `run` calls its quark's tools: in that run alone. A
 * quark with no backend has no run, and nothing it draws reaches one. */
const cardCall =
  (place: SlotPlace, quark: string, run: QuarkRun): CallTool =>
  (...call) =>
    run === "none"
      ? Promise.reject(failureError({ code: "UNKNOWN_METHOD", message: `${quark} has no backend` }))
      : place.callTool(quark, run, ...call);

/** One of a quark's tools, called as its window calls a service: on the
 * service its tools are served on, through Matter's checks of the tool, for
 * `run`, the run that drew its caller, which main refuses once the quark has
 * started again. */
export async function callQuarkTool(
  bridge: Pick<DesktopBridge, "call">,
  quark: string,
  run: number,
  ...[name, input = {}, signal = NOT_STOPPED]: Parameters<CallTool>
): ReturnType<CallTool> {
  signal.throwIfAborted();
  if (!isJsonValue(input)) throw invalidInput(name, "input must be JSON");
  const reply = await bridge.call(
    quark,
    { service: serviceAddress(quark, { name: TOOLS_SERVICE }), member: name, input, run },
    signal,
  );
  if (!reply.ok) throw failureError(reply.error);
  return parseToolAnswer(reply.value) as Awaited<ReturnType<CallTool>>;
}

/** The signal of a tool call its caller can't stop. */
const NOT_STOPPED = new AbortController().signal;
