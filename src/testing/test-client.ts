// A typed `QuarkClient` fixture for window tests so no test has to cast
// `client={{} as never}`. Pickers return null (cancelled), actions resolve
// void, `fileUrl` returns a deterministic URL, and `placeFile` rejects unless
// the test supplies it explicitly.
import { matterFailureOf } from "../sdk/coded-error.ts";
import type { QuarkClient } from "../sdk/contracts.ts";

/**
 * A typed `QuarkClient` fixture for window tests, overriding any methods the
 * test cares about (`openExternal`, `openSettings`, `pickFile`, etc.).
 */
export function testClient(overrides: Partial<QuarkClient> = {}): QuarkClient {
  return {
    openSettings: () => {},
    pickDirectory: async () => null,
    pickFile: async () => null,
    pickSaveFile: async () => null,
    pathOf: () => null,
    placeFile: async () => {
      throw matterFailureOf({
        code: "NOT_IN_MATTER",
        message: "placeFile is not configured in this test.",
      });
    },
    fileUrl: (path) => `file://${path}`,
    openPath: async () => {},
    showInFolder: async () => {},
    openExternal: async () => {},
    handToDraft: async () => {},
    ...overrides,
  };
}
