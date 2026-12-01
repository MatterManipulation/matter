import { Button, Segmented } from "../../../../../src/ui/primitives.tsx";
import { built, conversation, type Example } from "./example.ts";

// The scene in metres, y up and the floor at 0, projected once as the quark's
// three.js viewport would draw it: boxes shaded flat by the key light, in the
// theme's own colours (scenes.css).

type Vec = readonly [number, number, number];

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec, b: Vec, by = 1): Vec => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec): Vec => {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
};

/** Where a camera stands, what it looks at, and its lens on a 36 mm frame. */
interface Camera {
  from: Vec;
  to: Vec;
  lens: number;
}

interface View {
  forward: Vec;
  right: Vec;
  up: Vec;
  /** Where a point of the scene lands in the picture. */
  place(point: Vec): Point;
}

function view(camera: Camera, width: number, height: number): View {
  const forward = unit(sub(camera.to, camera.from));
  const right = unit(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const focal = (width * camera.lens) / 36;
  return {
    forward,
    right,
    up,
    place(point) {
      const seen = sub(point, camera.from);
      const depth = dot(seen, forward);
      return [
        width / 2 + (focal * dot(seen, right)) / depth,
        height / 2 - (focal * dot(seen, up)) / depth,
      ];
    },
  };
}

type Ink = "fabric" | "wood" | "panel" | "metal" | "shade" | "rug" | `book-${number}`;

/** One box of a model: its ink and opposite corners, in metres from the model's foot. */
type Part = readonly [ink: Ink, min: Vec, max: Vec];

interface Model {
  name: string;
  at: Vec;
  /** Its turn about the vertical, in degrees. */
  turn: number;
  parts: readonly Part[];
}

/** A shelf of books standing at `y`, left to right: a digit is a book in that
 * hue, a space a gap. */
function books(shelf: string, y: number): Part[] {
  return [...shelf].flatMap((hue, index): Part[] => {
    if (hue === " ") return [];
    const x = -0.54 + index * 0.054;
    const height = 0.22 + ((index * 5) % 4) * 0.028;
    return [[`book-${Number(hue)}`, [x, y, -0.1], [x + 0.05, y + height, 0.09]]];
  });
}

const SHELVES = [0, 0.44, 0.88, 1.32, 1.76];

/** The model selected, with the move handles on it. */
const ARMCHAIR: Model = {
  name: "Armchair",
  at: [-0.4, 0, 0.25],
  turn: 28,
  parts: [
    ["wood", [-0.4, 0, -0.38], [0.4, 0.1, 0.38]],
    ["fabric", [-0.32, 0.1, -0.3], [0.32, 0.42, 0.4]],
    ["fabric", [-0.32, 0.1, -0.42], [0.32, 0.94, -0.22]],
    ["fabric", [-0.45, 0.1, -0.42], [-0.32, 0.62, 0.4]],
    ["fabric", [0.32, 0.1, -0.42], [0.45, 0.62, 0.4]],
  ],
};

const MODELS: readonly Model[] = [
  ARMCHAIR,
  {
    name: "Side table",
    at: [0.72, 0, -0.2],
    turn: 0,
    parts: [
      ["wood", [-0.18, 0, -0.18], [0.18, 0.03, 0.18]],
      ["wood", [-0.035, 0.03, -0.035], [0.035, 0.5, 0.035]],
      ["wood", [-0.28, 0.5, -0.28], [0.28, 0.55, 0.28]],
    ],
  },
  {
    name: "Floor lamp",
    at: [-1.35, 0, -0.25],
    turn: 0,
    parts: [
      ["metal", [-0.17, 0, -0.17], [0.17, 0.04, 0.17]],
      ["metal", [-0.025, 0.04, -0.025], [0.025, 1.25, 0.025]],
      ["shade", [-0.21, 1.2, -0.21], [0.21, 1.54, 0.21]],
    ],
  },
  {
    name: "Bookshelf",
    at: [0.15, 0, -1.55],
    turn: 0,
    parts: [
      ["panel", [-0.56, 0, -0.15], [0.56, 1.8, -0.12]],
      ["wood", [-0.6, 0, -0.15], [-0.56, 1.8, 0.15]],
      ...SHELVES.map((y): Part => ["wood", [-0.56, y, -0.12], [0.56, y + 0.04, 0.15]]),
      ...books("1123 45 6612 334 51", 0.04),
      ...books("  456 61 2 3341 2  ", 0.48),
      ...books("6634 1125  4 36 5  ", 0.92),
      ...books(" 21 5543  61  2366 ", 1.36),
      ["wood", [0.56, 0, -0.15], [0.6, 1.8, 0.15]],
    ],
  },
  {
    name: "Rug",
    at: [-0.15, 0, 0.1],
    turn: 0,
    parts: [["rug", [-1.3, 0, -0.95], [1.3, 0.015, 0.95]]],
  },
];

const KEY_LIGHT: Vec = [-1.7, 2.2, 0.6];

const VIEWPORT: Camera = { from: [4.3, 3.1, 5.3], to: [-0.6, 0.55, -0.15], lens: 47 };
const WIDTH = 400;
const HEIGHT = 340;

const VIEWS: readonly { name: string; camera: Camera }[] = [
  { name: "Armchair", camera: { from: [1.75, 0.95, 2.15], to: [-0.4, 0.5, 0.25], lens: 85 } },
  { name: "Reading corner", camera: { from: [0.5, 1.35, 2.7], to: [-0.7, 0.75, -0.7], lens: 35 } },
  { name: "Wide", camera: { from: [-2.6, 1.5, 3.1], to: [0, 0.6, -0.6], lens: 24 } },
];

/** The faces of a box that can face a camera above the floor: the corners
 * of each, numbered by bits (x 1, y 2, z 4), and the way it faces. */
const FACES: readonly { corners: readonly number[]; normal: Vec }[] = [
  { corners: [2, 3, 7, 6], normal: [0, 1, 0] },
  { corners: [1, 3, 7, 5], normal: [1, 0, 0] },
  { corners: [0, 2, 6, 4], normal: [-1, 0, 0] },
  { corners: [4, 5, 7, 6], normal: [0, 0, 1] },
  { corners: [0, 1, 3, 2], normal: [0, 0, -1] },
];

/** The faces of the scene's boxes that `camera` sees, far boxes first so near
 * ones cover them, each shaded by how squarely it faces the key light. What
 * lies flat on the floor is under everything. */
function faces(camera: Camera, picture: View) {
  const light = unit(sub(KEY_LIGHT, [0, 0.5, 0]));
  const boxes = MODELS.flatMap((model) => {
    const angle = (model.turn * Math.PI) / 180;
    const turn = ([x, y, z]: Vec): Vec => [
      x * Math.cos(angle) + z * Math.sin(angle),
      y,
      z * Math.cos(angle) - x * Math.sin(angle),
    ];
    return model.parts.map(([ink, min, max]) => {
      const corner = (bits: number) =>
        add(
          model.at,
          turn([(bits & 1 ? max : min)[0], (bits & 2 ? max : min)[1], (bits & 4 ? max : min)[2]]),
        );
      const centre = add(corner(0), sub(corner(7), corner(0)), 0.5);
      const flat = max[1] < 0.05;
      return {
        model: model.name,
        ink,
        corner,
        turn,
        far: flat ? Number.POSITIVE_INFINITY : Math.hypot(...sub(centre, camera.from)),
      };
    });
  });
  return boxes
    .sort((a, b) => b.far - a.far)
    .flatMap((box) =>
      FACES.flatMap((face) => {
        const normal = box.turn(face.normal);
        const corners = face.corners.map(box.corner);
        const middle = corners.reduce<Vec>((sum, point) => add(sum, point, 0.25), [0, 0, 0]);
        if (dot(normal, sub(camera.from, middle)) <= 0) return [];
        const lit = dot(normal, light);
        return [
          {
            model: box.model,
            ink: box.ink,
            shade: lit > 0.5 ? "lit" : lit > -0.1 ? "mid" : "dark",
            points: points(corners.map(picture.place)),
          },
        ];
      }),
    );
}

function Models({
  camera,
  width,
  height,
  selected,
}: {
  camera: Camera;
  width: number;
  height: number;
  selected?: string;
}) {
  return (
    <g className="scenes-models">
      {faces(camera, view(camera, width, height)).map((face, index) => (
        <polygon
          // biome-ignore lint/suspicious/noArrayIndexKey: faces are drawn in a fixed order, far to near.
          key={index}
          points={face.points}
          data-ink={face.ink}
          data-shade={face.shade}
          data-selected={face.model === selected ? "" : undefined}
        />
      ))}
    </g>
  );
}

type Point = readonly [number, number];

const points = (list: readonly Point[]) => list.map((point) => point.join(",")).join(" ");

const line = (from: Point, to: Point) => ({
  x1: from[0],
  y1: from[1],
  x2: to[0],
  y2: to[1],
});

/** The floor's grid, a line every half metre out to three each way, its two axes in colour. */
function Floor({ picture }: { picture: View }) {
  const steps = Array.from({ length: 13 }, (_, index) => -3 + index * 0.5);
  return (
    <g className="scenes-floor">
      {steps.flatMap((step) => [
        <line
          key={`x${step}`}
          {...line(picture.place([step, 0, -3]), picture.place([step, 0, 3]))}
          data-axis={step === 0 ? "z" : undefined}
        />,
        <line
          key={`z${step}`}
          {...line(picture.place([-3, 0, step]), picture.place([3, 0, step]))}
          data-axis={step === 0 ? "x" : undefined}
        />,
      ])}
    </g>
  );
}

function Light({ picture }: { picture: View }) {
  const [x, y] = picture.place(KEY_LIGHT);
  const rays = Array.from({ length: 8 }, (_, index) => (index * Math.PI) / 4);
  return (
    <g className="scenes-light">
      <line
        className="scenes-light-drop"
        {...line([x, y], picture.place([KEY_LIGHT[0], 0, KEY_LIGHT[2]]))}
      />
      <circle cx={x} cy={y} r="5.5" />
      {rays.map((angle) => (
        <line
          key={angle}
          {...line(
            [x + Math.cos(angle) * 8.5, y + Math.sin(angle) * 8.5],
            [x + Math.cos(angle) * 12, y + Math.sin(angle) * 12],
          )}
        />
      ))}
    </g>
  );
}

/** A saved view's camera, drawn as a frustum pointing the way it looks. */
function CameraMark({ camera, picture }: { camera: Camera; picture: View }) {
  const seen = view(camera, 1, 1);
  const base = add(camera.from, seen.forward, 0.3);
  const across = (0.3 * 18) / camera.lens;
  const tall = (across * 2) / 3;
  const corner = (x: number, y: number) =>
    picture.place(add(add(base, seen.right, x * across), seen.up, y * tall));
  const apex = picture.place(camera.from);
  const rim = [corner(-1, 1), corner(1, 1), corner(1, -1), corner(-1, -1)];
  return (
    <g className="scenes-camera">
      <polygon points={points(rim)} />
      {rim.map((point) => (
        <line key={point.join()} {...line(apex, point)} />
      ))}
      <polygon
        className="scenes-camera-top"
        points={points([corner(-0.5, 1.2), corner(0.5, 1.2), corner(0, 1.8)])}
      />
    </g>
  );
}

const AXES = [
  ["x", [0.8, 0, 0]],
  ["y", [0, 0.8, 0]],
  ["z", [0, 0, 0.8]],
] as const;

/** The move handles on the selection, an arrow along each axis, each on a
 * halo of the viewport's own colour so it reads over any model. */
function Handles({ at, picture }: { at: Vec; picture: View }) {
  const origin = picture.place(at);
  const arrows = AXES.map(([axis, along]) => {
    const tip = picture.place(add(at, along));
    const length = Math.hypot(tip[0] - origin[0], tip[1] - origin[1]);
    const [ux, uy] = [(tip[0] - origin[0]) / length, (tip[1] - origin[1]) / length];
    return {
      axis,
      shaft: line(origin, [tip[0] - ux * 6, tip[1] - uy * 6]),
      head: points([
        tip,
        [tip[0] - ux * 8 - uy * 4, tip[1] - uy * 8 + ux * 4],
        [tip[0] - ux * 8 + uy * 4, tip[1] - uy * 8 - ux * 4],
      ]),
    };
  });
  return (
    <g className="scenes-handles">
      {(["halo", "axis"] as const).flatMap((layer) =>
        arrows.map((arrow) => (
          <g key={`${layer}-${arrow.axis}`} data-axis={layer === "axis" ? arrow.axis : undefined}>
            <line {...arrow.shaft} />
            <polygon points={arrow.head} />
          </g>
        )),
      )}
    </g>
  );
}

function Viewport() {
  const picture = view(VIEWPORT, WIDTH, HEIGHT);
  return (
    <div className="scenes-viewport">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="scenes-fog" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0.12" stopOpacity="1" />
            <stop offset="0.5" stopOpacity="0" />
          </linearGradient>
        </defs>
        <Floor picture={picture} />
        <rect className="scenes-fog" width={WIDTH} height={HEIGHT} fill="url(#scenes-fog)" />
        <Models camera={VIEWPORT} width={WIDTH} height={HEIGHT} selected={ARMCHAIR.name} />
        {VIEWS.map((saved) => (
          <CameraMark key={saved.name} camera={saved.camera} picture={picture} />
        ))}
        <Light picture={picture} />
        <Handles at={add(ARMCHAIR.at, [0, 0.5, 0])} picture={picture} />
      </svg>
      <div className="scenes-tools">
        <Segmented
          label="Tool"
          value="move"
          options={[
            { value: "move", label: "Move" },
            { value: "rotate", label: "Rotate" },
            { value: "scale", label: "Scale" },
          ]}
          onChange={() => undefined}
        />
      </div>
    </div>
  );
}

function Window() {
  return (
    <div className="ex ex-scenes">
      <Viewport />
      <aside className="scenes-side">
        <section className="scenes-objects">
          <h4 className="ex-label">Objects</h4>
          <ul>
            {MODELS.map((model) => (
              <li key={model.name} data-selected={model === ARMCHAIR ? "" : undefined}>
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M8 2.5l5 2.75v5.5L8 13.5l-5-2.75v-5.5ZM3 5.25 8 8l5-2.75M8 8v5.5" />
                </svg>
                {model.name}
              </li>
            ))}
            <li>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="8" r="2.5" />
                <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
              </svg>
              Key light
            </li>
          </ul>
        </section>
        <section className="scenes-views">
          <h4 className="ex-label">Views</h4>
          <ul>
            {VIEWS.map((saved) => (
              <li key={saved.name}>
                <svg viewBox="0 0 60 40" aria-hidden="true">
                  <Models camera={saved.camera} width={60} height={40} />
                </svg>
                <span className="scenes-view-name">{saved.name}</span>
                <span className="ex-quiet">{saved.camera.lens} mm</span>
              </li>
            ))}
          </ul>
        </section>
        <Button size="sm" variant="primary">
          Save view
        </Button>
      </aside>
    </div>
  );
}

export const scenes: Example = {
  id: "scenes",
  name: "Scenes",
  icon: <path d="M8 2l5.5 3v6L8 14l-5.5-3V5Zm-5.5 3L8 8l5.5-3M8 8v6" />,
  description:
    "Five models on a floor grid, with a key light, the armchair selected and three saved camera views.",
  tools: { matter_scenes_load: "Load models" },
  entries: conversation({
    ask: "Load my models and let me lay out a scene: place them, light it, and save the camera views I want rendered.",
    steps: [
      ["Find 3D model files in Documents", "execute"],
      ...built("scenes", "starter", [
        "quark.json",
        "src/models.ts",
        "src/scene.ts",
        "src/index.ts",
        "ui/viewport.tsx",
        "ui/index.tsx",
      ]).toSpliced(2, 0, ["Add three.js to scenes", "execute"]),
      { tool: "matter_scenes_load" },
    ],
    reply:
      "Scenes is open beside this window with your five models in it. Drag them into place, and **Save view** keeps each camera you want rendered.",
  }),
  Window,
};
