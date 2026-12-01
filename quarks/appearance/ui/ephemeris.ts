/** Where the planets are: JPL's "Approximate Positions of the Planets"
 * (E. M. Standish), Table 1, Keplerian elements and their rates per Julian
 * century, valid 1800–2050 to well under a degree. Positions are heliocentric,
 * in AU, on the mean ecliptic and equinox of J2000: x toward the equinox, z
 * toward the ecliptic's north pole. */

export const PLANETS = [
  "mercury",
  "venus",
  "earth",
  "mars",
  "jupiter",
  "saturn",
  "uranus",
  "neptune",
] as const;
export type Planet = (typeof PLANETS)[number];

/** a (AU), e, I, L, long. perihelion, long. ascending node (degrees), then
 * the same per century. The Earth's row is the Earth–Moon barycentre's. */
type Row = readonly [number, number, number, number, number, number];
const ELEMENTS: Record<Planet, readonly [Row, Row]> = {
  mercury: [
    [0.38709927, 0.20563593, 7.00497902, 252.2503235, 77.45779628, 48.33076593],
    [0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081],
  ],
  venus: [
    [0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255],
    [0.0000039, -0.00004107, -0.0007889, 58517.81538729, 0.00268329, -0.27769418],
  ],
  earth: [
    [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0],
    [0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0],
  ],
  mars: [
    [1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891],
    [0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343],
  ],
  jupiter: [
    [5.202887, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909],
    [-0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106],
  ],
  saturn: [
    [9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448],
    [-0.0012506, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794],
  ],
  uranus: [
    [19.18916464, 0.04725744, 0.77263783, 313.23810451, 170.9542763, 74.01692503],
    [-0.00196176, -0.00004397, -0.00242939, 428.48202785, 0.40805281, 0.04240589],
  ],
  neptune: [
    [30.06992276, 0.00859048, 1.77004347, -55.12002969, 44.96476227, 131.78422574],
    [0.00026291, 0.00005105, 0.00035372, 218.45945325, -0.32241464, -0.00508664],
  ],
};

export type Vector = readonly [number, number, number];

/** A planet's orbit at one moment: its size and shape, how it lies on the
 * ecliptic, and where along it the planet is. Angles in radians. */
export interface Orbit {
  /** Semi-major axis, AU. */
  a: number;
  e: number;
  /** Inclination, longitude of the ascending node, argument of perihelion. */
  inclination: number;
  node: number;
  perihelion: number;
  /** Mean anomaly, in (-π, π]. */
  meanAnomaly: number;
}

const RADIANS = Math.PI / 180;
/** Unix milliseconds to Julian centuries from J2000. UTC stands in for TDB:
 * their minute apart moves no planet a visible step. */
const centuries = (ms: number) => (ms / 86_400_000 + 2440587.5 - 2451545) / 36525;

export function orbitOf(planet: Planet, ms: number): Orbit {
  const T = centuries(ms);
  const [base, rate] = ELEMENTS[planet];
  const [a, e, I, L, longPeri, node] = base.map(
    (value, index) => value + (rate[index] as number) * T,
  ) as [number, number, number, number, number, number];
  const M = ((((L - longPeri) % 360) + 540) % 360) - 180;
  return {
    a,
    e,
    inclination: I * RADIANS,
    node: node * RADIANS,
    perihelion: (longPeri - node) * RADIANS,
    meanAnomaly: M * RADIANS,
  };
}

/** Solves Kepler's equation M = E − e·sin E for the eccentric anomaly E. */
export function eccentricAnomaly(meanAnomaly: number, e: number): number {
  let E = meanAnomaly + e * Math.sin(meanAnomaly);
  for (let step = 0; step < 12; step++) {
    const delta = (E - e * Math.sin(E) - meanAnomaly) / (1 - e * Math.cos(E));
    E -= delta;
    if (Math.abs(delta) < 1e-12) break;
  }
  return E;
}

/** The point of `orbit` at eccentric anomaly `E`, heliocentric ecliptic. */
export function pointOf(orbit: Orbit, E: number): Vector {
  const x = orbit.a * (Math.cos(E) - orbit.e);
  const y = orbit.a * Math.sqrt(1 - orbit.e * orbit.e) * Math.sin(E);
  const [cw, sw] = [Math.cos(orbit.perihelion), Math.sin(orbit.perihelion)];
  const [cn, sn] = [Math.cos(orbit.node), Math.sin(orbit.node)];
  const [ci, si] = [Math.cos(orbit.inclination), Math.sin(orbit.inclination)];
  return [
    (cw * cn - sw * sn * ci) * x + (-sw * cn - cw * sn * ci) * y,
    (cw * sn + sw * cn * ci) * x + (-sw * sn + cw * cn * ci) * y,
    sw * si * x + cw * si * y,
  ];
}

/** Where `planet` is at `ms` (Unix milliseconds). */
export function positionOf(planet: Planet, ms: number): Vector {
  const orbit = orbitOf(planet, ms);
  return pointOf(orbit, eccentricAnomaly(orbit.meanAnomaly, orbit.e));
}
