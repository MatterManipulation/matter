import { useContext } from "react";
import type { GluonRef } from "../../sdk/gluons.ts";
import { ListState } from "../primitives.tsx";
import { GluonHostContext } from "./host.ts";

export interface GluonBoxProps {
  gluon: GluonRef;
  /** Fill a holder-sized container. The owner handles its content's scrolling. */
  fill?: boolean;
}

/** One owner's live box, without a folding row. Holding it grants no access. */
export function GluonBox({ gluon, fill = false }: GluonBoxProps) {
  const host = useContext(GluonHostContext);
  if (!host) return <ListState tone="muted">Gluons show inside Matter.</ListState>;
  return <host.Box gluon={gluon} fill={fill} framed={false} />;
}
