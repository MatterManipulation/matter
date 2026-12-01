import { useAtomValue } from "@effect/atom-react/Hooks";
import { Button, Icon, ModalBackdrop, ModalPanel, Tooltip } from "@matter/ui";
import { useCallback, useId } from "react";
import { preference } from "../sdk/preferences.ts";
import type { Connection } from "./connections.ts";
import { MatterLogLines, QuarkLog } from "./QuarkLog.tsx";
import { quarksOfAtom } from "./shell/matter-state.ts";
import { viewPreferencesAtom } from "./shell/preferences.ts";

/** The log on `connection`'s computer that holds what a failure nobody
 * declared left there, over the page, for a person not at it: a quark's own
 * (`quark`, its ID), where its handlers' bugs go, else the end of Matter's.
 * Named for the one it shows. Its close control, Escape and a press outside
 * close it. */
export function LogSheet({
  connection,
  quark,
  onClose,
}: {
  connection: Connection;
  quark: string | null;
  onClose: () => void;
}) {
  const heading = useId();
  const format = preference(useAtomValue(viewPreferencesAtom) ?? {}, "timeFormat");
  const { matter, computer } = connection;
  const read = useCallback(() => matter.matterLog.read(), [matter]);
  const quarks = useAtomValue(quarksOfAtom(computer.id));
  const whose =
    quark === null
      ? "Matter"
      : (quarks.find((each) => each.manifest.id === quark)?.manifest.title ?? quark);
  const title = `${whose}'s log on ${computer.name}`;
  return (
    <ModalBackdrop onClose={onClose} label={`Close ${title}`}>
      <ModalPanel width="medium" className="matter-log-sheet" aria-labelledby={heading}>
        <div className="file-sheet-head">
          <h2 id={heading} className="pairing-sheet-title">
            {title}
          </h2>
          <Tooltip label="Close">
            <Button size="sm" variant="ghost" icon={<Icon name="close" />} onClick={onClose} />
          </Tooltip>
        </div>
        {quark === null ? (
          <MatterLogLines read={read} clock={{ format }} />
        ) : (
          <QuarkLog quarkId={quark} channel={matter.quarkLogs} clock={{ format }} />
        )}
      </ModalPanel>
    </ModalBackdrop>
  );
}
