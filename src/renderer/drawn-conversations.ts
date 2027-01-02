import type { PageName, WindowLocation } from "@matter/ui/host";
import { useState } from "react";
import { type QuarkConversationTarget, targetKey } from "../sdk/conversations.ts";
import type { WindowId } from "./window-area.ts";
import type { OpenRequest } from "./window-requests.ts";

/** Told each time a window draws a quark's conversation, where it is. */
type Placed = (
  window: WindowId,
  conversation: QuarkConversationTarget,
  at: WindowLocation | null,
) => void;

interface Drawn {
  readonly key: string;
  /** The page of the hand it is on, none where its window has none. */
  readonly page: PageName | undefined;
}

/**
 * Which quark conversations each window draws now (`AgentConversation`
 * says so through its window's route), and the place each was drawn last:
 * a card for one stays away while a window drawing it is in front, at the
 * page of the hand that draws it, and its Open comes back to that place and
 * page, or to the window drawing it (`whereIs`). Read only when a card arrives
 * or opens, so it is kept outside React's state. `placed` hears each as it is
 * drawn.
 */
function drawnConversations(placed?: Placed) {
  /** Per window, each conversation's key and page, as many times as it is drawn there.
   * `last` keeps one place per conversation drawn since the page loaded, a
   * removed quark's too: a few bytes each, gone with the page. */
  const now = new Map<WindowId, readonly Drawn[]>();
  const last = new Map<string, WindowLocation & { readonly page?: PageName }>();
  return {
    drawn(
      window: WindowId,
      conversation: QuarkConversationTarget,
      at: WindowLocation | null,
      page?: PageName,
    ) {
      const key = targetKey(conversation);
      const drawing: Drawn = { key, page };
      placed?.(window, conversation, at);
      now.set(window, [...(now.get(window) ?? []), drawing]);
      if (at) last.set(key, page ? { ...at, page } : at);
      return () => {
        const left = (now.get(window) ?? []).filter((each) => each !== drawing);
        if (left.length) now.set(window, left);
        else now.delete(window);
      };
    },
    /** Whether `window` draws it, on whichever page, or where `shown` is the
     * page it shows, there: one outside every page shows with each. */
    drawsIn: (window: WindowId, conversation: QuarkConversationTarget, shown?: PageName) =>
      now
        .get(window)
        ?.some(
          ({ key, page }) => key === targetKey(conversation) && (!shown || !page || page === shown),
        ) ?? false,
    /** How a request to open its quark's window asks for `conversation`: at the
     * place and page it was drawn last, else in the window that draws it now;
     * nothing where this page never drew it. */
    whereIs(
      conversation: QuarkConversationTarget,
    ): Pick<OpenRequest, "view" | "params" | "window" | "item" | "page"> | undefined {
      const key = targetKey(conversation);
      const at = last.get(key);
      if (at) return at;
      for (const [window, drawing] of now) {
        const one = drawing.find((each) => each.key === key);
        if (one) return { window, item: true, ...(one.page ? { page: one.page } : {}) };
      }
      return undefined;
    },
  };
}

/** One registry for the window's life, `placed` hearing what it draws. */
export const useDrawnConversations = (placed?: Placed) =>
  useState(() => drawnConversations(placed))[0];
