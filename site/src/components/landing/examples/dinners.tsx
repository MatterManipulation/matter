import { built, conversation, type Example } from "./example.ts";

// Each dinner by what it's made from, on a 12 × 12 grid, painted in the
// theme's own hues: salmon (f, F, e), red (r, R, q), green (g, G, d), yellow
// (y, Y), blue (b, B), cyan (a, A), crust (c), ham (h), white (w), soup (s),
// steam (t) and a pan (p, P).
const SPRITES = {
  fish: [
    "............",
    "............",
    "............",
    ".....ffff...",
    "f..ffffffff.",
    "ff.ffffffeff",
    "ffffffffffff",
    "ff.FFFFFFFF.",
    "f...FFFFFF..",
    "............",
    "............",
    "............",
  ],
  pepper: [
    "............",
    ".....dd.....",
    "......d.....",
    "..rrrddrrr..",
    ".rRrrrrrrrq.",
    ".rRrrrrrrrq.",
    ".rRrrrrrrrq.",
    ".rrrrrrrrrq.",
    ".rrrrrrrrqq.",
    "..rrrqrrrq..",
    "...rq..rq...",
    "............",
  ],
  egg: [
    "............",
    "............",
    "..ppppp.....",
    ".ppwwwpp....",
    "ppwwyywwp...",
    "pwwyYyywpPPP",
    "pwwyyyywpPPP",
    "ppwwyywwp...",
    ".ppwwwpp....",
    "..ppppp.....",
    "............",
    "............",
  ],
  pasta: [
    "............",
    "............",
    "......g.....",
    ".....rrg....",
    "...YrrrrY...",
    "..yYyrryYy..",
    ".yYyyYyyYyy.",
    "bbbbbbbbbbbb",
    ".bBbbbbbbbb.",
    "..bBbbbbbb..",
    "...bbbbbb...",
    "............",
  ],
  courgette: [
    "............",
    "..........dd",
    "........gGd.",
    ".......gGgd.",
    "......gGgd..",
    ".....gGgd...",
    "....gGgd....",
    "...gGgd.....",
    "..gGgd......",
    ".gGgd.......",
    ".ggd........",
    "............",
  ],
  soup: [
    "............",
    "...t..t..t..",
    "..t..t..t...",
    "...t..t..t..",
    "............",
    ".ssssssssss.",
    "aaaaaaaaaaaa",
    "aAaaaaaaaaaa",
    ".aAaaaaaaaa.",
    "..aaaaaaaa..",
    "...aaaaaa...",
    "............",
  ],
  pizza: [
    "............",
    ".cccccccccc.",
    ".yyyyyyyyyy.",
    "..yhhyyyhy..",
    "..yhhyyyyy..",
    "...yyyyhh...",
    "...yhyyhh...",
    "....yhyy....",
    "....yyyy....",
    ".....yy.....",
    ".....y......",
    "............",
  ],
} as const;

function Sprite({ rows }: { rows: readonly string[] }) {
  return (
    <svg className="dinners-sprite" viewBox="0 0 12 12" aria-hidden="true">
      {rows.flatMap((row, y) =>
        [...row].map((ink, x) =>
          ink === "." ? null : (
            // biome-ignore lint/suspicious/noArrayIndexKey: a pixel is its place on the grid.
            <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" data-ink={ink} />
          ),
        ),
      )}
    </svg>
  );
}

const DAY_MS = 86_400_000;

/** Tonight, then each night after it by its weekday, as the visitor's own week runs. */
const night = (ahead: number) =>
  ahead === 0
    ? "Tonight"
    : new Date(Date.now() + ahead * DAY_MS).toLocaleDateString("en", { weekday: "short" });

// What keeps least comes first.
const DINNERS = [
  {
    dish: "Salmon, rice and green beans",
    sprite: SPRITES.fish,
    uses: "salmon, green beans, lemon",
  },
  { dish: "Chicken fajitas", sprite: SPRITES.pepper, uses: "chicken thighs, peppers, sour cream" },
  { dish: "Spinach and feta frittata", sprite: SPRITES.egg, uses: "eggs, spinach, feta" },
  { dish: "Spaghetti bolognese", sprite: SPRITES.pasta, uses: "mince, carrots, celery" },
  {
    dish: "Halloumi and courgette traybake",
    sprite: SPRITES.courgette,
    uses: "halloumi, courgettes, cherry tomatoes",
  },
  { dish: "Leek and potato soup", sprite: SPRITES.soup, uses: "leeks, butter, cream" },
  { dish: "Homemade pizzas", sprite: SPRITES.pizza, uses: "mozzarella, ham, mushrooms" },
] as const;

// Each item with the night it's for, if it's for one; what's in the basket sinks to the end.
const SHOPPING = [
  { item: "Tortillas", night: 1 },
  { item: "Avocados", night: 1 },
  { item: "Potatoes", night: 5 },
  { item: "Pizza bases", night: 6 },
  { item: "Basil", night: 6 },
  { item: "Bread" },
  { item: "Spaghetti", night: 3, got: true },
  { item: "Passata", night: 3, got: true },
  { item: "Milk", got: true },
] as const;

function Window() {
  return (
    <div className="ex ex-dinners">
      <section className="dinners-week">
        <h4 className="ex-label">This week</h4>
        <ul className="ex-rows">
          {DINNERS.map((dinner, ahead) => (
            <li
              key={dinner.dish}
              className="dinners-night"
              data-tonight={ahead === 0 ? "" : undefined}
            >
              <span className="dinners-day">{night(ahead)}</span>
              <Sprite rows={dinner.sprite} />
              <span className="dinners-words">
                <span className="dinners-dish">{dinner.dish}</span>
                <span className="dinners-uses">Uses {dinner.uses}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="dinners-shopping">
        <h4 className="ex-label">Shopping list</h4>
        <ul>
          {SHOPPING.map((line) => {
            const got = "got" in line;
            return (
              <li key={line.item} data-got={got ? "" : undefined}>
                <span className="dinners-tick">
                  {got && (
                    <svg viewBox="0 0 12 12" aria-hidden="true">
                      <path d="M2.5 6.2 5 8.6l4.5-5" />
                    </svg>
                  )}
                </span>
                <span className="dinners-item">{line.item}</span>
                {"night" in line && <span className="ex-quiet">{night(line.night)}</span>}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

export const dinners: Example = {
  id: "dinners",
  name: "Dinners",
  icon: <path d="M2 8.5h12a6 6 0 0 1-12 0ZM6 2c-.9.8.9 1.7 0 2.5M10 2c-.9.8.9 1.7 0 2.5" />,
  description:
    "A week's dinners using ingredients in the fridge, with a shopping list for the rest.",
  entries: conversation({
    ask: "Plan our dinners for the week from what's in the fridge, and keep the shopping list.",
    attachments: [{ id: "fridge", name: "fridge.jpg" }],
    steps: built("dinners", "starter", [
      "quark.json",
      "src/week.ts",
      "src/shopping.ts",
      "src/tools.ts",
      "ui/index.tsx",
    ]),
    reply:
      "Dinners is open beside this window with a dinner for each night, using what keeps least first. Tick things off the shopping list as you shop.",
  }),
  Window,
};
