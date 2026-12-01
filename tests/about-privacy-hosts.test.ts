import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { MATTER_OUTBOUND_HOSTS, PRIVACY_CONNECTIONS } from "../src/contract/privacy.ts";

/**
 * Heuristic audit of hardcoded `http(s)://` literals in `src/`.
 *
 * This is a literal scan over non-test `.ts`/`.tsx` files in `src/` (not a
 * runtime network proxy): every hardcoded host found in `src/` must either be
 * declared in `MATTER_OUTBOUND_HOSTS` (with its plain-English explanation on
 * Settings → About and in the docs) OR appear in `NON_REQUEST_LITERAL_HOSTS`
 * below with why Matter does not fetch it. Adding a new hardcoded outbound URL
 * anywhere in `src/` fails this test until Settings → About and the docs are
 * updated to match.
 */
const NON_REQUEST_LITERAL_HOSTS: Readonly<Record<string, string>> = {
  "127.0.0.1": "Local loopback listener/proxy address, never leaves this computer.",
  localhost: "Local loopback example/listener address, never leaves this computer.",
  door: "Synthetic base URL (`http://door`) used only to parse local HTTP request paths.",
  "accounts.google.com":
    "Origin allow-check when opening the person's browser for Antigravity's own sign-in; Matter does not fetch it.",
  "github.com":
    "Public repository/issue links and placeholder text; Git sources are fetched only when the person adds them or via pinned official archives from mattermanipulation.com.",
  "json-schema.org": "JSON Schema `$schema` dialect URI constants, never fetched.",
  "login.tailscale.com": "Setup link shown for the person to open in their browser.",
  "tailscale.com": "Download link and terminal install command shown for the person to run.",
  "pi.dev":
    'Terminal install command (`by: "hand"`) shown for the person to run themselves; Matter does not fetch it.',
  "www.w3.org": "SVG XML namespace URI (`http://www.w3.org/2000/svg`), never fetched.",
};

const URL_LITERAL = /https?:\/\/[^\s`"'<>[\](){}\\,;]+/g;

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSourceFiles(full, out);
    else if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out;
}

describe("Settings → About privacy host audit", () => {
  test("every hardcoded outbound host in src/ matches MATTER_OUTBOUND_HOSTS", () => {
    const srcRoot = resolve("src");
    const foundHosts = new Map<string, string[]>();

    for (const file of walkSourceFiles(srcRoot)) {
      const content = readFileSync(file, "utf8");
      const lines = content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        for (const match of lines[i]?.matchAll(URL_LITERAL) ?? []) {
          const raw = match[0].replace(/[.)]+$/, "");
          // Template-interpolated hosts such as `https://${host}` belong to
          // person-chosen destinations (Git, Tailscale) named in PERSON_OUTBOUND_KINDS.
          if (/^https?:\/\/\$/.test(raw)) continue;
          let hostname: string;
          try {
            hostname = new URL(raw).hostname.toLowerCase();
          } catch {
            continue;
          }
          if (!hostname || hostname in NON_REQUEST_LITERAL_HOSTS) continue;
          const hits = foundHosts.get(hostname) ?? [];
          hits.push(`${relative(resolve("."), file)}:${i + 1}`);
          foundHosts.set(hostname, hits);
        }
      }
    }

    const declared = new Set(MATTER_OUTBOUND_HOSTS.map((entry) => entry.host));
    const discovered = new Set(foundHosts.keys());

    const undocumented = [...discovered]
      .filter((host) => !declared.has(host))
      .map((host) => `${host} (${(foundHosts.get(host) ?? []).join(", ")})`);
    const stale = [...declared].filter((host) => !discovered.has(host));

    expect(
      undocumented,
      "New hardcoded host in src/ must be added to MATTER_OUTBOUND_HOSTS",
    ).toEqual([]);
    expect(stale, "Stale host in MATTER_OUTBOUND_HOSTS no longer appears in src/").toEqual([]);
  });

  test("every declared host appears in Privacy disclosure, trust.md and data.md", () => {
    const trustDoc = readFileSync(resolve("docs/architecture/trust.md"), "utf8");
    const dataDoc = readFileSync(resolve("site/src/content/docs/use/data.md"), "utf8");
    const disclosedHosts = new Set(
      PRIVACY_CONNECTIONS.flatMap((group) => group.items.flatMap((item) => item.hosts ?? [])),
    );

    expect(MATTER_OUTBOUND_HOSTS.length).toBeGreaterThan(0);
    expect(PRIVACY_CONNECTIONS.length).toBeGreaterThan(0);

    for (const entry of MATTER_OUTBOUND_HOSTS) {
      expect(entry.sentence.trim().length).toBeGreaterThan(15);
      expect(
        disclosedHosts.has(entry.host),
        `About Privacy disclosure must list ${entry.host}`,
      ).toBe(true);
      expect(trustDoc, `docs/architecture/trust.md must mention ${entry.host}`).toContain(
        entry.host,
      );
      expect(dataDoc, `site/src/content/docs/use/data.md must mention ${entry.host}`).toContain(
        entry.host,
      );
    }

    for (const group of PRIVACY_CONNECTIONS) {
      expect(group.heading.trim().length).toBeGreaterThan(0);
      expect(group.items.length).toBeGreaterThan(0);
    }
  });
});
