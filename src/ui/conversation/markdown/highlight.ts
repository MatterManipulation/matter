import type { GrammarState, HighlighterCore, ThemedToken } from "shiki/core";

/** Shiki's theme whose colours are variables named by role
 * (`--conversation-code-token-keyword`, …): conversation.css paints each in
 * the theme's own inks, so code takes the colours of the theme chosen. */
const THEME = "matter";
/** Longer lines (minified code, say) stay plain rather than stall the page. */
const LONGEST_LINE = 2_000;

export type Token = Pick<ThemedToken, "content" | "offset" | "color" | "fontStyle">;

/** Colours a language's code: lines from the start, or more lines from where
 * the last ones left off. */
export interface Tokenizer {
  tokens(code: string, state?: GrammarState): { lines: Token[][]; state?: GrammarState };
}

let shiki: Promise<HighlighterCore> | undefined;

async function highlighter(): Promise<HighlighterCore> {
  const [core, engine] = await Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
  ]);
  return core.createHighlighterCore({
    themes: [core.createCssVariablesTheme({ name: THEME, variablePrefix: "--conversation-code-" })],
    langs: [],
    // A pattern the engine can't run leaves its tokens plain instead of failing the block.
    engine: engine.createJavaScriptRegexEngine({ forgiving: true }),
  });
}

/** Each language as it loads, by the name a fence gives it: null for one
 * Shiki doesn't know, which draws plain. */
const loaded = new Map<string, Tokenizer | null>();
const loading = new Map<string, Promise<void>>();

async function load(name: string): Promise<Tokenizer | null> {
  const { bundledLanguagesInfo } = await import("shiki/langs");
  const info = bundledLanguagesInfo.find(
    (language) => language.id === name || language.aliases?.includes(name),
  );
  if (!info) return null;
  shiki ??= highlighter();
  const ready = await shiki;
  // Each grammar is a chunk of its own, fetched the first time an answer uses it.
  await ready.loadLanguage(info.import);
  return {
    tokens: (code, state) => {
      const result = ready.codeToTokens(code, {
        lang: info.id,
        theme: THEME,
        grammarState: state,
        tokenizeMaxLineLength: LONGEST_LINE,
      });
      return { lines: result.tokens, state: result.grammarState };
    },
  };
}

/** The language's tokenizer when it has loaded (null when there is none), or
 * undefined while it hasn't. */
export const tokenizerOf = (name: string): Tokenizer | null | undefined =>
  loaded.get(name.toLowerCase());

/** Loads the language once, however many blocks ask; a grammar that fails to
 * load leaves its code plain. */
export function loadTokenizer(name: string): Promise<void> {
  const key = name.toLowerCase();
  let pending = loading.get(key);
  if (!pending) {
    pending = load(key).then(
      (tokenizer) => void loaded.set(key, tokenizer),
      () => void loaded.set(key, null),
    );
    loading.set(key, pending);
  }
  return pending;
}

/** Finished blocks' colours by language and text, so a block drawn again (a
 * fold reopened, a window opened) colours at once. */
const finished = new Map<string, Token[][]>();
const FINISHED_KEPT = 200;

/** One code block's colours as it streams: each line coloured once it is
 * whole, carrying on from where the last whole line left off; the line still
 * being written stays plain until it is. */
export class Colouring {
  private source = "";
  private count = 0;
  private lines: Token[][] = [];
  private state: GrammarState | undefined;

  constructor(
    private readonly tokenizer: Tokenizer,
    private readonly language: string,
  ) {}

  of(code: string, complete: boolean): { coloured: Token[][]; plain: string | undefined } {
    const key = `${this.language}\n${code}`;
    // A block coloured as it streamed keeps its own lines: those kept for
    // another drawing of the same code would draw every line again.
    const kept = complete && this.count === 0 ? finished.get(key) : undefined;
    if (kept) return { coloured: kept, plain: undefined };
    const all = code.split("\n");
    const whole = complete ? all : all.slice(0, -1);
    const seen = whole.slice(0, this.count).join("\n");
    if (whole.length < this.count || seen !== this.source) {
      this.count = 0;
      this.lines = [];
      this.state = undefined;
    }
    if (whole.length > this.count) {
      const more = this.tokenizer.tokens(whole.slice(this.count).join("\n"), this.state);
      this.lines = [...this.lines, ...more.lines];
      this.state = more.state;
      this.count = whole.length;
      this.source = whole.join("\n");
    }
    if (!complete) return { coloured: this.lines, plain: all.at(-1) };
    finished.set(key, this.lines);
    if (finished.size > FINISHED_KEPT) finished.delete(finished.keys().next().value ?? "");
    return { coloured: this.lines, plain: undefined };
  }
}
