import { type CSSProperties, useEffect, useState } from "react";
import type { Connector, IntegrationsBridge } from "../../contract/integrations.ts";
import { useOnScreen } from "../../ui/on-screen.ts";
import { initialsOf, turnOf } from "./connections/cards.ts";

// The row belongs to one list on one computer. A refresh gives it a new
// identity, while switching tabs can reuse its already loaded artwork.
const loaded = new WeakMap<Connector, string>();

function Artwork({ item, bridge }: { item: Connector; bridge: IntegrationsBridge }) {
  const { name, icon } = item;
  const [element, setElement] = useState<HTMLSpanElement | null>(null);
  const local = icon?.startsWith("data:image/");
  const [src, setSrc] = useState<string | null | undefined>(() =>
    local ? icon : loaded.get(item),
  );
  const visible = useOnScreen(icon && src === undefined ? element : null);
  useEffect(() => {
    if (!icon || !visible || src !== undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    bridge.icon(icon, signal).then(
      (result) => {
        if (signal.aborted) return;
        if (result) loaded.set(item, result);
        setSrc(result);
      },
      () => {
        if (!signal.aborted) setSrc(null);
      },
    );
    return () => controller.abort();
  }, [bridge, icon, item, src, visible]);
  // Use only an image context for artwork, including SVG.
  if (src?.startsWith("data:image/"))
    return (
      <img
        alt=""
        className="integration-icon"
        src={src}
        draggable={false}
        onError={() => setSrc(null)}
      />
    );
  return (
    <span
      ref={setElement}
      className="integration-icon integration-initials"
      aria-hidden="true"
      style={{ "--integration-turn": turnOf(name) } as CSSProperties}
    >
      {initialsOf(name)}
    </span>
  );
}

export function ConnectorIcon(props: { item: Connector; bridge: IntegrationsBridge }) {
  return <Artwork key={props.item.icon} {...props} />;
}
