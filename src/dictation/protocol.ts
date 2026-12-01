// Between main and the dictation engine's process, over Node's IPC with the
// advanced serialization, which carries the samples as they are.

export type ToEngine =
  | { type: "load"; model: string }
  /** 16 kHz mono samples to transcribe; answered by `heard` or `failed` with this `id`. */
  | { type: "transcribe"; id: number; pcm: Float32Array };

export type FromEngine =
  /** The first message: whether this machine has the engine's native library.
   * `missing`: no build of it for this system; `failed`: one that wouldn't load. */
  | { type: "native"; ok: true }
  | { type: "native"; ok: false; why: "missing" | "failed"; message: string }
  | { type: "loaded" }
  | { type: "load-failed"; message: string }
  | { type: "heard"; id: number; text: string }
  | { type: "failed"; id: number; message: string };
