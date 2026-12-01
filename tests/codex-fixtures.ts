export const MODELS = [
  {
    id: "gpt-6-luna",
    displayName: "GPT-6-Luna",
    description: "Quick.",
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: "low", description: "" },
      { reasoningEffort: "medium", description: "" },
      { reasoningEffort: "xhigh", description: "" },
    ],
    defaultReasoningEffort: "medium",
    inputModalities: ["text", "image"],
    serviceTiers: [{ id: "priority", name: "Fast", description: "1.5x speed" }],
    additionalSpeedTiers: ["fast"],
    isDefault: true,
  },
  {
    id: "gpt-5.6-luna",
    displayName: "GPT-5.6-Luna",
    description: "Older.",
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: "low", description: "" },
      { reasoningEffort: "medium", description: "" },
    ],
    defaultReasoningEffort: "low",
    inputModalities: ["text"],
    serviceTiers: [],
    isDefault: false,
  },
  {
    id: "internal",
    displayName: "Internal",
    description: "",
    hidden: true,
    supportedReasoningEfforts: [],
    defaultReasoningEffort: "low",
    inputModalities: [],
    serviceTiers: [],
    isDefault: false,
  },
];

/** `codex app-server` as a script: setup requests answer at once, every
 * other waits for the test to answer it, and the test says Codex's lines. */
/** A skill as `skills/list` lists one, in the session's folder. */
export const PROBE_SKILL = {
  name: "matter-probe",
  description: "Answers with a fixed word.",
  path: "/work/.agents/skills/matter-probe/SKILL.md",
  scope: "repo",
  enabled: true,
  pluginId: null,
};
