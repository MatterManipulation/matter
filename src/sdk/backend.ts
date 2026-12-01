/** `@matter/sdk/backend`: a quark's backend, its process's code. */

export type {
  Describers,
  Followed,
  Handlers,
  Implementation,
  QuarkDefinition,
  QuarkSpec,
  RunServices,
} from "./backend/quark.ts";
export { defineQuark, implement } from "./backend/quark.ts";
export type {
  Caller,
  ChoiceAsk,
  Command,
  CommandOptions,
  Confirmation,
  GluonChanges,
  GluonRefFailure,
  Notification,
  Pty,
  QuarkAgent,
  QuarkAgentDescriptor,
  QuarkAgentMessage,
  QuarkState,
  StoredOptions,
  TypedAsk,
  WebRecorder,
  WebRecordOptions,
} from "./backend/services.ts";
export {
  Agents,
  Call,
  Copies,
  Forks,
  Generate,
  Gluons,
  Loopback,
  Palette,
  Person,
  Poller,
  Processes,
  Quark,
  Secrets,
  Settings,
  Setup,
  Shell,
  ShellRefused,
  State,
  Web,
  Windows,
} from "./backend/services.ts";
export { callLine } from "./described-call.ts";
export type { NameRequest } from "./naming.ts";
