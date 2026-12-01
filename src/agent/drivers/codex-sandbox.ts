const READ_ONLY = { type: "readOnly", networkAccess: false } as const;

/** What Codex's sandbox lets through in each of Matter's modes on it. */
export const CODEX_SANDBOXES = {
  "agent-full-access": { type: "dangerFullAccess" },
  agent: {
    type: "workspaceWrite",
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  },
  "read-only": READ_ONLY,
  plan: READ_ONLY,
} as const;
