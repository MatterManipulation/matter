/** Protocol kinds, with the words used when an engine supplies no title. */
export const TOOL_KIND_TITLES = {
  read: "Read a file",
  edit: "Edit a file",
  delete: "Delete a file",
  move: "Move a file",
  search: "Search files",
  execute: "Run a command",
  think: "Start a subagent",
  fetch: "Use the web",
  switch_mode: "Change how it works",
  other: "Use a tool",
};

export type ToolKind = keyof typeof TOOL_KIND_TITLES;
export const isToolKind = (kind: string): kind is ToolKind => Object.hasOwn(TOOL_KIND_TITLES, kind);
