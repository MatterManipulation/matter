import * as Schema from "effect/Schema";
import { SECRET_VALUE_MAX_BYTES, secretFailure, secretFailureCode } from "../contract/secrets.ts";
import { SECRET_KEY } from "../sdk/build/manifest.ts";

export { secretFailure, secretFailureCode };

const secretKey = Schema.String.check(Schema.isPattern(SECRET_KEY));
const secretValue = Schema.String.check(
  Schema.isMinCodePoints(1),
  Schema.makeFilter((text) => Buffer.byteLength(text) <= SECRET_VALUE_MAX_BYTES),
);
/** A quark's secret request, as main decodes it (`NativeRpcs`, `rpc.ts`). */
export const secretRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["get", "delete"]), key: secretKey }),
  Schema.Struct({ action: Schema.Literal("set"), key: secretKey, value: secretValue }),
]);
export type NativeSecretRequest = typeof secretRequest.Type;
