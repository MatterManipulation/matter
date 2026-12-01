import {
  type CSSProperties,
  createContext,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { isCodedFailure } from "../../../sdk/coded-error.ts";
import type { ConversationAddress } from "../../../sdk/conversations.ts";
import { failureAccount, failureOf, problemLine } from "../../../sdk/errors.ts";
import { Tooltip } from "../../Tooltip.tsx";
import { CopyButton } from "../CopyButton.tsx";
import { AnswerOwner, ConversationHostContext } from "../host.ts";
import { ActionIcon } from "../marks.tsx";
import { Folds } from "../transcript-context.tsx";
import { Colouring, loadTokenizer, type Token, type Tokenizer, tokenizerOf } from "./highlight.ts";

/** The languages whose blocks are commands for a shell. */
const SHELLS: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "shell",
  "zsh",
  "fish",
  "powershell",
  "pwsh",
  "ps1",
  "cmd",
  "bat",
  "batch",
]);

/** The conversation's record whose words are being drawn: what the person
 * sets on one of its code blocks is kept under it. None where words are drawn
 * outside a conversation's records. */
export const WordsRecord = createContext<string | undefined>(undefined);

/** Where in its record's words the part being drawn starts: Markdown is
 * drawn a part at a time, and each counts its own places from there. */
export const WordsStart = createContext(0);

/** Whether a block wraps its long lines: as Settings → Chat says, until the
 * person presses its Wrap, which is that block's alone and kept with what
 * they opened and closed in the conversation (`Folds`). */
function useWrap(block: string | undefined) {
  const folds = useContext(Folds);
  const usual = useContext(ConversationHostContext)?.wrapCode ?? false;
  const key = `wrap:${block}`;
  const [chosen, setChosen] = useState(() =>
    block === undefined ? undefined : folds?.folds.get(key),
  );
  const choose = (wrapped: boolean) => {
    setChosen(wrapped);
    if (block === undefined) return;
    folds?.folds.set(key, wrapped);
    folds?.changed?.();
  };
  return [chosen ?? usual, choose] as const;
}

/**
 * A code block's language and what the person does with it: Wrap, Copy,
 * and, on a finished block of shell commands (`runnable`) where Matter's page
 * has something to run it (`ConversationHost.runShell`), Run. Run is on what
 * the conversation's own agent wrote, and on the command Matter itself shows
 * for an engine's sign-in in Settings, and nowhere else: it needs a
 * conversation (`AnswerOwner`), for its folder, and a message has none, so
 * nothing a quark, another agent or the person sent carries a button that
 * acts. `drawn`: what it holds now is a drawing of the code, which has no
 * lines to wrap.
 */
export function CodeFrame({
  language,
  code,
  block,
  actions,
  runnable = false,
  drawn = false,
  scoped = false,
  children,
}: {
  language: string | undefined;
  code: string;
  /** Where the block starts in the part of the words being drawn. With its
   * part's start (`WordsStart`) that is one place in its record's words,
   * which stays the same as more words arrive, however they are parted. */
  block?: number;
  actions?: ReactNode;
  runnable?: boolean;
  drawn?: boolean;
  /** Drawn outside any conversation, as `CommandBlock` may be: it carries
   * the scope its rules are written in. */
  scoped?: boolean;
  children: ReactNode;
}) {
  const record = useContext(WordsRecord);
  const start = useContext(WordsStart);
  const [wrapped, setWrapped] = useWrap(
    record === undefined || block === undefined ? undefined : `${record}:${start + block}`,
  );
  const runShell = useContext(ConversationHostContext)?.runShell;
  const owner = useContext(AnswerOwner);
  const [problem, setProblem] = useState<string>();
  const runs = runnable && !drawn && language !== undefined && SHELLS.has(language.toLowerCase());
  return (
    <div className={scoped ? "matter-conversation conversation-code" : "conversation-code"}>
      <div className="conversation-code-header">
        <span>{language ?? ""}</span>
        <span className="conversation-code-actions">
          {actions}
          {!drawn && (
            <Tooltip label="Wrap">
              <button
                type="button"
                className="conversation-icon-button"
                aria-label="Wrap"
                aria-pressed={wrapped}
                onClick={() => setWrapped(!wrapped)}
              >
                <ActionIcon kind="wrap" />
              </button>
            </Tooltip>
          )}
          {runs && runShell && owner && (
            <Run run={() => runShell(code, owner)} onProblem={setProblem} />
          )}
          <CopyButton text={code} label="Copy code" />
        </span>
      </div>
      {children}
      {problem && (
        <div className="conversation-problem" role="alert">
          <span>{problem}</span>
        </div>
      )}
    </div>
  );
}

/** A command Matter shows the person to run, as a conversation draws a shell
 * block: Wrap, Copy, and Run where the host runs shell code, in `owner`'s folder. */
export function CommandBlock({
  language,
  code,
  owner,
}: {
  language: string;
  code: string;
  owner: ConversationAddress;
}) {
  return (
    <AnswerOwner.Provider value={owner}>
      <CodeFrame language={language} code={code} runnable scoped>
        <HighlightedCode language={language} code={code} complete />
      </CodeFrame>
    </AnswerOwner.Provider>
  );
}

/** Runs a block where the host runs shell code, one run at a time: the
 * button waits for the answer. A coded failure says what happened in the
 * person's words; anything else is unexpected, its account for the log. */
function Run({
  run,
  onProblem,
}: {
  run(): Promise<void>;
  onProblem(problem: string | undefined): void;
}) {
  const [running, setRunning] = useState(false);
  return (
    <Tooltip label={running ? "Running…" : "Run"}>
      <button
        type="button"
        className="conversation-icon-button"
        aria-label={running ? "Running…" : "Run"}
        aria-busy={running}
        aria-disabled={running}
        onClick={() => {
          if (running) return;
          setRunning(true);
          onProblem(undefined);
          void run()
            .catch((error: unknown) => {
              if (isCodedFailure(error)) return onProblem(problemLine(failureOf(error)));
              console.error("Code block could not run", failureAccount(error));
              onProblem("That code couldn’t run.");
            })
            .finally(() => setRunning(false));
        }}
      >
        <ActionIcon kind="run" />
      </button>
    </Tooltip>
  );
}

/** The language's tokenizer: null for none (no language, or one Shiki
 * doesn't know), undefined while it loads, when the code draws plain. */
function useTokenizer(language: string | undefined): Tokenizer | null | undefined {
  const known = language === undefined ? null : tokenizerOf(language);
  const [, setLoaded] = useState(known);
  useEffect(() => {
    if (language === undefined || known !== undefined) return;
    let current = true;
    void loadTokenizer(language).then(() => {
      if (current) setLoaded(tokenizerOf(language));
    });
    return () => {
      current = false;
    };
  }, [language, known]);
  return known;
}

// Shiki's font style flags.
const ITALIC = 1;
const BOLD = 2;
const UNDERLINE = 4;

/** A token's colour, a variable of the theme's (see highlight.ts), and its style. */
function tokenStyle({ color, fontStyle = 0 }: Token): CSSProperties {
  return {
    color,
    fontStyle: fontStyle > 0 && fontStyle & ITALIC ? "italic" : undefined,
    fontWeight: fontStyle > 0 && fontStyle & BOLD ? 600 : undefined,
    textDecoration: fontStyle > 0 && fontStyle & UNDERLINE ? "underline" : undefined,
  };
}

/** Code in its language's colours as far as its lines are whole: a block
 * still being written keeps its last line plain, so colours never jump. */
export function HighlightedCode({
  language,
  code,
  complete,
}: {
  language: string | undefined;
  code: string;
  complete: boolean;
}) {
  const tokenizer = useTokenizer(language);
  const colouring = useMemo(
    () => (tokenizer && language ? new Colouring(tokenizer, language) : undefined),
    [tokenizer, language],
  );
  const { coloured, plain } = colouring?.of(code, complete) ?? { coloured: [], plain: code };
  // Each line is keyed by where it starts in the code: its identity in the block.
  let start = 0;
  return (
    <pre>
      <code>
        {coloured.map((line, index) => {
          const key = start;
          start += line.reduce((length, token) => length + token.content.length, 0) + 1;
          return (
            <CodeLine
              key={key}
              tokens={line}
              broken={index < coloured.length - 1 || plain !== undefined}
            />
          );
        })}
        {plain}
      </code>
    </pre>
  );
}

// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/HighlightedCodeLines.tsx
/** A coloured line, and the break after it unless it is the block's last. A
 * line keeps its tokens as more of its block is coloured (`Colouring`), so a
 * block that grows as it streams draws only its new lines again. */
const CodeLine = memo(function CodeLine({
  tokens,
  broken,
}: {
  tokens: readonly Token[];
  broken: boolean;
}) {
  return (
    <span>
      {tokens.map((token) => (
        <span key={token.offset} style={tokenStyle(token)}>
          {token.content}
        </span>
      ))}
      {broken ? "\n" : null}
    </span>
  );
});
