import { expect, test } from "vitest";
import { PLANETS, positionOf } from "../ui/ephemeris.ts";

/** Heliocentric ecliptic longitudes (J2000, degrees) from JPL Horizons vector
 * tables, the Earth's being the Earth–Moon barycentre's, at these Julian dates
 * (TDB): 1900-01-01, J2000, 2026-10-06 and 2047-06-02. */
const DATES = [2415020.5, 2451545.0, 2461319.5, 2468863.5];
const HORIZONS = {
  mercury: [202.78, 253.78, 281.43, 221.32],
  venus: [344.53, 182.6, 1.43, 209.28],
  earth: [101.55, 100.38, 12.39, 250.77],
  mars: [287.84, 359.45, 87.8, 81.41],
  jupiter: [235.93, 36.29, 131.53, 35.06],
  saturn: [267.91, 45.72, 10.97, 270.02],
  uranus: [250.05, 316.42, 62.71, 154.96],
  neptune: [87.09, 303.93, 2.68, 48.53],
};

test("every planet stands where JPL Horizons puts it, within a degree", () => {
  for (const planet of PLANETS)
    DATES.forEach((date, index) => {
      const [x, y] = positionOf(planet, (date - 2440587.5) * 86_400_000);
      const longitude = (Math.atan2(y, x) * 180) / Math.PI;
      const off = ((longitude - (HORIZONS[planet][index] as number) + 540) % 360) - 180;
      expect(Math.abs(off), `${planet} at JD ${date}`).toBeLessThan(1);
    });
});
