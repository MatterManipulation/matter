import { expect, test } from "vitest";
import { decodeValue, encodeValue } from "../src/contract/codec.ts";
import { readToClient, readToServer, written } from "../src/contract/frames.ts";

test("the codec carries undefined and typed arrays as themselves, a Float32Array into a buffer of its own", () => {
  const pcm = new Float32Array([0.5, -0.25, 1]);
  const bytes = new Uint8Array([1, 2, 3]);
  const encoded = encodeValue([undefined, { image: undefined }, pcm, bytes, new Map([[1, "a"]])]);
  // Inside a larger buffer at an odd offset, as a frame arrives in a socket's chunk.
  const chunk = new Uint8Array(encoded.length + 1);
  chunk.set(encoded, 1);
  const [none, image, samples, raw, map] = decodeValue(chunk.subarray(1)) as unknown[];
  expect(none).toBeUndefined();
  expect(image).toEqual({ image: undefined });
  expect("image" in (image as object)).toBe(true);
  expect(samples).toBeInstanceOf(Float32Array);
  expect(samples).toEqual(pcm);
  expect((samples as Float32Array).byteOffset).toBe(0);
  expect(raw).toBeInstanceOf(Uint8Array);
  expect([...(raw as Uint8Array)]).toEqual([1, 2, 3]);
  expect(map).toEqual(new Map([[1, "a"]]));
  // Node's bytes cross as bytes, not as their JSON.
  expect(decodeValue(encodeValue(Buffer.from([7])))).toEqual(new Uint8Array([7]));
});

test("the codec throws on what it can't carry: a function, a symbol of its own, an Error", () => {
  expect(() => encodeValue({ run: () => {} })).toThrow();
  expect(() => encodeValue([Symbol("mine")])).toThrow();
  expect(() => encodeValue({ cause: new TypeError("lost words") })).toThrow("lost words");
});

test("a frame is read strictly, and only one its receiver may get", () => {
  const call = { type: "call", id: 1, path: "matter.state", args: [] } as const;
  expect(readToServer(written(call))).toEqual(call);
  expect(readToClient(written(call))).toEqual(call);
  const reply = { type: "reply", id: 1, value: undefined } as const;
  expect(readToServer(written(reply))).toEqual(reply);
  const push = { type: "push", path: "matter.subscribe", args: [1] } as const;
  expect(readToClient(written(push))).toEqual(push);
  // Either side may cancel a call it made.
  const cancel = { type: "cancel", id: 1 } as const;
  expect(readToServer(written(cancel))).toEqual(cancel);
  expect(readToClient(written(cancel))).toEqual(cancel);
  for (const unreadable of [
    // The server never takes a push, nor a snapshot.
    () => readToServer(written(push)),
    () => readToServer(written({ type: "snapshot", shape: [], reads: {} })),
    // A reply always says what it answers and with what, and nothing more.
    () => readToServer(encodeValue({ type: "reply", id: 1 })),
    () => readToServer(encodeValue({ type: "reply", value: 1 })),
    () => readToServer(encodeValue({ ...reply, extra: true })),
    () => readToServer(encodeValue({ ...call, id: -1 })),
    () => readToServer("text, not a frame"),
    () => readToServer(new Uint8Array([0xff])),
  ])
    expect(unreadable).toThrow(expect.objectContaining({ code: "FRAME_UNREADABLE" }));
});
