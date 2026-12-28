import { useAtomValue } from "@effect/atom-react/Hooks";
import { useMemo } from "react";
import type { Connector } from "../contract/integrations.ts";
import { QuarkIcon } from "../ui/QuarkIcon.tsx";
import { integrationsOf } from "./bridges.ts";
import { ConnectorIcon } from "./settings/ConnectorIcon.tsx";
import { useConnection } from "./shell/connection.tsx";
import { quarksOfAtom } from "./shell/matter-state.ts";

/** The icon of what a check reads on the computer it is drawn for: a quark
 * by its ID, or a connector (`claude/Gmail`), whose logo that computer finds
 * by this name. */
export function SourceIcon({ source }: { source: string }) {
  const connection = useConnection();
  const quarks = useAtomValue(quarksOfAtom(connection?.computer.id ?? ""));
  const bridge = connection ? integrationsOf(connection.matter) : undefined;
  const quark = quarks.find(({ manifest }) => manifest.id === source);
  const item = useMemo<Connector>(
    () => ({
      id: source,
      name: quark?.manifest.title ?? source.slice(source.indexOf("/") + 1),
      ...(quark ? {} : { icon: source }),
      state: "ready",
    }),
    [source, quark],
  );
  if (quark?.iconUrl) return <QuarkIcon url={quark.iconUrl} />;
  return bridge ? <ConnectorIcon item={item} bridge={bridge} /> : null;
}
