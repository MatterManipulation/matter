import type { GluonRef } from "../../sdk/gluons.ts";
import { Icon, type IconName } from "../icons.tsx";
import { Button } from "../primitives.tsx";
import { Tooltip } from "../Tooltip.tsx";

/** A held item's ways, quiet at the end of its head: beside and large, each
 * only where it is given, and into its quark. */
export function GluonWays({
  gluon,
  title,
  size,
  className,
  beside,
  large,
  open,
}: {
  gluon: GluonRef;
  /** Its name now, which its controls say. */
  title: string;
  size: "xs" | "sm";
  className?: string;
  beside?: (() => void) | null;
  large?: (() => void) | null;
  open(): void;
}) {
  const way = (icon: IconName, tip: string, label: string, act?: (() => void) | null) =>
    act && (
      <Tooltip label={tip}>
        <Button
          size={size}
          className={className}
          aria-label={label}
          icon={<Icon name={icon} />}
          onClick={act}
        />
      </Tooltip>
    );
  const quark = gluon.quark.title;
  return (
    <>
      {way("endPanel", "Open beside", `Open ${title} beside`, beside)}
      {way("focus", "Open large", `Open ${title} large`, large)}
      {way("ownWindow", `Open in ${quark}`, `Open ${title} in ${quark}`, open)}
    </>
  );
}
