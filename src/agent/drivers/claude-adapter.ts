import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import type * as Effect from "effect/Effect";
import type { RunCallback } from "./claude-process.ts";
import type { Sdk } from "./claude-sdk.ts";
import type {
  ApprovalAnswer,
  ApprovalRequest,
  EngineEnded,
  EngineEvent,
  QuestionReply,
  QuestionRequest,
  SessionStart,
  StartFailure,
} from "./engine.ts";

/** The session’s host operations stay in Effect; only SDK callbacks run them. */
export interface SdkCallbacks {
  emit(event: EngineEvent): void;
  readonly flush: Effect.Effect<void, EngineEnded>;
  streamEnded(report: string): Effect.Effect<void>;
  approve(request: ApprovalRequest): Effect.Effect<ApprovalAnswer, EngineEnded>;
  ask(request: QuestionRequest): Effect.Effect<QuestionReply, EngineEnded>;
}
export type SdkStart = Omit<SessionStart, "resume"> & {
  signal?: AbortSignal;
  /** A model list starts only policy-required servers. A connector check
   * needs Claude's user settings and can start those servers too. */
  catalogue?: { readonly managed: boolean } | "connectors";
  from?:
    | { kind: "resume"; session: string }
    | { kind: "fork"; session: string; at: string; ephemeral?: true };
};
export interface SdkDependencies {
  executable: string;
  run: RunCallback;
  /** Synchronous parser callbacks start work in the session's own task map. */
  startCallback(effect: Effect.Effect<unknown, EngineEnded>): void;
  env: Readonly<Record<string, string | undefined>>;
  sdk: Sdk;
  spawn(options: SpawnOptions): SpawnedProcess & { look(): Promise<void>; end(): Promise<void> };
  readonly identity: Effect.Effect<{ signedIn: boolean; label?: string }, StartFailure>;
  /** Links the person's skills into Claude's skills folder before starting a
   * session; logs failures and never blocks startup. */
  readonly linkSkills: Effect.Effect<void>;
}
