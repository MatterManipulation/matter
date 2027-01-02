import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { intoDraft, sendFromAfar } from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { QuarkAgentActivity } from "../agent/bridge.ts";
import { type QuarkConversationTarget, targetKey } from "../sdk/conversations.ts";
import type { DesktopBridge, ShownConversation } from "../sdk/desktop.ts";
import { viewsOf } from "../sdk/views.ts";
import type { Device } from "./bridges.ts";
import { connectionOf, type PlacedQuark } from "./connections.ts";
import { engineReadinessOn } from "./conversation-host.tsx";
import { useDrawnConversations } from "./drawn-conversations.ts";
import { fixRequest } from "./QuarkProblem.tsx";
import { quarkActivityAtom } from "./shell/facts.ts";
import { connectionsAtom } from "./shell/registry.tsx";
import {
  conversationOn,
  conversationOpensAtom,
  type OpensOn,
  SHOWN_NOW,
} from "./shell/settings.ts";
import type { usePersonOpens } from "./use-person-opens.ts";
import { type useWindowArea, windowAreaAtom } from "./use-window-area.ts";
import { planReusing } from "./window-requests.ts";

type WindowArea = ReturnType<typeof useWindowArea>;

const MATTER = { kind: "matter" } as const;

/** Where its quark says its window shows an agent's conversation
 * (`AgentDescriptor.opens`), as a request to open that window asks for it. */
const saidPlace = (opens: QuarkAgentActivity["opens"]) =>
  opens && { view: opens.view, params: opens.params ?? {}, item: true as const };

/**
 * Matter's conversation and the quarks' conversations as the person is
 * taken to them: where each window draws one (`useDrawnConversations`),
 * Matter's opened on a computer, and a turn's conversation shown from its
 * notice or card.
 */
export function useConversationOpens({
  registry,
  device,
  own,
  ownId,
  everyQuark,
  windows: { openQuarkWindow },
  opens: { openedForPerson },
}: {
  registry: AtomRegistry.AtomRegistry;
  device: Device;
  /** The page's own computer's bridge, if it has one. */
  own: DesktopBridge | undefined;
  ownId: string;
  everyQuark: readonly PlacedQuark[];
  windows: WindowArea;
  opens: ReturnType<typeof usePersonOpens>;
}) {
  // Matter's conversation, in its own window; the input takes the focus each time it is opened.
  const conversationFocus = useAtomValue(conversationOpensAtom);
  /** Opens Matter's conversation for the person, on the computer asked (`conversationOn`). */
  const openConversation = useAtomSet(conversationOpensAtom);
  // Where each window draws a quark's conversation: a phone keeps it with
  // what it keeps of that conversation, so the window shows it as it opens.
  const conversations = useDrawnConversations((window, conversation, at) => {
    const computer = registry.get(windowAreaAtom).computers[window];
    if (computer !== undefined) device.kept?.placed(computer, conversation, window, at);
  });
  /** Where a quark's conversation on computer `on` opens: where this page drew
   * it last, else where its quark says it is; nowhere known when neither does,
   * once its quark no longer has that view, or shows another conversation there. */
  const placeOf = (conversation: QuarkConversationTarget, on: string) => {
    const key = targetKey(conversation);
    const said = registry.get(quarkActivityAtom(on)).find(({ owner }) => targetKey(owner) === key);
    if (said?.replaced) return undefined;
    const at = conversations.whereIs(conversation) ?? saidPlace(said?.opens);
    const quark = everyQuark.find(
      (each) => each.installation === conversation.installation && each.computer === on,
    );
    return at?.view && quark && !viewsOf(quark.manifest)[at.view] ? undefined : at;
  };
  /** Whether opening a conversation goes to it, and not to its quark's list. */
  const isPlaced = (conversation: ShownConversation, on: string) =>
    conversation.kind === "matter" || placeOf(conversation, on) !== undefined;
  /** A turn's conversation, as its notice, its card or its line opens it: a
   * quark's in the installation it ended in, never another under its ID, at its
   * place (`placeOf`), else, or once its quark no longer has that place, its
   * quark's window, in the hand at its list: what the window showed last is
   * another conversation. One that can't open says why. */
  const showConversation = (conversation: ShownConversation, on: string) => {
    if (conversation.kind === "matter") return openConversation({ computer: on });
    const owner = everyQuark.find(
      (each) => each.installation === conversation.installation && each.computer === on,
    );
    if (!owner) return void toast.error("That conversation's quark was removed.");
    const quark = owner.manifest.id;
    const { computer } = owner;
    const at = placeOf(conversation, on);
    // As a notification takes the person: the quark's window they are in goes there.
    const list = { action: "open", quark, computer, page: "list" } as const;
    let plan = openQuarkWindow(at ? { action: "open", quark, computer, ...at } : list, planReusing);
    if (!plan.ok && at) plan = openQuarkWindow(list, planReusing);
    openedForPerson(plan);
    if (!plan.ok) toast.error(plan.failure.message);
  };
  // A clicked notice of a turn that ended opens its conversation, this
  // computer's: its desktop tells only of its own turns.
  const noticeOpened = useEffectEvent(showConversation);
  useEffect(() => own?.onShowConversation((shown) => noticeOpened(shown, ownId)), [own, ownId]);
  return { conversationFocus, openConversation, conversations, isPlaced, showConversation };
}

/**
 * Asking Matter: its conversation opened with a draft for the person to
 * send, and Ask Matter to fix it, after which the install card steps aside
 * while the conversation is in front.
 */
export function useAskMatter({
  registry,
  conversation: { openConversation },
  workspaceShows,
  windows: { area, open, minimized },
}: {
  registry: AtomRegistry.AtomRegistry;
  conversation: ReturnType<typeof useConversationOpens>;
  /** Whether the first open is over and the windows show. */
  workspaceShows: boolean;
  windows: WindowArea;
}) {
  /** Opens Matter's conversation on the computer asked, with `draft` in its
   * message box for the person to send or change, after what they had typed
   * there: Matter never sends one for them (but the words they typed in the
   * bar, `sendToMatter`), nor drops their words. */
  const askMatter = (on: OpensOn, draft?: string) => {
    const computer = conversationOn(registry, on);
    if (draft && computer !== undefined) intoDraft(computer, MATTER, draft);
    openConversation(computer === undefined ? SHOWN_NOW : { computer });
  };
  /** The person's own words, typed in the mark's bar, sent to Matter at once
   * on the computer `askMatter` would open, its window opened or brought
   * forward: the one place Matter sends for them, as their own box would.
   * What its box holds stays; where they can't go now they wait there. */
  const sendToMatter = (on: OpensOn, words: string) => {
    const computer = conversationOn(registry, on);
    const agent =
      computer === undefined
        ? undefined
        : connectionOf(registry.get(connectionsAtom), computer)?.agent;
    if (computer === undefined || !agent) return askMatter(on, words);
    openConversation({ computer });
    void sendFromAfar(agent, computer, MATTER, words, engineReadinessOn(registry, computer));
  };
  // The windows' views stay the same objects across renders: they ask through this.
  const askMatterRef = useRef(askMatter);
  askMatterRef.current = askMatter;
  /** Ask Matter to fix it opened Matter's conversation, where the person now
   * talks about it: the install card steps aside while it is in front. */
  const [askedMatter, setAskedMatter] = useState(false);
  /** On the computer the problem is: the status is this computer's, an
   * install card's row, a quark's window and Settings' page their own. */
  const askToFix = useCallback((problem: string, on: OpensOn) => {
    setAskedMatter(true);
    askMatterRef.current(on, fixRequest(problem));
  }, []);
  /** Ask Matter to fix it beside one computer's quark, into that computer's
   * conversation: one function per computer for the page's life, so a
   * window's view isn't drawn again for it. */
  const fixOn = useMemo(() => {
    const made = new Map<string, (problem: string) => void>();
    return (computer: string) => {
      const known = made.get(computer);
      if (known) return known;
      const fix = (problem: string) => askToFix(problem, { computer });
      made.set(computer, fix);
      return fix;
    };
  }, [askToFix]);
  const conversationInFront =
    workspaceShows &&
    area.active === "conversation" &&
    open.includes("conversation") &&
    !minimized.includes("conversation");
  useEffect(() => {
    if (!conversationInFront) setAskedMatter(false);
  }, [conversationInFront]);
  return { askMatter, sendToMatter, askedMatter, askToFix, fixOn, conversationInFront };
}
