import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Button, Icon, ModalBackdrop, ModalPanel, ProblemNotice, Tooltip } from "@matter/ui";
import { LargeView } from "@matter/ui/host";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import { type ReactNode, useContext, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import type { PageSaved } from "../sdk/desktop.ts";
import { useShownWait } from "../ui/shown-wait.ts";
import { WorkingDots } from "../ui/waiting.tsx";
import { unreached } from "./shell/computers.ts";
import { type FileShown, fileShownAtom } from "./shell/file-sheet.ts";
import { connectionAtom, deviceAtom } from "./shell/registry.tsx";

/** How Matter's sheet shows a file, by the type its name says, as its
 * computer serves it (`served-file.ts`): a picture large; what a frame draws
 * (a PDF, a video, sound, text or HTML, which its computer serves
 * sandboxed); anything else by its name and size. */
function fileKind(name: string): "picture" | "frame" | "other" {
  const type = Option.getOrUndefined(Mime.getType(name)) ?? "";
  if (type.startsWith("image/")) return "picture";
  if (type === "application/pdf" || /^(video|audio|text)\//.test(type)) return "frame";
  return "other";
}

/** How long a copy's bytes stay readable after Save a copy is pressed: the
 * device's save reads the link after the press returns. */
const COPY_HELD_MS = 60_000;

/** What a file whose address answered no file says: the words Matter's own
 * open of a kept file says them in (`conversation-handlers.ts`). */
const NOT_OPENED = "That file couldn't be opened.";

/** A size as a person writes it: "143 bytes", "1.2 kB", "3.4 MB". Bytes
 * are a word, which counts take the plural of; larger units their symbols. */
function sizeWords(bytes: number): string {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;
  const step = Math.min(units.length - 1, Math.floor(Math.log10(Math.max(bytes, 1)) / 3));
  return new Intl.NumberFormat(undefined, {
    style: "unit",
    unit: units[step],
    unitDisplay: step === 0 ? "long" : "short",
    maximumFractionDigits: step === 0 ? 0 : 1,
  }).format(bytes / 1000 ** step);
}

/** Where a copy Matter's window saved went, as the shell says it
 * (`savePageDownloads`): its name and folder, with Show in folder there. */
export function savedNotice(saved: PageSaved, showInFolder: (path: string) => Promise<void>) {
  if ("failed" in saved) return void toast.error(`Matter couldn't save a copy of ${saved.name}.`);
  const folder = saved.path.split(/[\\/]/).at(-2) ?? "";
  toast(`${saved.name} is in ${folder}.`, {
    action: {
      label: "Show in folder",
      onClick: () =>
        void showInFolder(saved.path).catch(() =>
          toast.error(`Matter couldn't save a copy of ${saved.name}.`),
        ),
    },
  });
}

/** Matter's own sheet for a file of a computer the person isn't at: one at a
 * time (`fileShownAtom`). */
export function FileSheet() {
  const shown = useAtomValue(fileShownAtom);
  const registry = useContext(RegistryContext);
  if (!shown) return null;
  const close = () => {
    if (registry.get(fileShownAtom) === shown) registry.set(fileShownAtom, null);
  };
  return <ShownFile key={shown.id} file={shown} onClose={close} />;
}

/**
 * One file, from the address its computer serves it at, the same on a phone
 * and in another computer's window: a picture in Matter's viewer, what a
 * frame draws in one, anything else by its name and size with Save a copy.
 * Its close control, Escape and a press outside close it, and the focus goes
 * back where it was.
 */
function ShownFile({ file, onClose }: { file: FileShown; onClose: () => void }) {
  const registry = useContext(RegistryContext);
  const connection = useAtomValue(connectionAtom(file.computer));
  const kind = fileKind(file.name);
  /** Its address answered no file: words take its place, never an empty frame. */
  const [failed, setFailed] = useState(false);
  // Its computer not reached, now or once shown, says so in the words its
  // windows say it in, in place of the file, and nothing is asked of it.
  const away = !connection || connection.state.kind === "away";
  // A frame is drawn only once its address answers a file (`HEAD`), and the
  // size of what no frame draws comes from the same answer.
  const answer = useServed(file.url, kind !== "picture" && !failed && !away);
  if (away)
    return (
      <FilePanel title={file.name} kind={kind} onClose={onClose}>
        <ProblemNotice problem={unreached(registry, file.computer)} />
      </FilePanel>
    );
  if (failed || answer === "failed")
    return (
      <FilePanel title={file.name} kind={kind} onClose={onClose}>
        <ProblemNotice problem={{ message: NOT_OPENED }} />
      </FilePanel>
    );
  if (kind === "picture")
    return (
      <LargeView src={file.url} alt={file.name} onError={() => setFailed(true)} onClose={onClose} />
    );
  return (
    <FilePanel title={file.name} kind={kind} onClose={onClose}>
      {answer === undefined ? (
        <Waiting />
      ) : kind === "frame" ? (
        <iframe className="file-sheet-frame" src={file.url} title={file.name} />
      ) : (
        <FileCopy file={file} size={answer.size} />
      )}
    </FilePanel>
  );
}

/** What a file's address answers when asked for its head: undefined while
 * it is asked, its size where it says one, or that it answered no file. */
function useServed(url: string, asked: boolean): { size?: number } | "failed" | undefined {
  const [answer, setAnswer] = useState<{ size?: number } | "failed">();
  useEffect(() => {
    if (!asked) return;
    let current = true;
    void fetch(url, { method: "HEAD" }).then(
      (served) => {
        if (!current) return;
        const length = Number(served.headers.get("content-length"));
        setAnswer(
          !served.ok
            ? "failed"
            : Number.isFinite(length) && served.headers.has("content-length")
              ? { size: length }
              : {},
        );
      },
      () => current && setAnswer("failed"),
    );
    return () => {
      current = false;
    };
  }, [url, asked]);
  return answer;
}

/** The wait for a file's address to answer, by the timing rule: Matter's
 * dots once it has lasted, where the file will be. */
function Waiting() {
  const shown = useShownWait(true) !== null;
  return <p className="file-sheet-size">{shown && <WorkingDots />}</p>;
}

/** The sheet around a file that isn't a picture shown large, or a log
 * (`LogSheet`): its name, its close control, and what shows it. */
export function FilePanel({
  title,
  kind,
  onClose,
  children,
}: {
  title: string;
  kind?: ReturnType<typeof fileKind>;
  onClose: () => void;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <ModalBackdrop onClose={onClose} label={`Close ${title}`}>
      <ModalPanel width="medium" className="file-sheet" data-kind={kind} aria-labelledby={heading}>
        <div className="file-sheet-head">
          <h2 id={heading} className="pairing-sheet-title">
            {title}
          </h2>
          <Tooltip label="Close">
            <Button size="sm" variant="ghost" icon={<Icon name="close" />} onClick={onClose} />
          </Tooltip>
        </div>
        {children}
      </ModalPanel>
    </ModalBackdrop>
  );
}

/** A file no frame draws: its size, as its computer says it, and, in
 * Matter's window, Save a copy, which reads it whole and hands it to the
 * shell, which saves it in Downloads and says where (`savedNotice`). A
 * phone's web view saves nothing a page hands it, so there it isn't offered. */
function FileCopy({ file, size }: { file: FileShown; size: number | undefined }) {
  const [saving, setSaving] = useState(false);
  const inApp = useAtomValue(deviceAtom)?.inApp === true;
  const save = async () => {
    setSaving(true);
    try {
      const answer = await fetch(file.url);
      if (!answer.ok) throw new Error(`${answer.status}`);
      const copy = URL.createObjectURL(await answer.blob());
      const link = document.createElement("a");
      link.href = copy;
      link.download = file.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(copy), COPY_HELD_MS);
    } catch {
      toast.error(`Matter couldn't save a copy of ${file.name}.`);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <p className="file-sheet-size">{size === undefined ? "" : sizeWords(size)}</p>
      {inApp && (
        <div className="pairing-sheet-actions">
          <Button busy={saving} onClick={() => void save()}>
            Save a copy
          </Button>
        </div>
      )}
    </>
  );
}
