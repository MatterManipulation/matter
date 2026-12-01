import { defineQuark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";

// A start page needs its run: the backend is where its agents would be made.
export default defineQuark({ services: [], start: Effect.succeed([]) });
