import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import { recorderScript } from "../src/shell/web-recorder.ts";

test.each([false, true])(
  "a recorder stop settles and releases capture when reading its blob fails: %s",
  async (fail) => {
    let stopped = 0;
    let cleared = false;
    let handler: Promise<void> = Promise.resolve();
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const track = {
      getSettings: () => ({ width: 16, height: 16 }),
      stop: () => {
        stopped++;
      },
    };
    const window: { stopRecording?: () => void; recordingResult?: Promise<unknown> } = {};
    class Recorder {
      static isTypeSupported() {
        return true;
      }
      state = "recording";
      onstop?: () => Promise<void>;
      start() {}
      stop() {
        this.state = "inactive";
        // Browsers ignore an event handler's promise. Capture it only so the
        // test observes when onstop finished, without an unhandled rejection.
        handler = (this.onstop?.() ?? Promise.resolve()).catch(() => {});
      }
    }
    await runInNewContext(recorderScript({ ms: 1000, bytes: 100, width: 16, height: 16, fps: 1 }), {
      window,
      navigator: {
        mediaDevices: {
          getDisplayMedia: async () => ({
            getVideoTracks: () => [track],
            getAudioTracks: () => [],
            getTracks: () => [track],
          }),
        },
      },
      MediaRecorder: Recorder,
      Blob: class {
        async arrayBuffer() {
          if (fail) throw new Error("bytes couldn't be read");
          return bytes;
        }
      },
      performance: { now: () => 0 },
      setTimeout: () => 1,
      clearTimeout: () => {
        cleared = true;
      },
    });
    let outcome: unknown;
    window.recordingResult?.then(
      (value) => {
        outcome = { value };
      },
      (error: Error) => {
        outcome = { error: error.message };
      },
    );
    window.stopRecording?.();
    await handler;
    expect(outcome).toEqual(
      fail ? { error: "encoder" } : { value: { data: bytes, durationMs: 0 } },
    );
    expect(stopped).toBe(1);
    expect(cleared).toBe(true);
  },
);

test("cropped, a recorder takes a capture larger than its bounds, records its canvas at the area's first size, follows the area letterboxed, and ends at its time", async () => {
  const stopped: string[] = [];
  const track = (name: string) => ({
    getSettings: () => ({ width: 2880, height: 1800 }),
    stop: () => stopped.push(name),
  });
  const stream = (name: string) => {
    const one = track(name);
    return { getVideoTracks: () => [one], getAudioTracks: () => [], getTracks: () => [one] };
  };
  const display = stream("display");
  const drawn = stream("canvas");
  const asked: unknown[] = [];
  const draws: number[][] = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      fillRect: () => {},
      drawImage: (_video: unknown, ...box: number[]) => draws.push(box),
    }),
    captureStream: () => drawn,
  };
  let recording: unknown;
  let deadline: (() => void) | undefined;
  let deadlineMs = 0;
  let drawing: (() => void) | undefined;
  let cleared = false;
  const window: { setArea?: (area: unknown) => void; recordingResult?: Promise<unknown> } = {};
  class Recorder {
    static isTypeSupported() {
      return true;
    }
    state = "recording";
    onstop?: () => Promise<void>;
    constructor(recorded: unknown) {
      recording = recorded;
    }
    start() {}
    stop() {
      this.state = "inactive";
      void this.onstop?.();
    }
  }
  await runInNewContext(
    recorderScript({
      ms: 60_000,
      bytes: 100,
      width: 1920,
      height: 1080,
      fps: 30,
      crop: { x: 0, y: 0, width: 1, height: 1 },
    }),
    {
      window,
      navigator: {
        mediaDevices: {
          getDisplayMedia: async (constraints: unknown) => {
            asked.push(constraints);
            return display;
          },
        },
      },
      document: {
        createElement: (tag: string) =>
          tag === "canvas" ? canvas : { play: async () => {}, videoWidth: 2880, videoHeight: 1800 },
      },
      MediaRecorder: Recorder,
      Blob: class {
        async arrayBuffer() {
          return new ArrayBuffer(1);
        }
      },
      performance: { now: () => 0 },
      setTimeout: (run: () => void, ms: number) => {
        deadline = run;
        deadlineMs = ms;
        return 1;
      },
      clearTimeout: () => {},
      setInterval: (run: () => void) => {
        drawing = run;
        return 2;
      },
      clearInterval: () => {
        cleared = true;
      },
    },
  );
  // No cap on the capture: the canvas keeps the bounds.
  expect(asked).toEqual([{ video: { frameRate: { max: 30 } }, audio: false }]);
  expect(recording).toBe(drawn);
  expect([canvas.width, canvas.height]).toEqual([1728, 1080]);
  expect(draws.at(-1)).toEqual([0, 0, 2880, 1800, 0, 0, 1728, 1080]);
  // The window made narrower: drawn whole, centred, as high as the video.
  window.setArea?.({ x: 0.25, y: 0, width: 0.25, height: 1 });
  drawing?.();
  expect(draws.at(-1)).toEqual([720, 0, 720, 1800, 648, 0, 432, 1080]);
  // Its time: it stops itself, and lets both streams and its drawing go.
  expect(deadlineMs).toBe(59_900);
  deadline?.();
  await window.recordingResult;
  expect(stopped.sort()).toEqual(["canvas", "display"]);
  expect(cleared).toBe(true);
});
