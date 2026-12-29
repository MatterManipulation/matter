import { type KeyboardEvent, useContext, useEffect, useEffectEvent, useRef } from "react";
import { Icon } from "../icons.tsx";
import { usePopoverMenu } from "../menu.tsx";
import { Risen } from "../sheet.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { ConversationHostContext } from "./host.ts";

/** What the keys reach in the list: its switches that can change, the links
 * to a need's set-up, and Open in Settings. */
const REACHABLE = "button:not(:disabled)";

/**
 * The key to the allowed actions, where Matter's page draws the
 * conversation, while agents may act as the person anywhere: lit, it opens
 * their list in place, as Matter's other menus open. Each switch acts at
 * once and the list stays open for the next; the arrows move between rows,
 * Space turns the one focused, Escape or a press elsewhere closes it, and
 * its last row opens the whole page in Settings. With none on it has
 * nothing to say, and isn't drawn, but an open list stays while the person
 * turns the last one off; closed then, the key goes and the keyboard goes
 * where `onGone` takes it.
 */
export function AllowedKey({ onGone }: { onGone?(): void }) {
  const host = useContext(ConversationHostContext);
  const { open, setOpen, wrap, trigger, close } = usePopoverMenu();
  const list = useRef<HTMLDivElement>(null);
  const allowed = host?.allowed ?? false;
  const gone = useEffectEvent(() => onGone?.());
  // Opening, the first switch that can change takes the keys.
  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(REACHABLE)?.focus({ preventScroll: true });
  }, [open]);
  /** Whether the list was open at the last change: only its closing hands the keyboard on. */
  const wasOpen = useRef(false);
  // Closed with nothing on, the key that had the focus is gone: a press
  // elsewhere that closed it keeps the focus it gave.
  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (closed && !allowed && document.activeElement === document.body) gone();
  }, [open, allowed]);
  if (!host || (!allowed && !open)) return null;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Tab") {
      event.preventDefault();
      close();
      return;
    }
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(REACHABLE)];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const last = items.length - 1;
    const to = {
      ArrowDown: at < 0 || at === last ? 0 : at + 1,
      ArrowUp: at <= 0 ? last : at - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    items[to]?.focus();
    items[to]?.scrollIntoView?.({ block: "nearest" });
  };
  return (
    <span ref={wrap} className="matter-conversation conversation-choice">
      <Tooltip label="Allowed actions">
        <button
          ref={trigger}
          type="button"
          className="conversation-switch conversation-access-key"
          aria-label="Allowed actions"
          aria-haspopup="dialog"
          aria-expanded={open}
          data-on={host.allowed ? "" : undefined}
          onClick={() => setOpen(!open)}
        >
          <Icon name="key" />
        </button>
      </Tooltip>
      {open && (
        <Risen className="matter-conversation" opener={wrap} name="Allowed actions" onClose={close}>
          <div
            ref={list}
            className="matter-menu conversation-menu conversation-allowed-menu"
            role="dialog"
            aria-label="Allowed actions"
            onKeyDown={onKeyDown}
          >
            <div className="conversation-allowed-list">{host.allowedActions(close)}</div>
            <hr className="conversation-menu-rule" />
            <button
              type="button"
              className="matter-menu-item conversation-menu-action"
              onClick={() => {
                close();
                host.openAllowed();
              }}
            >
              <span className="matter-menu-check" aria-hidden="true" />
              <span className="matter-menu-name">Open in Settings</span>
            </button>
          </div>
        </Risen>
      )}
    </span>
  );
}
