import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";

export class ConversationNeedsEngine extends matterFailure<ConversationNeedsEngine>()(
  "AGENT_NO_ENGINE",
  {
    message: "No agent is chosen for this conversation yet.",
    guidance: "Choose an agent in Matter's conversation.",
    agentGuidance:
      "Choose an installed engine before using this conversation. For a quark agent, pass engine in its descriptor to agents.get.",
  },
) {}
export class ConversationClosed extends matterFailure<ConversationClosed>()("AGENT_CLOSED", {
  fields: { engine: Schema.String },
  message: ({ engine }) => `The agent stopped before it could switch to ${engine}.`,
}) {}
export class ForkUnavailable extends matterFailure<ForkUnavailable>()("FORK_UNAVAILABLE", {
  message: "A new chat can start only from a finished answer.",
  agentGuidance: "Fork from the end of a finished turn.",
}) {}

/** An agent a quark opened with access "read" starts without its folder's own
 * setup, and this engine has no way to start so (`EngineDriver.untrustedFolders`). */
export class ReadOnlyFolderUnsupported extends matterFailure<ReadOnlyFolderUnsupported>()(
  "READ_ONLY_FOLDER_UNSUPPORTED",
  {
    fields: { engine: Schema.String },
    message: ({ engine }) =>
      `${engine} can't start in this folder without loading the folder's own setup, which this agent never does.`,
    guidance: "Choose another engine.",
  },
) {}

export class AgentNotOpen extends matterFailure<AgentNotOpen>()("AGENT_NOT_OPEN", {
  fields: { key: Schema.String },
  message: "This agent isn't open.",
  guidance: "Open the agent from its quark.",
  agentGuidance: ({ key }) => `Get it with agents.get first.\nNo agent ${key} is open.`,
}) {}
export class AgentGone extends matterFailure<AgentGone>()("AGENT_GONE", {
  message: "That agent isn't there any more.",
  guidance: "Its quark replaced it with a new one, which its window shows now.",
}) {}
export class AgentNotFound extends matterFailure<AgentNotFound>()("AGENT_NOT_FOUND", {
  fields: { key: Schema.String, choosing: Schema.optionalKey(Schema.Boolean) },
  message: "This agent hasn't been saved.",
  guidance: "Open a new agent from the quark.",
}) {
  get agentGuidance() {
    const step = this.choosing
      ? "Get it with agents.get and a descriptor to make it."
      : "Get it with a descriptor to make it.";
    return `${step}\nNo agent ${this.key} is recorded.`;
  }
}
export class AgentOptionUnavailable extends matterFailure<AgentOptionUnavailable>()(
  "AGENT_OPTION_UNAVAILABLE",
  {
    message: "This choice is not offered by the agent.",
    guidance: "Choose a value the agent offers.",
  },
) {}
export class QuestionGone extends matterFailure<QuestionGone>()("QUESTION_GONE", {
  message: "No such agent question waits.",
  agentGuidance:
    "It was answered, withdrawn, or was never this agent's own question. Carry on; do not retry this ID.",
}) {}
export class AgentExists extends matterFailure<AgentExists>()("AGENT_EXISTS", {
  fields: { key: Schema.String },
  message: "This agent has already been saved.",
  agentGuidance: ({ key }) =>
    `Keep the fork under a key no agent of the quark has.\nAn agent ${key} is recorded already.`,
}) {}
export class AgentDescriptorChanged extends matterFailure<AgentDescriptorChanged>()(
  "AGENT_DESCRIPTOR_CHANGED",
  {
    fields: { folder: Schema.String },
    message: "This agent was recorded with another folder.",
    guidance: "Delete the agent first, or open it with the folder it has.",
  },
) {}
export class AgentFolderMissing extends matterFailure<AgentFolderMissing>()(
  "AGENT_FOLDER_MISSING",
  {
    fields: { folder: Schema.String },
    message: "This agent's folder isn't available.",
    guidance: "Choose a folder that exists.",
    agentGuidance: ({ folder }) => `Choose a folder that exists.\n${folder} isn't a folder.`,
  },
) {}
export class OwnConversationGone extends matterFailure<OwnConversationGone>()("CONVERSATION_GONE", {
  message: "This conversation is gone.",
  guidance: "Open another.",
}) {}
export class SideUnavailable extends matterFailure<SideUnavailable>()("SIDE_UNAVAILABLE", {
  message: "Ask a side question once the agent has answered.",
}) {}
export class SideReadOnly extends matterFailure<SideReadOnly>()("SIDE_READ_ONLY", {
  message: "A side question only reads.",
}) {}
export class SideEngineFixed extends matterFailure<SideEngineFixed>()("SIDE_ENGINE_FIXED", {
  message: "A side question stays on its conversation's agent.",
}) {}
export class HelperFixed extends matterFailure<HelperFixed>()("HELPER_FIXED", {
  message: "A helper keeps the engine it was started with, and plans nothing.",
}) {}
export class AgentNotReady extends matterFailure<AgentNotReady>()("AGENT_NOT_READY", {
  message: "Matter's agent isn't ready yet",
  guidance: "Choose an agent first.",
}) {}
export class FallbackRefused extends matterFailure<FallbackRefused>()("AGENT_ENGINE_REFUSED", {
  message: "It stayed on its engine",
}) {}
export class FeedClosed extends matterFailure<FeedClosed>()("AGENT_CLOSED", {
  fields: { reason: Schema.String },
  message: ({ reason }) => `The agent closed: ${reason}.`,
}) {}

/** Each instance of a module's failure classes. */
type FailuresOf<M> = {
  [K in keyof M]: M[K] extends abstract new (...args: never[]) => infer Made ? Made : never;
}[keyof M];
/** Every failure a conversation declares: its engine session's, its own and
 * its owners' (`service-failures.ts`), and the home's as its files are read
 * and written. */
export type ConversationError =
  | import("./engine-session/failures.ts").SessionError
  | FailuresOf<typeof import("./conversation-failures.ts")>
  | FailuresOf<typeof import("./service-failures.ts")>
  | import("./engine.ts").SetupFailure
  | import("../home/file.ts").HomeFileUnreadable
  | import("../home/file.ts").HomeFileWriteFailed;
