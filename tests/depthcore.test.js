import test from "node:test";
import assert from "node:assert/strict";
import { depthCore, depthCaption, depthLine } from "../web/src/lib/depthcore.js";
import { depthStep, nextSteps } from "../web/src/lib/next-steps.js";

const SD = {
  status: "checked",
  state: "thawed",
  summary: "The 0 and 15 cm labels look swapped: the sensor labelled 0 cm sits about 15 cm deep (8–21 cm), and the one labelled 15 cm reads like the ground surface.",
  sensors: [
    { key: "soil_0", label_cm: 0, depth_cm: { p10: 7.9, p50: 14.9, p90: 21.1 }, p_label_right: 0.02, verdict: "swapped", swapped_with: 15 },
    { key: "soil_15", label_cm: 15, verdict: "swapped", swapped_with: 0 },
    { key: "soil_30", label_cm: 30, depth_cm: { p10: 26, p50: 29.7, p90: 33.4 }, p_label_right: 0.84, verdict: "as_labelled" },
    { key: "soil_50", label_cm: 50, depth_cm: { p10: 46.7, p50: 50.4, p90: 54.1 }, p_label_right: 0.83, verdict: "as_labelled" },
  ],
  kappa_mm2_s: { top_layer: { p10: 0.14, p50: 0.29, p90: 0.58 }, below: { p10: 0.32, p50: 0.53, p90: 0.85 } },
  top_layer_cm: { p10: 4.5, p50: 14.7, p90: 27.3 },
};

test("soil core: rings at the labels, dots where heat flow puts them, an arrow where they differ", () => {
  const svg = depthCore(SD);
  assert.match(svg, /^<svg class="dcore"/);
  assert.equal((svg.match(/class="dc-label"/g) || []).length, 4);
  assert.equal((svg.match(/class="dc-est"/g) || []).length, 4); // the surface reader is drawn at the surface
  assert.ok((svg.match(/class="dc-move"/g) || []).length >= 2);
  assert.match(svg, /aria-label="The 0 and 15 cm labels look swapped/);
  assert.equal(depthLine(SD.sensors[1]).est, "at the surface");
  assert.match(depthCaption(SD), /top layer about 15 cm thick/);
  assert.equal(depthCore({ status: "not_1d" }), "");
});

test("next steps: the heat-flow verdict comes before the air-response guess", () => {
  assert.match(depthStep(SD).step.text, /check the 0 and 15 cm soil sensors: heat flow says their labels are swapped/);
  assert.equal(depthStep({ ...SD, sensors: SD.sensors.slice(2) }).step, null);
  assert.equal(depthStep({ status: "too_few" }), null);
  const off = { status: "checked", sensors: [{ label_cm: 0, verdict: "as_labelled", depth_cm: { p50: 1 } }, { label_cm: 15, verdict: "shallower", depth_cm: { p10: 3.7, p50: 6.1, p90: 9.5 } }] };
  assert.match(depthStep(off).step.text, /15 cm soil sensor: heat flow puts it at about 6 cm/);
  // all placed as labelled: no sensor step, even if the air response doubted one
  const learnSt = { behaviour: [{ depth_cm: 15, swing: 0.99, surface_like: true, notes: ["labels look swapped with 0 cm"] }] };
  const steps = nextSteps({ id: "X" }, { sensor_depths: { ...SD, sensors: SD.sensors.slice(2) } }, null, learnSt);
  assert.ok(!steps.some((s) => s.key === "sensors"));
  assert.equal(nextSteps({ id: "X" }, { sensor_depths: SD }, null, learnSt).find((s) => s.key === "sensors").anchor, "depths");
});
