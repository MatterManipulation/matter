import { useContext, useEffect, useRef, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { GluonChip } from "../gluons/GluonChip.tsx";
import { useHeldItem } from "../gluons/held-item.tsx";
import { GluonHostContext, type GluonShowing, useGluonShowings } from "../gluons/host.ts";
import { LargeContext } from "../gluons/large.ts";
import { Icon } from "../icons.tsx";
import { useOnScreen } from "../on-screen.ts";
import { Button } from "../primitives.tsx";
import { Tooltip } from "../Tooltip.tsx";

const OPENING: GluonShowing = { state: "opening" };

/** One tab's chip in the pane's head, reading its own held state. */
function BesideTabChip({
  gluon,
  showing,
  front,
  onSelect,
}: {
  gluon: GluonRef;
  showing: GluonShowing;
  front: boolean;
  onSelect(): void;
}) {
  const item = useHeldItem(gluon, showing, front);
  const tab = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (front) tab.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [front]);
  return (
    <span ref={tab} className="conversation-held-tab">
      <GluonChip gluon={gluon} item={item} pressed={front} onPress={onSelect} />
    </span>
  );
}

/**
 * Held items beside a conversation, where a side question shows: each item
 * opened beside stays as a tab in the pane's head (its `GluonChip`, the front
 * one pressed), with one set of ways at the right for the front item (Open
 * large, Open in its quark, Close) and only the front item's view mounted.
 * All tabs are watched together while the pane is on screen, so back tabs
 * keep their status, waiting mark and `newer` updates. While the front item
 * shows large over the conversation its box stays out of the panel so it is
 * drawn in one place at a time, and returns when large closes.
 */
export function HeldBeside({
  tabs,
  front,
  onSelect,
  onClose,
  onNewer,
}: {
  tabs: readonly GluonRef[];
  front: number;
  onSelect(index: number): void;
  onClose(): void;
  onNewer(key: string, id: string): void;
}) {
  const host = useContext(GluonHostContext);
  const large = useContext(LargeContext);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const showings = useGluonShowings(tabs, useOnScreen(panel));
  useEffect(() => {
    for (const gluon of tabs) {
      const key = gluonKey(gluon);
      const showing = showings.get(key);
      if (showing?.state === "live" && showing.newer !== undefined && showing.newer !== gluon.id) {
        onNewer(key, showing.newer);
      }
    }
  }, [tabs, showings, onNewer]);
  const active = tabs[front] ?? tabs[0];
  const frontKey = active ? gluonKey(active) : undefined;
  if (!host || !active || frontKey === undefined) return null;
  const frontShowing = showings.get(frontKey);
  const frontLive = frontShowing?.state === "live" ? frontShowing : undefined;
  const frontTitle = frontLive?.title ?? active.title;
  const largeNow = large?.shown === frontKey;
  return (
    <aside ref={setPanel} className="matter-conversation conversation-side" aria-label={frontTitle}>
      <header className="conversation-side-header conversation-held-header">
        <div className="conversation-held-tabs">
          {tabs.map((gluon, index) => {
            const key = gluonKey(gluon);
            return (
              <BesideTabChip
                key={key}
                gluon={gluon}
                showing={showings.get(key) ?? OPENING}
                front={index === front}
                onSelect={() => onSelect(index)}
              />
            );
          })}
        </div>
        <span className="conversation-held-ways">
          {large && (
            <Tooltip label="Open large">
              <Button
                size="sm"
                aria-label={`Open ${frontTitle} large`}
                icon={<Icon name="focus" />}
                onClick={() => large.open(active)}
              />
            </Tooltip>
          )}
          <Tooltip label={`Open in ${active.quark.title}`}>
            <Button
              size="sm"
              aria-label={`Open ${frontTitle} in ${active.quark.title}`}
              icon={
                // A box with an arrow out of it: its own window.
                <Icon name="ownWindow" />
              }
              onClick={() => host.open(active)}
            />
          </Tooltip>
          <Tooltip label="Close">
            <Button
              size="sm"
              aria-label={`Close ${frontTitle}`}
              icon={<Icon name="close" />}
              onClick={onClose}
            />
          </Tooltip>
        </span>
      </header>
      <div className="conversation-held-view">
        {!largeNow && <host.Box key={frontKey} gluon={active} fill />}
      </div>
    </aside>
  );
}
