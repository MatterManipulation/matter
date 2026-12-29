import {
  ActionMenu,
  Button,
  Icon,
  SettingRow,
  Tooltip,
  useActionMenu,
  useInHand,
} from "@matter/ui";
import { HandRow } from "@matter/ui/host";
import { shownDeviceName } from "../../../contract/computers.ts";
import type { PairedDevice } from "../../../sdk/devices.ts";

/** A paired phone's row (or a browser's, or with Settings at another
 * computer, a computer's let in there): its name, one quiet line with what
 * it is now and the address it last came from, and Remove at its end, but
 * on the computer the page is on, which it would cut off. The line keeps to one line: where both don't
 * fit, the state stays and the address goes to a second line that is never
 * shown, and the line's tooltip says both; in a phone's narrowest pane the
 * state may take two (`devices.css`). In the hand the row is one press, which
 * opens its menu: Remove. */
export function PhoneRow({
  device,
  state,
  onRemove,
}: {
  device: PairedDevice;
  /** What it is now: this device, connected, or when it was last used. */
  state: string;
  /** None for the computer the page is on. */
  onRemove: (() => void) | undefined;
}) {
  const name = shownDeviceName(device);
  const hand = useInHand();
  const menu = useActionMenu();
  const line = device.from === undefined ? state : `${state} · ${device.from}`;
  const words = (
    <span className="devices-line">
      <span className="devices-line-state">{state}</span>
      {device.from !== undefined && (
        <span className="devices-line-from">
          {" · "}
          {device.from}
        </span>
      )}
    </span>
  );
  if (hand)
    return (
      <>
        <HandRow
          {...(onRemove ? menu.button : {})}
          icon={<Icon name="devices" />}
          name={name}
          line={line}
        />
        {onRemove && (
          <ActionMenu
            menu={menu}
            label={name}
            groups={[[{ label: "Remove", icon: "delete", danger: true, onSelect: onRemove }]]}
          />
        )}
      </>
    );
  return (
    <SettingRow
      name={
        <Tooltip label={name}>
          <span className="connections-name">{name}</span>
        </Tooltip>
      }
      description={device.from === undefined ? words : <Tooltip label={line}>{words}</Tooltip>}
    >
      {onRemove && (
        <Button
          size="sm"
          variant="ghost"
          className="connections-revoke"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      )}
    </SettingRow>
  );
}
