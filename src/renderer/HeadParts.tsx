import { ActionMenu, useActionMenu } from "@matter/ui";
import { type WindowFrame as Frame, WindowFrameContext } from "@matter/ui/host";
import { Fragment } from "react";
import { Icon } from "../ui/icons.tsx";
import type { WindowTitle } from "./window-places.ts";

/** The computers whose Matter conversation the window can show, while there
 * is more than one: the one it shows, and which of them is this app's own. */
export interface ComputerChoice {
  value: string;
  options: readonly { value: string; label: string; here: boolean }[];
  onChange(computer: string): void;
}

/** A window's title in words: its quark, then its place, each part between
 * " · " with even room; then the computer it shows, where no control says
 * it. The dot after the quark is the quark's, so a quark that
 * gives way takes it along. Where the computer is said in words, the place
 * and the computer are one part after the quark (`window-title-rest`), which
 * gives way before it: the place first, then the computer. */
export function TitleWords({
  title,
  className,
  computer = false,
}: {
  title: WindowTitle;
  className: string;
  /** Says the computer as words, where no control says it beside them. */
  computer?: boolean;
}) {
  const place = title.place && (
    <span className="window-title-place">
      {title.place.split(" · ").map((part, at) => (
        <Fragment key={part}>
          {at > 0 && <span className="window-title-dot"> · </span>}
          {part}
        </Fragment>
      ))}
    </span>
  );
  const on = computer && title.computer;
  return (
    <span className={className}>
      <span className="window-title-quark">
        {title.quark}
        {title.place && <span className="window-title-dot"> · </span>}
      </span>
      {on ? (
        <span className="window-title-rest">
          {place}
          <span className="window-title-on">
            <span className="window-title-dot"> · </span>
            {title.computer?.name}
          </span>
        </span>
      ) : (
        place
      )}
    </span>
  );
}

/** The computer whose Matter conversation the window shows, at the end of its
 * title: the one part of the title that is a button, opening the computers'
 * menu, this app's own marked. Drawn in the window's layer (`frame`), as its
 * other menus are. */
export function ComputerName({ computer, frame }: { computer: ComputerChoice; frame: Frame }) {
  const menu = useActionMenu();
  const on = computer.options.find((option) => option.value === computer.value)?.label ?? "";
  return (
    <WindowFrameContext.Provider value={frame}>
      <button
        type="button"
        className="window-title-computer"
        aria-label={`Computer: ${on}`}
        {...menu.button}
      >
        <span className="window-title-dot"> · </span>
        <span className="window-title-computer-name">{on}</span>
        <Icon name="chevronDown" />
      </button>
      <ActionMenu
        menu={menu}
        label="Computer"
        groups={[
          computer.options.map((option) => ({
            kind: "choice" as const,
            label: option.label,
            ...(option.here ? { detail: "This computer" } : {}),
            checked: option.value === computer.value,
            onSelect: () => computer.onChange(option.value),
          })),
        ]}
      />
    </WindowFrameContext.Provider>
  );
}

/** Matter's conversation's computer in its tab behind others: the button's
 * words and its chevron's room (`ComputerName`), so the tab is as wide behind
 * as in front. */
export const ComputerNameBehind = ({ name }: { name: string }) => (
  <span className="window-title-computer">
    <span className="window-title-dot"> · </span>
    <span className="window-title-computer-name">{name}</span>
    <Icon name="chevronDown" />
  </span>
);
