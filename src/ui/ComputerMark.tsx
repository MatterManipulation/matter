import type { ComputerIcon } from "../sdk/computer-icons.ts";
import { Icon, type IconName } from "./icons.tsx";
import { Tooltip } from "./Tooltip.tsx";

/** The glyph each kind of computer is drawn with. */
const GLYPH: Readonly<Record<ComputerIcon, IconName>> = {
  server: "server",
  cloud: "cloud",
  linux: "linux",
  desktop: "desktop",
  laptop: "laptop",
  "mac-mini": "miniPc",
  "mac-studio": "workstation",
};

/** A computer's icon beside words that name it, so it says nothing to a
 * screen reader: `OnEach`'s heading, a picker's row. */
export function ComputerGlyph({ icon }: { icon: ComputerIcon }) {
  return <Icon name={GLYPH[icon]} />;
}

/**
 * A computer's icon standing alone at a row's size, where its name isn't
 * written (a row's corner, beside its agent's icon): its name is its
 * accessible name and its tooltip. Give it what `useComputer` or an entry
 * of `useEverywhere` says of the computer.
 */
export function ComputerMark({
  computer,
}: {
  computer: { readonly name: string; readonly icon: ComputerIcon };
}) {
  return (
    <Tooltip label={computer.name}>
      <span className="matter-computer-mark" role="img">
        <ComputerGlyph icon={computer.icon} />
      </span>
    </Tooltip>
  );
}
