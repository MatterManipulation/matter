import { decode, encode, TypeEncoderMap } from "cbor2";

// What crosses the wire is what Electron's structured clone carried: CBOR
// (RFC 8949, `cbor2`) keeps `undefined`, typed arrays by their kind, Map, Set,
// Date and bigints, and throws on a function or a symbol of its own. A class
// instance crosses as its own fields, as a clone takes it.
const types = new TypeEncoderMap();
// An Error's own words aren't its fields: it would cross as `{}`. A failure
// crosses as coded data, never as an Error.
for (const type of [Error, TypeError, RangeError, SyntaxError, ReferenceError])
  types.registerEncoder(type, (error) => {
    throw new TypeError(`An Error can't cross the wire: ${error.message}`);
  });
// Node's bytes cross as the bytes they are, as a clone takes them, not as
// their `toJSON`.
if (typeof Buffer === "function")
  types.registerEncoder(Buffer, (bytes) => [
    Number.NaN,
    new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  ]);

/** `value` as one frame's bytes, in a buffer of their own; throws on what it
 * can't carry. */
export const encodeValue = (value: unknown) => encode(value, { types }) as Uint8Array<ArrayBuffer>;

/** One frame's bytes as the value they carry; throws on bytes that aren't one
 * well-formed CBOR item. A typed array other than bytes is a copy of its own,
 * aligned, as `Float32Array` requires; bytes are a view of the frame's. */
export const decodeValue = (bytes: Uint8Array): unknown =>
  decode(bytes, { rejectDuplicateKeys: true });
