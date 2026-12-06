import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type ClaudeStream, takenUuids } from "./claude-stream.ts";
import { late, NOTIFICATIONS, SUBAGENT_ENDS, subagentCall } from "./claude-stream-parts.ts";
import { commandOf, handbackText, startsSubagent } from "./claude-tools.ts";
export function readSystem(this: ClaudeStream, message: Extract<SDKMessage, { type: "system" }>) {
  switch (message.subtype) {
    case "init":
      // Another session than the one it holds, as after /clear: Matter takes
      // that one up again, and tells it what the last one was told.
      if (this.session !== undefined && message.session_id !== this.session) {
        this.session = message.session_id;
        this.emit({ kind: "session", id: message.session_id });
      }
      this.terminalCommands = new Set(message.terminal_slash_commands ?? []);
      this.skillNames = new Set(message.skills);
      this.fastReported(message.fast_mode_state, message.fast_mode_disabled_reason);
      this.emit({ kind: "catalogue" });
      this.modeIs(message.permissionMode);
      this.acknowledge(takenUuids(message));
      return;
    case "status":
      if (message.permissionMode) this.modeIs(message.permissionMode);
      if (message.status === "compacting" && !this.compacting) {
        this.compacting = true;
        this.emit({ kind: "compaction", turn: this.running ?? null, state: "running" });
      } else if (message.compact_result === "failed") {
        this.compacting = false;
        this.emit({ kind: "compaction", turn: this.running ?? null, state: "failed" });
      }
      this.acknowledge(takenUuids(message));
      return;
    case "compact_boundary": {
      // Its size after is read as the context's reading is (`compactedTo`):
      // Claude Code's `post_tokens` counts only the conversation it kept.
      this.compacting = false;
      const { trigger, pre_tokens } = message.compact_metadata;
      this.compacted = { turn: this.running ?? null, trigger, before: pre_tokens };
      return;
    }
    // Claude says each retry of a request it sends: one with no HTTP status
    // never reached its service.
    case "api_retry":
      return this.emit({ kind: "retrying", unreachable: message.error_status === null });
    case "commands_changed":
      this.allCommands = message.commands;
      return this.emit({ kind: "catalogue" });
    case "task_started": {
      // A shell task: a background command while the roster holds it.
      if (message.task_type === "local_bash") {
        const started = message.tool_use_id ? this.calls.get(message.tool_use_id) : undefined;
        const command = started && commandOf(started.name, started.input);
        if (!message.tool_use_id || command === undefined) return;
        this.shells.set(message.task_id, { call: message.tool_use_id, command });
        return this.tellBackground();
      }
      // A resumed subagent keeps its task and its first call, which its
      // work still names as parent; its new run starts from another call.
      const known = this.subagents.get(message.task_id);
      if (known) {
        if (late(known, message.run_id)) return;
        const started =
          message.run_id !== undefined ? message.run_id !== known.run : !known.running;
        known.running = true;
        if (message.run_id) known.run = message.run_id;
        return this.emit({
          kind: "subagent",
          call: known.call,
          state: "running",
          ...(started ? { started: true } : {}),
        });
      }
      const call = message.tool_use_id ? this.calls.get(message.tool_use_id) : undefined;
      if (!message.tool_use_id || !call || !startsSubagent(call.name)) return;
      call.task = message.task_id;
      // Its effort is the call's when it set one, which outranks its type's;
      // a fork runs at its parent's, which Claude Code doesn't report.
      const input = Option.getOrUndefined(Schema.decodeUnknownOption(subagentCall)(call.input));
      const asked =
        input !== undefined && input.subagent_type !== "fork" ? input.effort : undefined;
      this.subagents.set(message.task_id, {
        call: message.tool_use_id,
        ...(message.run_id ? { run: message.run_id } : {}),
        running: true,
        ...(asked ? { asked } : {}),
      });
      return this.emit({
        kind: "subagent",
        call: message.tool_use_id,
        state: "running",
        description: message.description,
        runs: { engine: "claude" },
      });
    }
    case "task_progress": {
      const subagent = this.subagents.get(message.task_id);
      if (!subagent?.running || late(subagent, message.run_id)) return;
      return this.emit({
        kind: "subagent",
        call: subagent.call,
        state: "running",
        summary: message.summary ?? message.description,
      });
    }
    case "task_notification": {
      // Told before or after the task leaves the ones that run.
      const shell = this.shells.delete(message.task_id);
      if (message.status === "stopped") {
        if (this.tasks.has(message.task_id)) this.stopped.add(message.task_id);
        this.wakes.delete(message.task_id);
      }
      if (shell || message.status === "stopped") this.tellBackground();
      const subagent = this.subagents.get(message.task_id);
      if (!subagent?.running || late(subagent, message.run_id)) return;
      subagent.running = false;
      // A report handed back, which its public type doesn't declare yet, is
      // its call's result; the summary beside it only says where it went.
      const report = handbackText(
        "handback_report" in message ? message.handback_report : undefined,
      );
      return this.emit({
        kind: "subagent",
        call: subagent.call,
        state: SUBAGENT_ENDS[message.status],
        ...(report !== undefined
          ? { report }
          : message.summary
            ? { summary: message.summary }
            : {}),
      });
    }
    case "notification":
      return this.emit({
        kind: "notice",
        text: NOTIFICATIONS[message.key] ?? message.text,
        severity:
          message.priority === "high" || message.priority === "immediate" ? "warning" : "info",
      });
    // Another model answers in place of the one chosen.
    case "model_refusal_fallback":
      return this.emit({ kind: "notice", text: message.content, severity: "warning" });
    case "local_command_output":
      return this.emit({
        kind: "text",
        ...this.work(),
        message: message.uuid,
        delta: message.content,
      });
    case "background_tasks_changed": {
      const all = new Set(message.tasks.map((task) => task.task_id));
      for (const id of this.tasks) if (!all.has(id) && !this.stopped.delete(id)) this.wakes.add(id);
      this.tasks = new Set(message.tasks.flatMap((task) => (task.ambient ? [] : [task.task_id])));
      return this.tellBackground();
    }
    case "session_state_changed":
      // Idle is the engine's word that nothing runs: a turn still running
      // went without its result.
      if (message.state === "idle" && this.running !== undefined) {
        this.finish(this.running, {
          outcome: "failed",
          ...this.failure(),
          report: "The turn ended without a result",
        });
      }
      // Nor does anything wait to be taken up.
      if (message.state === "idle") {
        this.wakes.clear();
        this.tellBackground();
      }
      return;
    default:
      return;
  }
}
