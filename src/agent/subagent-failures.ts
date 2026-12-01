import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";

const fields = {
  words: Schema.String,
  hint: Schema.optionalKey(Schema.String),
  agentHint: Schema.optionalKey(Schema.String),
  report: Schema.optionalKey(Schema.String),
};
export class SubagentQuestionGone extends matterFailure<SubagentQuestionGone>()(
  "SUBAGENT_QUESTION_GONE",
  {
    message: "No such subagent question waits.",
    agentGuidance:
      "The person answered it, it was withdrawn, or it was never this session's own subagent question. Carry on; do not retry this ID.",
  },
) {}

export class SubagentAnswerInvalid extends matterFailure<SubagentAnswerInvalid>()(
  "SUBAGENT_ANSWER_INVALID",
  {
    fields: { expected: Schema.String },
    unsent: ["expected"],
    message: "The answer doesn't fit the subagent's question.",
    agentGuidance: ({ expected }) =>
      `The card still waits. Answer with the field keys and values it accepts: ${expected}`,
  },
) {}
/** A message from another computer to a helper this computer no longer
 * keeps: it ended, and was let go; its asker words it (`NotKeptThere`). */
export class SubagentNotKept extends matterFailure<SubagentNotKept>()("SUBAGENT_NOT_KEPT", {
  message: "That subagent ended and is no longer kept here.",
  agentGuidance: `Start another with ${MATTER_TOOLS.subagentStart}.`,
}) {}

/** A start from another computer named a folder this computer doesn't
 * have: refused before anything of it exists, in words its agent acts on. */
export class SubagentFolderMissing extends matterFailure<SubagentFolderMissing>()(
  "SUBAGENT_FOLDER_MISSING",
  {
    fields: { folder: Schema.String },
    // Its asker words it with this computer's name, which it knows (`FolderMissingThere`).
    message: ({ folder }) => `${folder} isn't a folder here.`,
    agentGuidance: `Give folder an absolute path of a folder on that computer, or leave it out to work where its Matter conversation works. ${MATTER_TOOLS.subagentStart} started nothing.`,
  },
) {}

/** The starter asked for more access than its helpers get: `bound`, as the
 * tool's `access` names it, is the most they get now. */
export class SubagentAccessRefused extends matterFailure<SubagentAccessRefused>()(
  "SUBAGENT_ACCESS_REFUSED",
  {
    fields: { asked: Schema.String, bound: Schema.String },
    unsent: ["asked"],
    message: ({ asked, bound }) =>
      `A helper here gets at most ${bound} access, so it can't have ${asked}.`,
    agentGuidance: ({ bound }) =>
      `The bound is the person's mode and this session's. Ask for ${bound} or less, or leave access out.`,
  },
) {}
/** A worktree was asked for where no quark makes them: the conversation is no
 * quark's, or its quark serves no `Copies`. */
export class SubagentNoWorktree extends matterFailure<SubagentNoWorktree>()(
  "SUBAGENT_NO_WORKTREE",
  {
    message: "Nothing here gives a subagent a worktree of its own.",
    agentGuidance: `Leave isolation out: the subagent works in this conversation's folder. ${MATTER_TOOLS.subagentStart} started nothing.`,
  },
) {}
/** A helper another helper started: only its starter and its tree's own
 * agent stop it. */
export class SubagentNotYours extends matterFailure<SubagentNotYours>()("SUBAGENT_NOT_YOURS", {
  message: "Only the agent that started this subagent, or this conversation's own agent, stops it.",
  agentGuidance: `Send it a message with ${MATTER_TOOLS.subagentSend} instead.`,
}) {}
export class SubagentChoiceRefused extends matterFailure<SubagentChoiceRefused>()(
  "SUBAGENT_CHOICE_REFUSED",
  {
    fields,
    message: ({ words }) => words,
  },
) {
  get guidance() {
    return this.hint;
  }
  get agentGuidance() {
    return this.agentHint;
  }
  get detail() {
    return this.report ? { report: this.report } : undefined;
  }
}
export class SubagentEngineUnavailable extends matterFailure<SubagentEngineUnavailable>()(
  "SUBAGENT_ENGINE_UNAVAILABLE",
  {
    fields,
    message: ({ words }) => words,
  },
) {
  get guidance() {
    return this.hint;
  }
  get agentGuidance() {
    return this.agentHint;
  }
  get detail() {
    return this.report ? { report: this.report } : undefined;
  }
}
export class SubagentUnknown extends matterFailure<SubagentUnknown>()("SUBAGENT_UNKNOWN", {
  fields,
  message: ({ words }) => words,
}) {
  get guidance() {
    return this.hint;
  }
  get agentGuidance() {
    return this.agentHint;
  }
  get detail() {
    return this.report ? { report: this.report } : undefined;
  }
}
/** A name two helpers of the tree share: neither is chosen for the caller. */
export class SubagentNameShared extends matterFailure<SubagentNameShared>()(
  "SUBAGENT_NAME_SHARED",
  {
    fields: { called: Schema.String, which: Schema.String },
    unsent: ["called"],
    message: ({ called }) => `More than one subagent here is named "${called}".`,
    agentGuidance: ({ which }) => `Name the one you mean by its ID: ${which}.`,
  },
) {}
export class SubagentNotWorking extends matterFailure<SubagentNotWorking>()(
  "SUBAGENT_NOT_WORKING",
  {
    fields,
    message: ({ words }) => words,
  },
) {
  get guidance() {
    return this.hint;
  }
  get agentGuidance() {
    return this.agentHint;
  }
  get detail() {
    return this.report ? { report: this.report } : undefined;
  }
}
export class SubagentInputInvalid extends matterFailure<SubagentInputInvalid>()("SUBAGENT_INPUT", {
  fields,
  message: "The subagent couldn't use those details.",
}) {
  get guidance() {
    return this.hint;
  }
  get agentGuidance() {
    return this.agentHint ? `${this.agentHint} ${this.words}` : this.words;
  }
  get detail() {
    return this.report ? { report: this.report } : undefined;
  }
}

/** A subagent another computer's agent started here, whose work here was
 * closed: that computer stopped following it, or was unpaired. */
export class SubagentClosedHere extends matterFailure<SubagentClosedHere>()("SUBAGENT_CLOSED", {
  message: "That subagent's work is closed on that computer: it takes no more.",
  agentGuidance: "Read what it did with matter_subagent_read, or start another.",
}) {}

/** An agent outside Matter has no conversation of Matter's to hold a subagent. */
export class SubagentNoConversation extends matterFailure<SubagentNoConversation>()(
  "SUBAGENT_NO_CONVERSATION",
  {
    message: "Only an agent in Matter starts subagents: they are conversations of its own.",
    agentGuidance: "Use your own client's subagents instead.",
  },
) {}
