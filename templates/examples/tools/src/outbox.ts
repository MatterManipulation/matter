import * as Effect from "effect/Effect";

/** Replace with the delivery effect. This example sends nothing outside Matter. */
export const deliver = (_message: { to: string; text: string }) => Effect.void;
