import test from "node:test";
import assert from "node:assert/strict";
import { kersten, stefanDepth, zeroDepth, zeroCurtains, degreeDays, nFactor, usdaTexture } from "../web/src/lib/frozen.js";

test("Kersten conductivities are in the expected range", () => {
  const near = (a, b, tol) => Math.abs(a - b) < tol;
  assert.ok(near(kersten("silt-clay", "unfrozen", 20, 1600).k, 1.396, 0.01));
  assert.ok(near(kersten("silt-clay", "frozen", 20, 1600).k, 1.78, 0.02));
  assert.ok(near(kersten("sand", "unfrozen", 20, 1600).k, 1.89, 0.02));
  assert.ok(near(kersten("sand", "frozen", 20, 1600).k, 2.88, 0.03));
  assert.ok(kersten("silt-clay", "frozen", 20, 1600).k > kersten("silt-clay", "unfrozen", 20, 1600).k);
  assert.equal(kersten("silt-clay", "unfrozen", 5, 1600).valid, false);
});

test("Stefan depth", () => {
  const z = stefanDepth({ index: 1200, n: 1, k: 1.2, rhoD: 1500, w: 25 });
  assert.ok(Math.abs(z - 1.41) < 0.01, `${z}`);
  assert.equal(stefanDepth({ index: 0, n: 1, k: 1.2, rhoD: 1500, w: 25 }), null);
});

test("0 °C depth in a profile", () => {
  assert.deepEqual(zeroDepth([0, 15, 30, 50], [-2, -1, 0.5, 1]), { depth_cm: 25, note: "frozen above, unfrozen below" });
  assert.equal(zeroDepth([0, 15, 30, 50], [-8, -6, -4, -2]).depth_cm, null);
  assert.match(zeroDepth([0, 15, 30, 50], [-8, -6, -4, -2]).note, /at least 50 cm/);
  assert.match(zeroDepth([0, 15], [3, 2]).note, /above 0/);
});

test("zero curtain spells and degree-days", () => {
  const dates = ["d1", "d2", "d3", "d4", "d5", "d6"];
  assert.deepEqual(zeroCurtains(dates, [2, 0.3, -0.2, 0.1, -3, 0]), [{ start: "d2", end: "d4", days: 3 }]);
  const dd = degreeDays([-10, -5, 2, null, 3]);
  assert.deepEqual(dd, { fdd: 15, tdd: 5, n: 4 });
  assert.equal(nFactor(7.5, 15), 0.5);
});

test("USDA texture classes", () => {
  assert.equal(usdaTexture(40, 40, 20), "loam");
  assert.equal(usdaTexture(10, 82, 8), "silt");
  assert.equal(usdaTexture(20, 60, 20), "silt loam");
  assert.equal(usdaTexture(92, 4, 4), "sand");
  assert.equal(usdaTexture(15, 40, 45), "silty clay");
  assert.equal(usdaTexture(30, 35, 35), "clay loam");
});
