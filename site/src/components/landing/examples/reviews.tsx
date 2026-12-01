import type { ReactNode } from "react";
import { Button, StatusDot } from "../../../../../src/ui/primitives.tsx";
import { built, conversation, type Example } from "./example.ts";

const REPOSITORIES = [
  {
    name: "saltbox-api",
    changes: [
      { title: "Retry failed webhooks", agent: "Claude", open: true },
      { title: "Drop the v1 export", agent: "Codex" },
    ],
  },
  { name: "saltbox-web", changes: [{ title: "Log each delivery", agent: "Claude" }] },
  { name: "dotfiles", changes: [{ title: "Faster shell start", agent: "Codex", approved: true }] },
] as const;

/** One line of the open change: kept, added or removed, its number in the
 * new file, whether the person approved it, and their comment on it. */
interface Line {
  kind: "same" | "added" | "removed";
  number?: number;
  code: string;
  approved?: boolean;
  comment?: string;
}

const DIFF: readonly Line[] = [
  { kind: "same", number: 18, code: "async function send(hook: Hook, body: string) {" },
  { kind: "removed", code: "  const res = await post(hook.url, body);", approved: true },
  { kind: "removed", code: "  if (!res.ok) throw failed(res);", approved: true },
  { kind: "added", number: 19, code: "  for (let attempt = 1; ; attempt++) {", approved: true },
  {
    kind: "added",
    number: 20,
    code: "    const res = await post(hook.url, body);",
    approved: true,
  },
  { kind: "added", number: 21, code: "    if (res.ok) return;", approved: true },
  { kind: "added", number: 22, code: "    if (attempt === 5) throw failed(res);" },
  {
    kind: "added",
    number: 23,
    code: "    await sleep(2 ** attempt * 1000);",
    comment: "Add jitter, or every failed hook retries at the same moment.",
  },
  { kind: "added", number: 24, code: "  }" },
  { kind: "same", number: 25, code: "}" },
];

const ADDED = DIFF.filter((line) => line.kind === "added").length;
const REMOVED = DIFF.filter((line) => line.kind === "removed").length;
const SIGN = { same: " ", added: "+", removed: "−" } as const;

const TOKENS =
  /\b(async|function|const|await|if|throw|new|for|let|return)\b|\b(\d+)\b|\b([A-Z]\w*)\b/g;

/** A line of TypeScript with its keywords, numbers and types picked out. */
function Code({ code }: { code: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const match of code.matchAll(TOKENS)) {
    const index = match.index ?? 0;
    if (index > at) parts.push(code.slice(at, index));
    const token = match[1] ? "keyword" : match[2] ? "number" : "type";
    parts.push(
      <span key={index} data-token={token}>
        {match[0]}
      </span>,
    );
    at = index + match[0].length;
  }
  parts.push(code.slice(at));
  return <span className="reviews-code">{parts}</span>;
}

function Window() {
  return (
    <div className="ex ex-reviews">
      <nav className="reviews-repositories" aria-label="Repositories">
        {REPOSITORIES.map((repository) => (
          <section key={repository.name}>
            <h4 className="reviews-repository">{repository.name}</h4>
            <ul>
              {repository.changes.map((change) => (
                <li
                  key={change.title}
                  className="reviews-change"
                  data-open={"open" in change ? "" : undefined}
                >
                  <span className="reviews-change-title">{change.title}</span>
                  <span className="reviews-change-agent">
                    {change.agent}
                    {"approved" in change && (
                      <>
                        <StatusDot tone="ok" />
                        Approved
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      <section className="reviews-open">
        <header className="reviews-head">
          <span className="reviews-heading">
            <span className="ex-title">Retry failed webhooks</span>
            <span className="ex-quiet">Claude · saltbox-api</span>
          </span>
          <Button size="sm" variant="primary">
            Approve
          </Button>
        </header>
        <div className="reviews-file">
          <div className="reviews-path">
            src/webhooks.ts
            <span className="reviews-stat">
              <span data-kind="added">+{ADDED}</span> <span data-kind="removed">−{REMOVED}</span>
            </span>
          </div>
          <ul className="reviews-diff">
            {DIFF.map((line, place) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a line of a fixed diff is its place in it.
              <li key={place} data-kind={line.kind}>
                <span className="reviews-line">
                  <span className="reviews-approved">
                    {line.approved && (
                      <svg viewBox="0 0 12 12" aria-hidden="true">
                        <path d="M2.5 6.2 5 8.6l4.5-5" />
                      </svg>
                    )}
                  </span>
                  <span className="reviews-number">{line.number}</span>
                  <span className="reviews-sign">{SIGN[line.kind]}</span>
                  <Code code={line.code} />
                </span>
                {line.comment && (
                  <div className="reviews-comment">
                    <span className="reviews-comment-who">
                      You <span className="ex-quiet">Sent to Claude</span>
                    </span>
                    {line.comment}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}

export const reviews: Example = {
  id: "reviews",
  name: "Reviews",
  icon: (
    <>
      <rect x="2" y="2" width="12" height="12" rx="2" />
      <path d="M8 4.5v4M6 6.5h4M6 11h4" />
    </>
  ),
  description:
    "Changes in three repositories, with a diff, approved lines and a comment sent to Claude.",
  entries: conversation({
    ask: "Show me what my agents changed in each repository, and let me approve it line by line.",
    steps: built("reviews", "views", [
      "quark.json",
      "src/repositories.ts",
      "src/changes.ts",
      "src/tools.ts",
      "ui/index.tsx",
      "ui/diff.tsx",
    ]),
    reply:
      "Reviews is open beside this window with your agents' changes in each repository. A comment on a line goes to the agent that wrote it.",
  }),
  Window,
};
