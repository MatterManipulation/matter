import { useAtomValue } from "@effect/atom-react/Hooks";
import { Button, Tooltip } from "@matter/ui";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { DesktopBridge } from "../../sdk/desktop.ts";
import {
  DICTATION_MAX_SECONDS,
  DICTATION_MODEL_BYTES,
  DICTATION_MODEL_MEGABYTES,
  DICTATION_PREVIEW_SECONDS,
  DICTATION_SAMPLE_RATE,
  type DictationCard,
  type DictationModel,
  MICROPHONE_REFUSED,
  type RecordingFailure,
} from "../../sdk/dictation.ts";
import { Working } from "../../ui/conversation/marks.tsx";
import { copyText } from "../../ui/copy.ts";
import { onFrames } from "../clock.ts";
import { dictationAtom } from "../shell/facts.ts";
import { connectionsAtom } from "../shell/registry.tsx";
import { useStill } from "../use-media.ts";
import { type Recording, record } from "./recorder.ts";

/** How long after each preview the next is asked for. */
const PREVIEW_MS = 800;
/** A preview waits for this much speech, in seconds: less reads as nothing. */
const PREVIEW_LEAST = 0.5;
/** The most of the words so far the card shows: their end, where speech is. */
const HEARD_SHOWN = 180;
/** Past this long with no sound, the card says the microphone is quiet. */
const QUIET_MS = 2_500;
/** The time left shows for this long before a take's limit. */
const LEFT_SHOWN_S = 30;

/**
 * What dictation shows over Matter's window: a card at the focused field, and
 * an outline round the field while it listens and writes. It records the
 * microphone while main's card shows a take listening, and hands main the
 * samples when that take moves on to writing.
 */
export function DictationLayer({
  recording,
}: {
  /** The open recording, from `useRecording`. */
  recording: RecordingHold;
}) {
  const state = useAtomValue(dictationAtom);
  const { card } = state;
  const model = card.kind === "model";
  const anchor = useAnchor(card.kind !== "none", model);
  if (card.kind === "none") return null;
  const busy = card.kind === "listening" || card.kind === "writing";
  return (
    <>
      {busy && anchor.rect && (
        <div
          className="dictation-field-ring"
          data-writing={card.kind === "writing" ? "" : undefined}
          aria-hidden="true"
          style={{
            top: anchor.rect.top - 3,
            left: anchor.rect.left - 3,
            width: anchor.rect.width + 6,
            height: anchor.rect.height + 6,
          }}
        />
      )}
      <div
        className="dictation-card matter-glass"
        role={card.kind === "failed" ? "alert" : "status"}
        // Its own words while a take runs: a click there never takes the
        // keyboard from the field the take writes into.
        data-busy={busy ? "" : undefined}
        style={placed(anchor.rect, model)}
      >
        <CardBody
          recording={recording.current}
          opened={card.kind === "listening" && recording.opened === card.take}
        />
      </div>
    </>
  );
}

function CardBody({
  recording,
  opened,
}: {
  recording: { current: Recording | undefined };
  /** The microphone is open for the take that listens. */
  opened: boolean;
}) {
  const { card, model } = useAtomValue(dictationAtom);
  // Dictation is the app's own computer's: its microphone, its model.
  const bridge = useAtomValue(connectionsAtom).here?.matter;
  if (!bridge || card.kind === "none") return null;
  const platform = bridge.platform;
  const mac = platform === "darwin";
  const key = mac ? "⌥" : "Alt";
  const close = (
    <Tooltip label="Close">
      <Button
        variant="ghost"
        size="xs"
        className="dictation-close"
        onClick={() => void bridge.dictation.dismiss()}
      >
        ×
      </Button>
    </Tooltip>
  );
  switch (card.kind) {
    case "listening":
      return (
        <Listening
          key={card.take}
          handsFree={card.handsFree}
          heard={card.heard}
          opened={opened}
          recording={recording}
          keyName={key}
        />
      );
    case "writing":
      return (
        <div className="dictation-row">
          <span className="dictation-title">Typing what you said…</span>
          <Working label="Writing what you said" />
        </div>
      );
    case "note":
      return (
        <p className="dictation-title">
          {card.note === "heard-nothing"
            ? "Heard nothing"
            : "Dictation doesn't write into a password field"}
        </p>
      );
    case "unwritten":
      return (
        <>
          <div className="dictation-row">
            <span className="dictation-title">
              {card.why === "moved"
                ? "You left the field, so this wasn't written"
                : card.why === "interrupted"
                  ? "Dictation stopped, so this wasn't written"
                  : card.why === "unanswered"
                    ? "Matter couldn't tell if this went in. Check the field."
                    : "Couldn't type into this field"}
            </span>
            {close}
          </div>
          <blockquote className="dictation-heard">{card.text}</blockquote>
          <div className="dictation-actions">
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                void copyText(card.text).then(
                  () => bridge.dictation.dismiss(),
                  () => toast.error("Matter couldn't copy the text."),
                )
              }
            >
              Copy
            </Button>
          </div>
        </>
      );
    case "failed":
      return (
        <>
          <div className="dictation-row">
            <span className="dictation-title">{card.problem.message}</span>
            {close}
          </div>
          {card.problem.guidance && <p className="dictation-body">{card.problem.guidance}</p>}
          {/* Linux has no one place to allow it: only the guidance's words there. */}
          {card.problem.code === MICROPHONE_REFUSED && platform !== "linux" && (
            <div className="dictation-actions">
              <Button size="sm" onClick={() => void bridge.dictation.openMicrophoneSettings()}>
                {mac ? "Open System Settings" : "Open Settings"}
              </Button>
            </div>
          )}
        </>
      );
    case "model":
      return <ModelOffer model={model} bridge={bridge} keyName={key} close={close} />;
  }
}

/** The first hold's card: the model to download, its download, or that it's ready. */
function ModelOffer({
  model,
  bridge,
  keyName,
  close,
}: {
  model: DictationModel;
  bridge: DesktopBridge;
  keyName: string;
  close: React.ReactNode;
}) {
  if (model.kind === "present")
    return (
      <>
        <div className="dictation-row">
          <span className="dictation-title">Dictation is ready</span>
          {close}
        </div>
        <p className="dictation-body">Hold {keyName} in a text field, speak, and let go.</p>
      </>
    );
  if (model.kind === "downloading")
    return (
      <>
        <div className="dictation-row">
          <span className="dictation-title">Downloading the speech model</span>
        </div>
        <DownloadProgress received={model.received} />
        <div className="dictation-actions">
          <Button size="sm" onClick={() => void bridge.dictation.cancelDownload()}>
            Cancel
          </Button>
        </div>
      </>
    );
  return (
    <>
      <div className="dictation-row">
        <span className="dictation-title">
          {model.kind === "failed" ? model.problem.message : "Dictation needs a speech model"}
        </span>
        {model.kind === "failed" && close}
      </div>
      <p className="dictation-body">
        {model.kind === "failed"
          ? (model.problem.guidance ?? "")
          : `${DICTATION_MODEL_MEGABYTES} MB download. Your speech stays on this computer.`}
      </p>
      <div className="dictation-actions">
        {model.kind !== "failed" && (
          <Button size="sm" onClick={() => void bridge.dictation.dismiss()}>
            Not now
          </Button>
        )}
        <Button
          size="sm"
          variant="primary"
          onClick={() => void bridge.dictation.download().catch(() => {})}
        >
          {model.kind === "failed" ? "Try again" : "Download"}
        </Button>
      </div>
    </>
  );
}

export function DownloadProgress({ received }: { received: number }) {
  const percent = Math.floor((received / DICTATION_MODEL_BYTES) * 100);
  return (
    <div className="dictation-progress">
      <div
        className="dictation-progress-track"
        role="progressbar"
        aria-label="Speech model download"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className="dictation-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <span className="dictation-progress-label">{percent}%</span>
    </div>
  );
}

/** A take listening: a recording dot, the voice's level as it comes, how to
 * end it, a word when the microphone stays quiet, and the time left near
 * the limit. */
function Listening({
  handsFree,
  heard,
  opened,
  recording,
  keyName,
}: {
  handsFree: boolean;
  /** The words so far, from the last preview. */
  heard: string | undefined;
  /** Until the microphone opens, what is said isn't heard: the card says so,
   * with no recording dot or meter. */
  opened: boolean;
  recording: { current: Recording | undefined };
  keyName: string;
}) {
  const [quiet, setQuiet] = useState(false);
  const [left, setLeft] = useState<number | undefined>(undefined);
  // Counted from when the microphone opened: before, nothing could be heard.
  useEffect(() => {
    if (!opened) return;
    const began = Date.now();
    const tick = setInterval(() => {
      const elapsed = (Date.now() - began) / 1000;
      setQuiet(elapsed * 1000 > QUIET_MS && recording.current?.heard() === false);
      const remaining = Math.ceil(DICTATION_MAX_SECONDS - elapsed);
      setLeft(remaining <= LEFT_SHOWN_S ? Math.max(0, remaining) : undefined);
    }, 500);
    return () => clearInterval(tick);
  }, [opened, recording]);
  return (
    <>
      <div className="dictation-row">
        {opened && <span className="dictation-recording" aria-hidden="true" />}
        <span className="dictation-title">
          {!opened ? "Opening the microphone…" : handsFree ? "Listening, hands-free" : "Listening"}
        </span>
        {opened && <Meter recording={recording} />}
        {left !== undefined && <span className="dictation-left">{left} s left</span>}
      </div>
      {heard && (
        <p className="dictation-heard dictation-so-far">
          {heard.length > HEARD_SHOWN ? `…${heard.slice(-HEARD_SHOWN)}` : heard}
        </p>
      )}
      <p className="dictation-body">
        {handsFree ? `Press ${keyName} to write` : `Let go of ${keyName} to write`}
        <span className="dictation-sep"> · </span>Esc cancels
      </p>
      {quiet && (
        <p className="dictation-quiet" role="alert">
          No sound from the microphone yet
        </p>
      )}
    </>
  );
}

const BARS = 5;
/** As often as the mark paints its star: smooth to the eye, and no more. */
const METER_FPS = 30;
/** The voice's level as bars: drawn while it listens, standing still under
 * reduced motion, and gone with the take. */
function Meter({ recording }: { recording: { current: Recording | undefined } }) {
  const still = useStill();
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    if (still) return;
    let shown = 0;
    return onFrames(METER_FPS, () => {
      const level = recording.current?.level() ?? 0;
      // Up at once, down gently, so speech reads as speech and not flicker.
      shown = Math.max(level, shown * 0.88);
      bars.current.forEach((bar, index) => {
        // The middle bars reach highest.
        const reach = 1 - Math.abs(index - (BARS - 1) / 2) / BARS;
        bar?.style.setProperty("--level", String(Math.max(0.15, shown * reach)));
      });
    });
  }, [still, recording]);
  return (
    <span className="dictation-meter" aria-hidden="true">
      {Array.from({ length: BARS }, (_, index) => (
        <span
          // The bars are fixed: their order is their identity.
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of bars
          key={index}
          ref={(bar) => {
            bars.current[index] = bar;
          }}
        />
      ))}
    </span>
  );
}

/** Records while main shows a take listening; hands main the samples when
 * that take writes, and drops them when it is cancelled. What it returns
 * holds the open recording, whose level the card and the mark show. It is
 * the app's own computer's dictation (`dictation`); with none, nothing records. */
export function useRecording(
  dictation: DesktopBridge["dictation"] | undefined,
  card: DictationCard,
) {
  const live = useRef<{ take: string; recording: Promise<Recording> } | undefined>(undefined);
  /** The open recording, for the meter and the mark. */
  const current = useRef<Recording | undefined>(undefined);
  /** The take whose recording is open: until then, nothing is heard yet. */
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const take = card.kind === "listening" || card.kind === "writing" ? card.take : undefined;
  const writing = card.kind === "writing";
  useEffect(() => {
    const was = live.current;
    if (take !== undefined && !writing) {
      if (was?.take === take) return;
      void was?.recording.then(
        (open) => open.cancel(),
        () => {},
      );
      const recording = record();
      live.current = { take, recording };
      recording.then(
        (open) => {
          if (live.current?.recording !== recording) return;
          current.current = open;
          setOpened(take);
          // The words so far: the last seconds, once each preview is back,
          // while this recording is the one that listens.
          const next = () =>
            setTimeout(async () => {
              if (live.current?.recording !== recording) return;
              const pcm = open.latest(DICTATION_PREVIEW_SECONDS);
              if (pcm.length >= PREVIEW_LEAST * DICTATION_SAMPLE_RATE)
                await dictation?.preview(take, pcm).catch(() => {});
              next();
            }, PREVIEW_MS);
          next();
        },
        (why: RecordingFailure) => {
          if (live.current?.recording !== recording) return;
          live.current = undefined;
          void dictation?.recordingFailed(take, why);
        },
      );
      return;
    }
    live.current = undefined;
    current.current = undefined;
    setOpened(undefined);
    if (!was) return;
    if (writing && was.take === take)
      void was.recording
        .then((open) => open.stop())
        .then(
          (pcm) => dictation?.recorded(was.take, pcm),
          // It failed to open after the key was let go: main still hears why.
          (why: RecordingFailure) => dictation?.recordingFailed(was.take, why),
        )
        .catch(() => {});
    else
      void was.recording.then(
        (open) => open.cancel(),
        () => {},
      );
  }, [dictation, take, writing]);
  // A window that goes drops what it recorded.
  useEffect(
    () => () => {
      void live.current?.recording.then(
        (open) => open.cancel(),
        () => {},
      );
    },
    [],
  );
  return { current, opened };
}

/** What `useRecording` holds: the open recording, and which take it is for. */
export type RecordingHold = ReturnType<typeof useRecording>;

/** The focused field's place, kept as the window scrolls or resizes. A frame
 * or a page's webview is the field for the window: its own element. */
function useAnchor(shown: boolean, model: boolean) {
  const [rect, setRect] = useState<DOMRect | undefined>(undefined);
  useLayoutEffect(() => {
    if (!shown) return;
    const measure = () => {
      const active = document.activeElement;
      if (active && active !== document.body && !active.closest(".dictation-card")) {
        const mic =
          model && active.closest(".conversation-composer")?.querySelector(".conversation-dictate");
        setRect((mic || active).getBoundingClientRect());
      }
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [shown, model]);
  return { rect: shown ? rect : undefined };
}

const CARD_WIDTH = 320;
const CARD_ROOM = 150;
const TALL_FIELD = 160;
const GAP = 8;

/** Where the card goes: under the field, over it when the field sits low,
 * inside a tall one's lower edge, and at the window's foot with no field. */
function placed(rect: DOMRect | undefined, model: boolean): CSSProperties {
  const width = Math.min(CARD_WIDTH, window.innerWidth - 2 * GAP);
  if (!rect) return { left: (window.innerWidth - width) / 2, bottom: 24, width };
  const left = Math.min(
    Math.max(GAP, model ? rect.right - width : rect.left),
    window.innerWidth - width - GAP,
  );
  if (rect.height > TALL_FIELD)
    return { left: left + GAP, bottom: window.innerHeight - rect.bottom + GAP, width };
  if (rect.bottom + GAP + CARD_ROOM <= window.innerHeight)
    return { left, top: rect.bottom + GAP, width };
  return { left, bottom: window.innerHeight - rect.top + GAP, width };
}
