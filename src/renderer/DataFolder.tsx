import { Button } from "@matter/ui";
import { useOnTheComputer } from "./shell/connection.tsx";

/** The system's file manager, as its own name for it. */
const fileManager = (platform: string) =>
  platform === "darwin" ? "Finder" : platform === "win32" ? "Explorer" : "Files";

/** The button that shows a quark's data folder in the system's file manager,
 * or in Matter's own chooser where the person isn't at its computer: Matter's
 * home is a hidden folder, and its path says nothing people act on. */
export function DataFolder({
  folder,
  platform,
  onShow,
}: {
  /** The folder's path. */
  folder: string;
  /** The system Matter runs on, as Node names it. */
  platform: string;
  onShow(path: string): void;
}) {
  const there = useOnTheComputer();
  return (
    <span className="data-folder">
      <Button size="sm" onClick={() => onShow(folder)}>
        {there ? `Show in ${fileManager(platform)}` : "Show data folder"}
      </Button>
    </span>
  );
}
