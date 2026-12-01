import { Button, Pill } from "../../../../../src/ui/primitives.tsx";
import { built, conversation, type Example } from "./example.ts";

// Each scene's picture on a 24 × 16 grid, a letter a pixel, painted in the
// theme's own colours (photos.css), so the shoot reads as photos in every theme.
const PICTURES = {
  harbour: [
    "SSSSSSSSSSSSSSSSSSSSSSSS",
    "SSSSSSSSSSSSSSSSSSSSSSSS",
    "SSSSSSSSSSSSSSSSSSSkkSSS",
    "sssssssssssssssssssyysss",
    "sssssssssssssssssssKKsss",
    "sssssssssssssssssssrrsss",
    "ooooooyyyooooooooooKKooo",
    "oooooyyyyyoooKooooorrooo",
    "ooooyyyyyyyooKKookkKKkkk",
    "wwwwwlllllwkkkkkwkkkkkkk",
    "wwwwwwlwlwwwwwwwwwwkkkkk",
    "wwwwwwwwwwwwwwwwwwwWWkkk",
    "WWwwwwwlwwwwwwwwwwwwwwww",
    "WWWWwwwwwlwwwwwwwwwwwWWW",
    "WWWWWWwwwwwwwwwwwwWWWWWW",
    "WWWWWWWWWWWWWWWWWWWWWWWW",
  ],
  street: [
    "SSSSSSSSSSSSSSSSSSSSSSSS",
    "SSSSSSSSSSSSSSSSSSSSSSSS",
    "kkkkkkkkSSSSSSSSSSSSSSSS",
    "bbbbbbbbSSSSSSSSkkkkkkkk",
    "byybbkkbkkkkkkkkeeeeeeee",
    "byybbkkbBBBBBBBBekkeeyye",
    "bbbbbbbbBkkBByyBekkeeyye",
    "byybbyybBkkBByyBeeeeeeee",
    "byybbyybBBBBBBBBeeeeeeee",
    "bbbbbbbbaKaKaKaKeekkkkee",
    "bbkkbbbbByyyykkBeeyyyyee",
    "bbkkbbbbByyyykkBeeyyyyee",
    "bbkkbbbbBBBBBkkBeeeeeeee",
    "CCCCCCCCCCCCCCCCCCCCCCCC",
    "ccKKccccKKccccKKccccKKcc",
    "cccccccccccccccccccccccc",
  ],
  portrait: [
    "XXXxxxxxxxxxxxxxxxxxxxxx",
    "XXXxxxxxxhhhhhhxxxxxxxxx",
    "XXXxxxxxhhhhhhhhxxxxxxxx",
    "XXXxxxxhhhhhhhhhhxxxxxxx",
    "XXXxxxxhhpppppphhxxxxxxx",
    "XXXxxxxhppkppkpPhxxxxxxx",
    "XXXxxxxhppppPppPhxxxxxxx",
    "XXXxxxxhppppppPPhxxxxxxx",
    "XXXxxxxxpppmmpPPxxxxxxxx",
    "XXXxxxxxxpppppPxxxxxxxxx",
    "XXXxxxxxxxpppPxxxxxxxxxx",
    "XXXxxxjjjjpppPjjjjxxxxxx",
    "XXXxjjjjjjPPPPjjjjJJxxxx",
    "XXXjjjjjjjjjjjjjjjJJJxxx",
    "XXjjjjjjjjjjjjjjjjjJJJxx",
    "XjjjjjjjjjjjjjjjjjjJJJJx",
  ],
  hills: [
    "SSSSSSSSSSSSSSSSSSSSSSSS",
    "SSSSKKKSSSSSSSSSSSSyySSS",
    "SSSKKKKKSSSSSSSSSSyyyySS",
    "ssssssssssssssssssyyyyss",
    "sssssssssssssssssssyysss",
    "ssssssssssssssGGGGGsssss",
    "ssssdddssGGGGGGGGGGGGGss",
    "GGsdddddGGGGGGGGGGGGGGGG",
    "GGdddddddGGGGGGGGGGGGGGG",
    "gggdddddggggGGGGGGGGGGGG",
    "ggggggtgggggggnggggggggg",
    "ggggggtgggggnngggggggggg",
    "gggggggggggnnggggggggggg",
    "ggggggggggnnnggggggggggg",
    "gggggggggnnnggggggggggGg",
    "ggggggggnnnngggggggggggg",
  ],
};

type Picture = keyof typeof PICTURES;

/** How a shot missed: focus, soft all over, or a moving camera, smeared sideways. */
type Miss = "soft" | "shake";

/** Shots of one scene are framed a little differently: each crop keeps 3:2. */
const CROPS = ["0 0 24 16", "1.5 0.5 22.5 15", "0 1 22.5 15", "0.8 0.4 22 14.67"] as const;

function Shot({ picture, crop = 0, miss }: { picture: Picture; crop?: number; miss?: Miss }) {
  return (
    <svg className="photos-picture" viewBox={CROPS[crop]} aria-hidden="true">
      <g filter={miss && `url(#photos-${miss})`}>
        {PICTURES[picture].flatMap((row, y) =>
          [...row].map((ink, x) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a pixel is its place on the grid.
            <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" data-ink={ink} />
          )),
        )}
      </g>
    </svg>
  );
}

/** The two ways a shot misses, as one blur each, for every shot that uses them. */
function Misses() {
  return (
    <svg className="photos-misses" aria-hidden="true">
      <filter id="photos-soft" x="0" y="0" width="1" height="1">
        <feGaussianBlur stdDeviation="0.5" edgeMode="duplicate" />
      </filter>
      <filter id="photos-shake" x="0" y="0" width="1" height="1">
        <feGaussianBlur stdDeviation="1.1 0" edgeMode="duplicate" />
      </filter>
    </svg>
  );
}

function Star() {
  return (
    <svg className="photos-star" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M5 .6l1.3 3 3.3.3-2.5 2.2.7 3.3L5 7.7 2.2 9.4l.7-3.3L.4 3.9l3.3-.3Z" />
    </svg>
  );
}

interface Scene {
  taken: string;
  picture: Picture;
  /** Each shot's framing and how it missed; the sharpest missed nothing. */
  shots: readonly { crop?: number; miss?: Miss }[];
}

/** Its sharpest shot: the one that missed nothing. */
const pick = (scene: Scene) => scene.shots.find((shot) => !shot.miss);

/** The scene whose pick is open large. */
const HARBOUR: Scene = {
  taken: "6:41 – 6:47",
  picture: "harbour",
  shots: [
    { miss: "shake" },
    { crop: 1, miss: "soft" },
    { crop: 3 },
    { crop: 1, miss: "soft" },
    { crop: 2, miss: "shake" },
    { crop: 2, miss: "soft" },
  ],
};

const SCENES: readonly Scene[] = [
  HARBOUR,
  {
    taken: "7:15 – 7:18",
    picture: "street",
    shots: [
      { crop: 1, miss: "soft" },
      { crop: 1, miss: "shake" },
      { miss: "soft" },
      {},
      { crop: 3, miss: "shake" },
    ],
  },
  {
    taken: "9:02 – 9:04",
    picture: "portrait",
    shots: [
      { miss: "soft" },
      { crop: 3 },
      { crop: 3, miss: "shake" },
      { crop: 1, miss: "soft" },
      { crop: 1, miss: "soft" },
      { crop: 2, miss: "shake" },
    ],
  },
  {
    taken: "11:30 – 11:31",
    picture: "hills",
    shots: [{ crop: 2, miss: "shake" }, { crop: 2, miss: "soft" }, {}, { crop: 1, miss: "soft" }],
  },
];

function Window() {
  return (
    <div className="ex ex-photos">
      <Misses />
      <div className="photos-sheet">
        <h4 className="ex-title">Today</h4>
        {SCENES.map((scene) => (
          <section key={scene.picture} className="photos-scene">
            <h5 className="ex-label">{scene.taken}</h5>
            <ul className="photos-shots">
              {scene.shots.map((shot, index) => (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: a shot is its place in the scene.
                  key={index}
                  data-pick={shot.miss ? undefined : ""}
                  data-shown={!shot.miss && scene === HARBOUR ? "" : undefined}
                >
                  <Shot picture={scene.picture} crop={shot.crop} miss={shot.miss} />
                  {!shot.miss && <Star />}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <aside className="photos-loupe">
        <Shot picture={HARBOUR.picture} crop={pick(HARBOUR)?.crop} />
        <div className="photos-about">
          <span className="photos-file">IMG_4125</span>
          <span className="ex-quiet">6:44</span>
        </div>
        <span className="photos-exposure ex-mono ex-quiet">
          <span>35 mm</span>
          <span>f/8</span>
          <span>1/500 s</span>
          <span>ISO 100</span>
        </span>
        <Pill variant="accent">Sharpest of {HARBOUR.shots.length}</Pill>
        <h4 className="ex-label">Picks</h4>
        <ul className="photos-picks">
          {SCENES.map((scene) => (
            <li key={scene.picture} data-shown={scene === HARBOUR ? "" : undefined}>
              <Shot picture={scene.picture} crop={pick(scene)?.crop} />
            </li>
          ))}
        </ul>
        <Button size="sm" variant="primary">
          Export picks
        </Button>
      </aside>
    </div>
  );
}

export const photos: Example = {
  id: "photos",
  name: "Photos",
  icon: (
    <>
      <path d="M2 5.5h3l1.2-2h3.6l1.2 2h3v7.5H2Z" />
      <circle cx="8" cy="9" r="2.4" />
    </>
  ),
  description:
    "Photos groups shots by scene, stars each scene's sharpest shot and shows the harbour pick with its camera data.",
  tools: { matter_photos_sort: "Sort a shoot" },
  entries: conversation({
    ask: "Sort today's shoot: group shots of the same scene, mark the sharpest of each, and show me the picks.",
    steps: [
      ["Read the shoot's camera data with exiftool", "execute"],
      ...built("photos", "starter", [
        "quark.json",
        "src/shoot.ts",
        "src/sharpness.ts",
        "src/index.ts",
        "ui/index.tsx",
        "ui/styles.css",
      ]),
      { tool: "matter_photos_sort" },
    ],
    reply:
      "Photos is open beside this window with today's 21 shots in four scenes, the sharpest of each starred. Star another to change a pick, and **Export picks** copies them into a Picks folder beside the shoot.",
  }),
  Window,
};
