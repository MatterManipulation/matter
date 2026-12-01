import { expect, test } from "vitest";
import type { InstalledQuark } from "../src/home/registry.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { allowedActionRefusal } from "../src/server/allowed-actions.ts";

/** Mail at `revision`, its package asking for `send`. */
const mail = (revision: string) =>
  ({
    installation: "mail-1",
    revision,
    manifest: { id: "mail", title: "Mail", permissions: [{ id: "send", title: "Send mail" }] },
  }) as unknown as InstalledQuark;
const running = { installation: "mail-1", status: "ready" } as QuarkDescriptor;

test("a switch is changed only for the package its row showed: one replaced since, reusing the action's ID, is refused", () => {
  const shown = "a".repeat(64);
  expect(allowedActionRefusal(mail(shown), running, shown, "send", true)).toBeUndefined();
  // Replaced between the page's last redraw and the click: the new package's
  // `send` may mean something else.
  for (const allowed of [true, false])
    expect(
      allowedActionRefusal(mail("b".repeat(64)), running, shown, "send", allowed),
    ).toMatchObject({
      code: "QUARK_CHANGED",
    });
});
