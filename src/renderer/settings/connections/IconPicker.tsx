import { Icon, Tooltip, type usePopoverMenu } from "@matter/ui";
import { ComputerGlyph, HandContext } from "@matter/ui/host";
import { type CSSProperties, useContext } from "react";
import {
  COMPUTER_ICON_LABELS,
  COMPUTER_ICONS,
  type ComputerIcon as ComputerIconKind,
  detectedIcon,
} from "../../../sdk/computer-icons.ts";
import { initialsOf, turnOf } from "./cards.ts";

/** What `usePopoverMenu` answers, handed in so a card's "…" menu can open
 * the same picker as pressing its tile. */
type IconPickerMenu = ReturnType<typeof usePopoverMenu>;

/**
 * A computer's icon tile on Settings → Connections: its glyph on a colour of
 * its own, turned from the theme's accent by its ID, or its initials where
 * the computer never said an icon. While its computer is reachable and knows
 * icons (`menu` and `onPick`), pressing the tile opens the seven-kind picker
 * with the current kind checked and its system's default marked `Default`.
 */
export function ComputerIcon({
  id,
  name,
  icon,
  platform,
  menu,
  onPick,
}: {
  id: string;
  name: string;
  icon: ComputerIconKind | undefined;
  platform?: string | undefined;
  menu?: IconPickerMenu | undefined;
  onPick?: ((next: ComputerIconKind) => void) | undefined;
}) {
  const hand = useContext(HandContext);
  const style = { "--connections-turn": turnOf(id) } as CSSProperties;
  if (!menu || !onPick || icon === undefined) {
    return (
      <span className="connections-icon" aria-hidden="true" style={style}>
        {icon ? <ComputerGlyph icon={icon} /> : initialsOf(name)}
      </span>
    );
  }
  const defaultIcon = platform === undefined ? undefined : detectedIcon(platform);
  return (
    <span ref={menu.wrap} className="matter-menu-field connections-icon-field">
      <Tooltip label="Change icon">
        <button
          ref={menu.trigger}
          type="button"
          className="connections-icon connections-icon-button"
          aria-label={`Change icon for ${name}`}
          aria-haspopup="menu"
          aria-expanded={menu.open}
          style={style}
          onClick={() => menu.setOpen(!menu.open)}
        >
          <ComputerGlyph icon={icon} />
        </button>
      </Tooltip>
      {menu.open && (
        <div
          role="menu"
          aria-label={`Icon for ${name}`}
          className="matter-menu connections-icon-menu"
          onKeyDown={menu.onKeyDown}
        >
          {COMPUTER_ICONS.map((kind) => (
            <button
              key={kind}
              type="button"
              role="menuitemradio"
              aria-checked={kind === icon}
              className="matter-menu-item connections-icon-option"
              onClick={(event) => {
                if ((event.nativeEvent as Partial<PointerEvent>).pointerType === "touch")
                  hand.touched("tap");
                menu.close();
                if (kind !== icon) onPick(kind);
              }}
            >
              <span className="matter-menu-check" aria-hidden="true">
                {kind === icon && <Icon name="check" />}
              </span>
              <ComputerGlyph icon={kind} />
              <span className="matter-menu-name">{COMPUTER_ICON_LABELS[kind]}</span>
              {kind === defaultIcon && <span className="connections-icon-default">Default</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
