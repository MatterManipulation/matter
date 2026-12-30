import type { WindowLocation } from "@matter/ui/host";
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

/**
 * Which quark conversations each window draws now (`AgentConversation`
 * says so through its window's route), and the place each was drawn last:
 * a card for one stays away while a window drawing it is in front, and its
 * Open comes back to that place, or to the window drawing it (`whereIs`). Read only when a card arrives or opens, so
 * it is kept outside React's state. `placed` hears each as it is drawn.
 */
function drawnConversations(placed?: Placed) {
  /** Per window, each conversation's key, as many times as it is drawn there.
   * `last` keeps one place per conversation drawn since the page loaded, a
   * removed quark's too: a few bytes each, gone with the page. */
  const now = new Map<WindowId, readonly string[]>();
  const last = new Map<string, WindowLocation>();
  return {
    drawn(window: WindowId, conversation: QuarkConversationTarget, at: WindowLocation | null) {
      const key = targetKey(conversation);
      placed?.(window, conversation, at);
      now.set(window, [...(now.get(window) ?? []), key]);
      if (at) last.set(key, at);
      return () => {
        const keys = now.get(window) ?? [];
        const index = keys.indexOf(key);
        const left = index < 0 ? keys : keys.toSpliced(index, 1);
        if (left.length) now.set(window, left);
        else now.delete(window);
      };
    },
    drawsIn: (window: WindowId, conversation: QuarkConversationTarget) =>
      now.get(window)?.includes(targetKey(conversation)) ?? false,
    /** How a request to open its quark's window asks for `conversation`: at the
     * place it was drawn last, else in the window that draws it now; nothing
     * where this page never drew it. */
    whereIs(
      conversation: QuarkConversationTarget,
    ): Pick<OpenRequest, "view" | "params" | "window" | "item"> | undefined {
      const key = targetKey(conversation);
      const at = last.get(key);
      if (at) return at;
      const window = [...now].find(([, keys]) => keys.includes(key))?.[0];
      return window === undefined ? undefined : { window, item: true };
    },
  };
}

/** One registry for the window's life, `placed` hearing what it draws. */
export const useDrawnConversations = (placed?: Placed) =>
  useState(() => drawnConversations(placed))[0];
