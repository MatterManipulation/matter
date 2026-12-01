import { expect, onTestFinished, test } from "vitest";
import { fixture } from "./fixture.ts";
import { testHost } from "./host-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

test.each(["uses undeclared", "uses less", "serves undeclared", "implements less"])(
  "%s tells the person how to recover",
  async (kind) => {
    const root = await tempFolder("declaration-recovery");
    const { home, installed } = await fixture(
      root,
      kind === "uses undeclared"
        ? {
            dependency: { quark: "provider", service: "provider.workspace" },
          }
        : {},
    );
    const quark = installed[0];
    if (!quark) throw new Error("Fixture wasn't installed");
    if (kind === "uses undeclared") {
      quark.manifest.optionalDependencies = {};
    }
    if (kind === "uses less")
      quark.manifest.optionalDependencies = {
        provider: { "provider.workspace": { version: 1, members: {} } },
      };
    if (kind === "serves undeclared") quark.manifest.services = {};
    if (kind === "implements less") {
      const service = Object.values(quark.manifest.services ?? {})[0];
      if (!service) throw new Error("Fixture has no service");
      quark.manifest.services = { ...quark.manifest.services, "fixture.missing": service };
    }
    const host = testHost(installed, home);
    onTestFinished(() => host.dispose());
    await host.start();
    expect(host.state.quarks[0]?.status).toBe("failed");
    expect(host.state.quarks[0]?.error).toContain("Ask your agent to rebuild the quark.");
    expect(host.state.quarks[0]?.detail).toContain("Build the quark again.");
  },
);
