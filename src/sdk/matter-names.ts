// What Matter itself is called where quarks are named too: its endpoint and
// its tools on it, the IDs no quark may take, and the key of its own allowed
// action; and how a call of any MCP tool reads to people.

/** The name each engine knows Matter's endpoint by, among the person's own MCP servers. */
export const MATTER_SERVER = "matter";

/** Matter's own agent tools, served on the MCP endpoint beside the quarks'. */
export const MATTER_TOOLS = {
  windows: "matter_windows",
  open: "matter_window_open",
  close: "matter_window_close",
  screenshot: "matter_screenshot",
  record: "matter_record",
  windowRead: "matter_window_read",
  quarkGuide: "matter_quark_guide",
  quarks: "matter_quarks",
  log: "matter_log",
  marketplaces: "matter_marketplaces",
  marketplaceAdd: "matter_marketplace_add",
  marketplaceRemove: "matter_marketplace_remove",
  quarkInstall: "matter_quark_install",
  quarkInstallFolder: "matter_quark_install_folder",
  quarkRemove: "matter_quark_remove",
  quarkSwitch: "matter_quark_switch",
  quarkRestart: "matter_quark_restart",
  quarkSource: "matter_quark_source",
  quarkUpstream: "matter_quark_upstream",
  quarkOperations: "matter_quark_operations",
  quarkCall: "matter_quark_call",
  skill: "matter_skill",
  task: "matter_task",
  taskCancel: "matter_task_cancel",
  gluons: "matter_gluons",
  secretRequest: "matter_secret_request",
  schedules: "matter_schedules",
  scheduleSet: "matter_schedule_set",
  scheduleRemove: "matter_schedule_remove",
  scheduleRun: "matter_schedule_run",
  script: "matter_script",
  htmlPreview: "matter_html_preview",
  htmlRender: "matter_html_render",
  engines: "matter_engines",
  subagentStart: "matter_subagent_start",
  subagentSend: "matter_subagent_send",
  subagentStop: "matter_subagent_stop",
  subagentAnswer: "matter_subagent_answer",
  subagentRead: "matter_subagent_read",
  subagentWait: "matter_subagent_wait",
  remoteAccess: "matter_remote_access",
  remoteAccessSet: "matter_remote_access_set",
  remoteAccessPair: "matter_remote_access_pair",
  computers: "matter_computers",
  computerAdd: "matter_computer_add",
  computerRename: "matter_computer_rename",
  computerRemove: "matter_computer_remove",
  computerUpdate: "matter_computer_update",
  appearance: "matter_appearance",
} as const;
export const MATTER_TOOL_NAMES: readonly string[] = Object.values(MATTER_TOOLS);
/** The tools an engine that holds Matter's tools back keeps loaded: the one
 * an agent needs before it knows to look for the rest. Claude Code reads it
 * as the tool's `anthropic/alwaysLoad`; Pi's gate lists these direct. */
export const ALWAYS_LOADED_TOOLS: readonly string[] = [MATTER_TOOLS.subagentStart];
export type MatterToolName = (typeof MATTER_TOOLS)[keyof typeof MATTER_TOOLS];
/** Each of Matter's tools by its plain name for people: the title agents see
 * it listed under, and how a call of it reads in a conversation. */
export const MATTER_TOOL_TITLES: Readonly<Record<MatterToolName, string>> = {
  [MATTER_TOOLS.windows]: "List Matter's windows",
  [MATTER_TOOLS.open]: "Open a window",
  [MATTER_TOOLS.close]: "Close a window",
  [MATTER_TOOLS.screenshot]: "See Matter's windows",
  [MATTER_TOOLS.record]: "Record a window",
  [MATTER_TOOLS.windowRead]: "Read a window's parts",
  [MATTER_TOOLS.quarkGuide]: "Read the guide to building quarks",
  [MATTER_TOOLS.quarks]: "List the installed quarks",
  [MATTER_TOOLS.log]: "Read Matter's logs",
  [MATTER_TOOLS.marketplaces]: "List marketplaces and their quarks",
  [MATTER_TOOLS.marketplaceAdd]: "Add a marketplace",
  [MATTER_TOOLS.marketplaceRemove]: "Remove a marketplace",
  [MATTER_TOOLS.quarkInstall]: "Install a quark from Git",
  [MATTER_TOOLS.quarkInstallFolder]: "Install a quark from a folder",
  [MATTER_TOOLS.quarkRemove]: "Remove a quark",
  [MATTER_TOOLS.quarkSwitch]: "Turn a quark on or off",
  [MATTER_TOOLS.quarkRestart]: "Start a failed quark again",
  [MATTER_TOOLS.quarkSource]: "Get a quark's source",
  [MATTER_TOOLS.quarkUpstream]: "Get a changed quark's update",
  [MATTER_TOOLS.quarkOperations]: "List a quark's operations",
  [MATTER_TOOLS.quarkCall]: "Call a quark's operation",
  [MATTER_TOOLS.skill]: "Read a skill",
  [MATTER_TOOLS.task]: "Check a task",
  [MATTER_TOOLS.taskCancel]: "Cancel a task",
  [MATTER_TOOLS.gluons]: "Find gluons",
  [MATTER_TOOLS.secretRequest]: "Ask the person for a quark's secret",
  [MATTER_TOOLS.schedules]: "List schedules",
  [MATTER_TOOLS.scheduleSet]: "Set a schedule",
  [MATTER_TOOLS.scheduleRemove]: "Remove a schedule",
  [MATTER_TOOLS.scheduleRun]: "Run a schedule now",
  [MATTER_TOOLS.script]: "Look things up",
  [MATTER_TOOLS.htmlPreview]: "Preview a page",
  [MATTER_TOOLS.htmlRender]: "Show a page",
  [MATTER_TOOLS.engines]: "List the engines and models",
  [MATTER_TOOLS.subagentStart]: "Start a subagent",
  [MATTER_TOOLS.subagentSend]: "Send a subagent a message",
  [MATTER_TOOLS.subagentStop]: "Stop a subagent",
  [MATTER_TOOLS.subagentAnswer]: "Answer a subagent's question",
  [MATTER_TOOLS.subagentRead]: "Read a subagent",
  [MATTER_TOOLS.subagentWait]: "Wait for subagents",
  [MATTER_TOOLS.remoteAccess]: "Check Remote access",
  [MATTER_TOOLS.remoteAccessSet]: "Turn Remote access on or off",
  [MATTER_TOOLS.remoteAccessPair]: "Ask the person to pair a device",
  [MATTER_TOOLS.computers]: "List the computers",
  [MATTER_TOOLS.computerAdd]: "Ask the person to add a computer",
  [MATTER_TOOLS.computerRename]: "Rename this computer",
  [MATTER_TOOLS.computerRemove]: "Remove a computer",
  [MATTER_TOOLS.computerUpdate]: "Update Matter on a computer",
  [MATTER_TOOLS.appearance]: "Matter's look",
};
/** What a call of `server`'s MCP tool `tool` reads as to people, as its step
 * in a conversation names it: one of Matter's own by its title, any other by
 * its own name, words apart. A quark's operation, whose title only Matter's
 * page knows, reads by its name here. */
export function mcpStepName({ server, tool }: { server: string; tool: string }): string {
  const own = server === MATTER_SERVER ? tool : undefined;
  if (own !== undefined && Object.hasOwn(MATTER_TOOL_TITLES, own))
    return MATTER_TOOL_TITLES[own as MatterToolName];
  return (own?.replace(/^matter_/, "") ?? tool).replace(/_+/g, " ");
}

/** IDs no quark may take. A fixed list so a tool added later never takes an
 * ID an existing quark may use: Matter's own namespaces (`matter`, `core`),
 * its kit packages in `@matter/` (`sdk`, `ui`, `testing`), and the prefixes
 * of Matter's multi-word tools (`matter_<word>_…`). A future multi-tool
 * family goes under `matter_core_…` or `matter_<one word>`. */
export const RESERVED_QUARK_IDS: readonly string[] = [
  "matter",
  "core",
  "sdk",
  "ui",
  "testing",
  "window",
  "quark",
  "marketplace",
  "task",
  "secret",
  "schedule",
  "html",
  "subagent",
  "remote",
  "computer",
];

/** Where tools/list marks a tool of Matter's that asks the person itself, on
 * Matter's own card, on every call that acts (`MatterTool.asksThePerson`). */
export const ASKS_THE_PERSON = "matter/asksThePerson";
