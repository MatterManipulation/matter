/** A part of the captured frame, each side a fraction of the frame's own
 * (0 to 1): the same part whatever pixel size the capture comes at. */
export interface Area {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A rectangle in pixels. */
interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** `area` of a frame `width` by `height`, in its pixels, kept inside it.
 * Each of these three runs in the recorder's page as its own source text
 * (`recorderScript`): it reads nothing but its arguments. */
export function cropOf(area: Area, width: number, height: number): Box {
  const x = Math.min(Math.max(0, Math.round(area.x * width)), width - 1);
  const y = Math.min(Math.max(0, Math.round(area.y * height)), height - 1);
  return {
    x,
    y,
    width: Math.max(1, Math.min(width - x, Math.round(area.width * width))),
    height: Math.max(1, Math.min(height - y, Math.round(area.height * height))),
  };
}

/** The video's size for a crop that starts `box`: its size where that fits
 * the bounds, else scaled down to fit them, each side even, as VP8 wants. */
export function outputOf(box: Box, bounds: { width: number; height: number }) {
  const scale = Math.min(1, bounds.width / box.width, bounds.height / box.height);
  const even = (side: number) => Math.max(2, 2 * Math.floor((side * scale) / 2));
  return { width: even(box.width), height: even(box.height) };
}

/** Where `box` is drawn in a video `output`: as large as fits, its shape
 * kept, centred, the rest of the video black. */
export function fitInto(box: Box, output: { width: number; height: number }): Box {
  const scale = Math.min(output.width / box.width, output.height / box.height);
  const width = Math.round(box.width * scale);
  const height = Math.round(box.height * scale);
  return {
    x: Math.round((output.width - width) / 2),
    y: Math.round((output.height - height) / 2),
    width,
    height,
  };
}

/** A recording's bounds: how long, how large, how many frames a second, and
 * the box its frames fit. With `crop`, it records that area of the captured
 * frame, into a video whose size the area's first size sets. */
export interface RecorderBounds {
  readonly ms: number;
  readonly bytes: number;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  readonly crop?: Area | undefined;
}

/** What a recorder's document runs, in its own sandboxed page: it asks for
 * the capture Matter grants it (its page's frame, video alone), checks the
 * stream fits its bounds, and records it as VP8 WebM, ending by itself at its
 * time or size. With a crop, it draws the area of each frame into a canvas
 * of a fixed size and records that, so the whole frame may be larger than
 * the bounds; `window.setArea(area)` moves the area, which is drawn as large
 * as fits, centred on black. `window.stopRecording()` ends it;
 * `window.recordingResult` answers its bytes and how long it ran, or fails
 * `bytes` past its size or `encoder`. Its scripts are the recorder's: no
 * page's code runs here. */
export const recorderScript = (bounds: RecorderBounds) => `(async () => {
  const limits = ${JSON.stringify(bounds)};
  const cropOf = ${cropOf.toString()};
  const outputOf = ${outputOf.toString()};
  const fitInto = ${fitInto.toString()};
  const cap = limits.crop ? {} : { width: { max: limits.width }, height: { max: limits.height } };
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { ...cap, frameRate: { max: limits.fps } },
    audio: false,
  });
  let drawing;
  const ended = [stream];
  const release = () => {
    if (drawing !== undefined) clearInterval(drawing);
    ended.forEach((each) => each.getTracks().forEach((one) => one.stop()));
  };
  try {
    const track = stream.getVideoTracks()[0];
    const settings = track.getSettings();
    if (stream.getAudioTracks().length) throw Error("bounds");
    if (!limits.crop && (settings.width > limits.width || settings.height > limits.height))
      throw Error("bounds");
    if (!MediaRecorder.isTypeSupported("video/webm;codecs=vp8")) throw Error("unsupported");
    let recorded = stream;
    if (limits.crop) {
      const video = document.createElement("video");
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      let area = limits.crop;
      const output = outputOf(cropOf(area, video.videoWidth, video.videoHeight), limits);
      const canvas = document.createElement("canvas");
      canvas.width = output.width;
      canvas.height = output.height;
      const context = canvas.getContext("2d");
      const draw = () => {
        const from = cropOf(area, video.videoWidth, video.videoHeight);
        const to = fitInto(from, output);
        context.fillStyle = "#000";
        context.fillRect(0, 0, output.width, output.height);
        context.drawImage(video, from.x, from.y, from.width, from.height, to.x, to.y, to.width, to.height);
      };
      draw();
      drawing = setInterval(draw, 1000 / limits.fps);
      window.setArea = (next) => { area = next; };
      recorded = canvas.captureStream(limits.fps);
      ended.push(recorded);
    }
    const recorder = new MediaRecorder(recorded, { mimeType: "video/webm;codecs=vp8", videoBitsPerSecond: 4000000 });
    let size = 0;
    let exceeded = false;
    const chunks = [];
    const started = performance.now();
    const stop = () => { if (recorder.state !== "inactive") recorder.stop(); };
    const result = new Promise((resolve, reject) => {
      recorder.ondataavailable = ({ data }) => {
        size += data.size;
        if (size > limits.bytes) { exceeded = true; stop(); } else chunks.push(data);
      };
      recorder.onerror = () => { stop(); reject(Error("encoder")); };
      recorder.onstop = async () => {
        clearTimeout(deadline);
        release();
        if (exceeded) reject(Error("bytes"));
        else {
          try {
            resolve({ data: await new Blob(chunks).arrayBuffer(), durationMs: performance.now() - started });
          } catch {
            reject(Error("encoder"));
          }
        }
      };
    });
    result.catch(() => {});
    const deadline = setTimeout(stop, Math.max(0, limits.ms - 100));
    track.onended = stop;
    window.stopRecording = stop;
    window.recordingResult = result;
    recorder.start(100);
  } catch (error) {
    release();
    throw error;
  }
})()`;
