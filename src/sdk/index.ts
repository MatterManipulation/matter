export type { AgentEngineChoice } from "./agents.ts";

/** Shared contracts: safe in a backend, window or public contract package. */

export type {
  AgentChange,
  AgentEntry,
  AgentFailure,
  AgentFailureCause,
  AgentJournal,
  AgentNews,
  AgentSnapshot,
} from "./agent-entries.ts";
export type { QuestionAnswer, QuestionField } from "./agent-questions.ts";
export { questionAnswerSchema } from "./agent-questions-schema.ts";
export type {
  AgentChoice,
  AgentEngineOptions,
  AgentStanding,
  AgentState,
  AgentStatus,
} from "./agent-state.ts";
export {
  AGENT_STANDING_WORDS,
  AGENT_STANDS_ON_PERSON,
  agentStandingOf,
  agentStandingSchema,
  agentStateSchema,
  DEFAULT_CHOICE,
  MODEL_OPTION,
} from "./agent-state.ts";
export type {
  AgentAccess,
  AgentDescriptor,
  AgentForkPlace,
  AgentForkRequest,
  AgentKey,
  AgentMessage,
  PersonMessage,
} from "./agents.ts";
export {
  AGENT_MESSAGE_MAX,
  AgentEngine,
  agentDescriptorSchema,
  agentEngineName,
  agentKeySchema,
  personMessageSchema,
} from "./agents.ts";
export type { AgentAttachment } from "./attachments.ts";
export { ATTACHMENTS_PER_MESSAGE } from "./attachments.ts";
export type { CallAgent, CallAgentChange } from "./call-agent.ts";
export type {
  AnyCodedErrorClass,
  CodedErrorWords,
  CodedFailure,
  MatterFailure,
} from "./coded-error.ts";
export { CodedError, isCodedFailure, isMatterFailure } from "./coded-error.ts";
export type { ContextItem } from "./context-items.ts";
export { CONTEXT_LIMITS, QUOTES_PER_MESSAGE } from "./context-items.ts";
export type { ConversationAddress } from "./conversations.ts";
export type { DraftHandoff } from "./draft-handoff.ts";
export {
  ActionUnconfirmed,
  AgentForkRefused,
  AgentUnavailable,
  ConfirmationBusy,
  Declined,
  DependencyUnavailable,
  GenerateBusy,
  GenerateFailure,
  GenerateLimited,
  GenerateTimedOut,
  GenerateTooLarge,
  GenerateUnavailable,
  GenerateUnreadable,
  GluonGone,
  GluonKindUnknown,
  InvalidInput,
  NotListed,
  PermissionOff,
  ProcessFailed,
  StateMigrationFailed,
  StateUnreadable,
  StateWriteFailed,
  UnexpectedFailure,
  WebFailed,
} from "./failures.ts";
export type {
  GluonAddress,
  GluonDescription,
  GluonItem,
  GluonPage,
  GluonRef,
  GluonState,
} from "./gluons.ts";
export { GLUON_LIMITS, gluonKey, gluonLines } from "./gluons.ts";
export { gluonRefSchema } from "./gluons-schema.ts";
export type { JsonValue } from "./json.ts";
export type { PermissionKey, QuarkKeys, SecretKey } from "./keys.ts";
export { QUARK_LIMITS } from "./limits.ts";
export { NAME_MAX } from "./naming.ts";
export { NOTIFICATION_LIMITS } from "./notifications.ts";
export type { PaletteEntry, PaletteSearch, PaletteTarget } from "./palette.ts";
export { PALETTE_LIMITS } from "./palette.ts";
// What a client call rejects with, as `ProblemNotice` draws it, its code kept.
export { type Problem, problemOf } from "./problems.ts";
export type { Availability, ClientOf, ContractVersion, Uses } from "./public-interface.ts";
export { publicInterface } from "./public-interface.ts";
export type { CommandRef, CommandSpec } from "./quark-commands.ts";
export { defineCommands } from "./quark-commands.ts";
export type {
  FollowRef,
  FollowSpec,
  MethodRef,
  MethodSpec,
  Service,
  ServiceDeclaration,
  StateRef,
  ToolSpec,
  Wire,
  WireFields,
} from "./service.ts";
export { defineService } from "./service.ts";
export type { SecretRef, SettingRef, SettingSpec } from "./settings.ts";
export { defineSettings, Setting } from "./settings.ts";
export type { SetupNeed } from "./setup.ts";
export type { AgentAddress } from "./tool-caller.ts";
export type {
  WebAnswer,
  WebCapture,
  WebCommand,
  WebContextMenu,
  WebDirectives,
  WebDispatch,
  WebDownload,
  WebEvent,
  WebHandle,
  WebInputKind,
  WebPermission,
  WebProfile,
  WebRecording,
  WebRequestOfPage,
  WebSurfaceState,
} from "./web.ts";
export { WEB_LIMITS, WEB_RECORDING_LIMITS } from "./web.ts";
