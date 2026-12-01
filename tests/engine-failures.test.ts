import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { engineFailure } from "../src/agent/agent-replies.ts";
import { EngineRefused } from "../src/agent/drivers/engine.ts";
import { isCodedFailure } from "../src/sdk/coded-error.ts";

it.effect("the process boundary retains the complete engine failure envelope", () =>
  Effect.sync(() => {
    const failure = new EngineRefused({
      message: "This request was refused",
      guidance: "",
      agentGuidance: "Choose another request",
      detail: { report: "The engine's account", option: "native-option" },
    });
    const coded = engineFailure(failure);
    expect(isCodedFailure(coded)).toBe(true);
    expect(coded).toMatchObject({
      code: "ENGINE_REFUSED",
      message: failure.message,
      guidance: "",
      agentGuidance: failure.agentGuidance,
      detail: failure.detail,
    });
  }),
);

it.effect("native failures keep their identity even when their code resembles an engine code", () =>
  Effect.sync(() => {
    const failure = Object.assign(new Error("A native failure"), { code: "ENGINE_REFUSED" });
    expect(engineFailure(failure)).toBe(failure);
    const defect = new TypeError("A programming error");
    expect(engineFailure(defect)).toBe(defect);
  }),
);
