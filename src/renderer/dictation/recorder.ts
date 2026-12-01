import {
  DICTATION_MAX_SECONDS,
  DICTATION_SAMPLE_RATE,
  type RecordingFailure,
} from "../../sdk/dictation.ts";
import worklet from "./worklet.js?url&no-inline";

/** One recording from the microphone, 16 kHz mono, from `start` until `stop`
 * gives its samples or `cancel` drops them; each closes the microphone. */
export interface Recording {
  stop(): Promise<Float32Array>;
  cancel(): void;
  /** How loud the microphone is now, 0 to 1: the card's meter and the mark both read it. */
  level(): number;
  /** Whether any sound beyond the room's hiss has come yet. */
  heard(): boolean;
  /** A copy of the last `seconds` recorded so far, while it records. */
  latest(seconds: number): Float32Array;
}

/** A block this loud (RMS) is more than a quiet room. */
const SOUND = 0.01;
/** The longest a stop waits for the audio thread's last blocks. */
const FLUSH_MS = 500;

const failureOf = (error: unknown): RecordingFailure => {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "no-device";
  return "failed";
};

/** Opens the microphone and records; rejects with a `RecordingFailure`. */
export async function record(): Promise<Recording> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: true,
      },
    });
  } catch (error) {
    throw failureOf(error);
  }
  // The context resamples the microphone to the rate the engine reads.
  const context = new AudioContext({ sampleRate: DICTATION_SAMPLE_RATE });
  const close = () => {
    for (const track of stream.getTracks()) track.stop();
    void context.close().catch(() => {});
  };
  const chunks: Float32Array[] = [];
  let length = 0;
  /** The loudness of the latest blocks, falling off over a few tenths of a second. */
  let loudness = 0;
  let sound = false;
  const limit = (DICTATION_MAX_SECONDS + 1) * DICTATION_SAMPLE_RATE;
  let flushed = () => {};
  let node: AudioWorkletNode;
  try {
    await context.audioWorklet.addModule(worklet);
    node = new AudioWorkletNode(context, "matter-dictation");
    node.port.onmessage = (event: MessageEvent<Float32Array | "flushed">) => {
      if (event.data === "flushed") return flushed();
      if (length + event.data.length > limit) return;
      chunks.push(event.data);
      length += event.data.length;
      let sum = 0;
      for (const sample of event.data) sum += sample * sample;
      const rms = Math.sqrt(sum / Math.max(1, event.data.length));
      loudness = Math.max(rms, loudness * 0.96);
      if (rms > SOUND) sound = true;
    };
    context.createMediaStreamSource(stream).connect(node);
  } catch {
    close();
    throw "failed" satisfies RecordingFailure;
  }
  return {
    async stop() {
      // The worklet's answer comes after every block it posted before it: the
      // last words are in. A context that stopped running never answers.
      await new Promise<void>((resolve) => {
        flushed = resolve;
        node.port.postMessage("flush");
        setTimeout(resolve, FLUSH_MS);
      });
      close();
      const samples = new Float32Array(length);
      let at = 0;
      for (const chunk of chunks) {
        samples.set(chunk, at);
        at += chunk.length;
      }
      return samples;
    },
    cancel: close,
    // Speech sits around 0.05–0.3 RMS: a square root spreads it over the range.
    level: () => Math.min(1, Math.sqrt(loudness * 4)),
    heard: () => sound,
    latest(seconds) {
      const wanted = Math.min(length, seconds * DICTATION_SAMPLE_RATE);
      const samples = new Float32Array(wanted);
      let at = wanted;
      for (let index = chunks.length - 1; index >= 0 && at > 0; index--) {
        const chunk = chunks[index] as Float32Array;
        const take = Math.min(at, chunk.length);
        samples.set(chunk.subarray(chunk.length - take), at - take);
        at -= take;
      }
      return samples;
    },
  };
}
