// Screenshots of the live site, for slides and reports: real station data, real imagery, real satellites.
// Runs in GitHub Actions (.github/workflows/screenshots.yml), which can reach every data host.
//   node scripts/screenshots.mjs [outDir]      SITE=https://.../PermafrostTicker/ to point elsewhere
// Writes JPEGs at twice the screen resolution, plus texts.json with the words on screen when each was taken.
import { chromium, devices } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SITE = (process.env.SITE || "https://moredataset.github.io/PermafrostTicker/").replace(/\/?$/, "/");
const OUT = process.argv[2] || "shots";
mkdirSync(OUT, { recursive: true });
const VIEW = { width: 1600, height: 900 };
// Software WebGL: runners have no GPU.
const GL_ARGS = ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"];
const texts = {};
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const browser = await chromium.launch({ args: GL_ARGS });

async function newPage({ field = false, device = null } = {}) {
  const ctx = await browser.newContext(device ? { ...devices[device] } : { viewport: VIEW, deviceScaleFactor: 2 });
  await ctx.addInitScript((t) => localStorage.setItem("geotitan:theme", t), field ? "field" : "default");
  const page = await ctx.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));
  return page;
}
const shot = async (page, name, opts = {}) => {
  await page.screenshot({ path: join(OUT, `${name}.jpg`), type: "jpeg", quality: 86, ...opts });
  log("saved", name);
};
const text = (page, sel) => page.$eval(sel, (e) => e.innerText).catch(() => null);

/** Wait until the globe has drawn every imagery tile in view, twice in a row, or give up after maxMs. */
async function tilesSettled(page, maxMs = 45000) {
  const t0 = Date.now();
  let calm = 0;
  while (Date.now() - t0 < maxMs) {
    const done = await page.evaluate(() => {
      const v = window.__geotitan?.viewer;
      if (!v) return true;
      v.scene.requestRender();
      return v.scene.globe.tilesLoaded;
    });
    calm = done ? calm + 1 : 0;
    if (calm >= 3) return true;
    await page.waitForTimeout(1000);
  }
  log("tiles still loading after", maxMs, "ms");
  return false;
}
/** Wait until a report has no "Loading…" boxes left. */
async function reportSettled(page, maxMs = 60000) {
  try {
    await page.waitForFunction(() => document.querySelectorAll(".loading").length === 0, null, { timeout: maxMs, polling: 1000 });
  } catch {
    log("report still loading:", await page.$$eval(".loading", (els) => els.map((e) => e.closest("section")?.id)));
  }
  await page.waitForTimeout(1500);
}
async function pause(page) {
  const b = await page.$("#btn-motion");
  if (b && (await b.getAttribute("aria-pressed")) !== "true") await b.click();
}
const closeBanner = (page) => page.click("#banner-close").catch(() => {});

// ---------------------------------------------------------------- globe
{
  const page = await newPage();
  await page.goto(SITE);
  await page.waitForSelector("#net-list button", { timeout: 60000 });
  await closeBanner(page);
  await page.waitForTimeout(15000); // satellites, orbits and first imagery
  await pause(page);
  await tilesSettled(page);
  await shot(page, "globe-home");
  texts["globe-home"] = { summary: await text(page, "#net-sum"), list: await text(page, "#net-list") };

  // the North Pole: no seam or smear where the base maps stop (85° N)
  await page.evaluate(() => {
    const v = window.__geotitan.viewer;
    const C = v.camera.position.constructor;
    v.camera.setView({ destination: C.fromDegrees(-150, 89.9, 3_000_000), orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 } });
  });
  await page.waitForTimeout(3000);
  await tilesSettled(page);
  await shot(page, "globe-pole");

  // a satellite card: the first satellite label that can be clicked is hard to find from outside; skip.

  // each station's column, most urgent first
  const ids = await page.$$eval("#net-list button", (b) => b.map((x) => x.dataset.id));
  for (const id of ids) {
    await page.click(`#net-list button[data-id="${id}"]`);
    await page.waitForSelector("#column:not([hidden]) #col-brief", { timeout: 30000 });
    await page.waitForTimeout(4000); // camera flight
    await tilesSettled(page, 30000);
    await shot(page, `globe-column-${id}`);
    texts[`globe-column-${id}`] = { brief: await text(page, "#col-brief"), where: await text(page, "#col-where") };
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
  }

  // a map layer draped on the globe: ground ice under DBNF22
  await page.click('#net-list button[data-id="DBNF22"]');
  await page.waitForSelector("#column:not([hidden])");
  await page.waitForTimeout(4000);
  // a station's layers start folded under its vital signs: open the subsurface layer first
  await page.$eval("#st-subsurface", (d) => (d.open = true)).catch(() => {});
  await page.waitForTimeout(300);
  const ice = await page.$('input[data-layer="ground_ice"]');
  if (ice) {
    await ice.scrollIntoViewIfNeeded();
    await ice.click();
    await page.waitForTimeout(6000);
    await tilesSettled(page, 30000);
    await shot(page, "globe-layer-ground-ice");
  }

  // field mode, same view
  await page.click("#theme-toggle");
  await page.waitForTimeout(1500);
  await shot(page, "globe-field");
  await page.context().close();
}

// ---------------------------------------------------------------- globe without WebGL (managed computers, remote desktops)
{
  const nogl = await chromium.launch({ args: ["--disable-webgl", "--disable-webgl2", "--disable-3d-apis"] });
  const ctx = await nogl.newContext({ viewport: VIEW, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(SITE);
  await page.waitForSelector("#net-list button", { timeout: 60000 }).catch(() => log("no-WebGL: station list did not load"));
  await closeBanner(page);
  await page.waitForTimeout(2000);
  await shot(page, "globe-no-webgl");
  texts["globe-no-webgl"] = { msg: await text(page, ".no-globe-msg"), summary: await text(page, "#net-sum") };
  await nogl.close();
}

// ---------------------------------------------------------------- research download (data.html)
{
  const page = await newPage();
  await page.goto(`${SITE}data.html`);
  await page.waitForSelector("#availability svg", { timeout: 60000 }).catch(() => log("data page: chart did not load"));
  await page.waitForTimeout(1000);
  await shot(page, "data-top");
  await shot(page, "data-full", { fullPage: true });
  texts["data-top"] = { hero: await text(page, ".data-hero"), stations: await text(page, "#stations"), cite: await text(page, "#cite-text") };
  await page.context().close();
  const phone = await newPage({ device: "Pixel 7" });
  await phone.goto(`${SITE}data.html`);
  await phone.waitForSelector("#availability svg", { timeout: 60000 }).catch(() => {});
  await phone.waitForTimeout(800);
  await shot(phone, "phone-data");
  await phone.context().close();
}

// ---------------------------------------------------------------- site reports
const SECTIONS = ["brief", "decide", "station", "climate", "ground", "orbital", "forecast", "sources"];
for (const id of ["DBNF22", "DYTF20", "DBSF10"]) {
  const page = await newPage();
  await page.goto(`${SITE}site.html?station=${id}`);
  await reportSettled(page);
  await shot(page, `report-${id}-top`);
  texts[`report-${id}`] = {};
  for (const sec of SECTIONS) texts[`report-${id}`][sec] = await text(page, `#${sec}`);
  texts[`report-${id}`].vitals = await text(page, "#vitals");
  texts[`report-${id}`].status = await text(page, "#hero-status");
  const vit = await page.$("#vitals");
  if (vit) await vit.screenshot({ path: join(OUT, `report-${id}-vitals.jpg`), type: "jpeg", quality: 86 });
  if (id === "DBNF22") {
    // sections after Decision support start folded: open them for their own screenshots
    await page.$$eval("details.sec", (els) => els.forEach((d) => (d.open = true)));
    await page.waitForTimeout(1500);
    // one screen per section, heading at the top; the decision section also as a whole
    for (const sec of SECTIONS.slice(1)) {
      await page.$eval(`#${sec}`, (e) => e.scrollIntoView({ block: "start" })); // honours the sticky header's scroll margin
      await page.waitForTimeout(800);
      await shot(page, `report-${id}-${sec}`);
    }
    const dec = await page.$("#decide");
    if (dec) await dec.screenshot({ path: join(OUT, `report-${id}-decide-full.jpg`), type: "jpeg", quality: 86 });
  } else {
    const brief = await page.$("#brief");
    if (brief) await brief.screenshot({ path: join(OUT, `report-${id}-brief.jpg`), type: "jpeg", quality: 86 });
  }
  if (id === "DYTF20") {
    // where the soil sensors really sit, from heat flow (in the folded Learning section)
    await page.$$eval("details.sec", (els) => els.forEach((d) => (d.open = true)));
    await page.waitForTimeout(1500);
    const dep = await page.$("#depths");
    if (dep) {
      await dep.scrollIntoViewIfNeeded();
      await dep.screenshot({ path: join(OUT, `report-${id}-depths.jpg`), type: "jpeg", quality: 86 });
      texts[`report-${id}`].depths = await text(page, "#depths");
    }
  }
  await page.context().close();
}

// a point that is not a station: the same report, from models, maps and satellites only
{
  const page = await newPage();
  await page.goto(`${SITE}site.html?lat=68.2&lon=-149.4`);
  await reportSettled(page, 90000);
  await shot(page, "report-point-top");
  texts["report-point"] = { brief: await text(page, "#brief"), ground: await text(page, "#ground") };
  await page.context().close();
}

// ---------------------------------------------------------------- field trip plan
{
  const page = await newPage();
  await page.goto(`${SITE}plan.html`);
  await page.waitForSelector(".trip-when", { timeout: 60000 });
  await page.waitForTimeout(1500);
  await shot(page, "plan-top");
  const board = await page.$("#board");
  if (board) await board.screenshot({ path: join(OUT, "plan-board.jpg"), type: "jpeg", quality: 86 });
  texts["plan"] = { trips: await text(page, ".trips"), table: await text(page, ".tb-table") };
  await page.context().close();
}

// the plan on a phone, then saved for offline and opened with the network cut (the Dalton has no signal)
{
  const page = await newPage({ device: "Pixel 7" });
  await page.goto(`${SITE}plan.html`);
  await page.waitForSelector(".trip-when", { timeout: 60000 });
  await page.waitForTimeout(1500);
  await shot(page, "phone-plan");
  const board = await page.$("#board");
  if (board) await board.screenshot({ path: join(OUT, "phone-plan-board.jpg"), type: "jpeg", quality: 86 });
  await page.evaluate(() => navigator.serviceWorker?.ready);
  await page.reload();
  await page.waitForSelector("#save-offline", { timeout: 30000 }).catch(() => log("offline: no save button"));
  await page.click("#save-offline").catch(() => {});
  await page
    .waitForFunction(() => /^Saved on this phone|Could not/.test(document.getElementById("offline-status")?.textContent || ""), null, { timeout: 120000 })
    .catch(() => log("offline: the save did not finish"));
  texts["offline"] = { saved: await text(page, "#offline-status") };
  await page.context().setOffline(true);
  await page.reload().catch((e) => log("offline reload:", e.message));
  await page.waitForSelector(".trip-when", { timeout: 30000 }).catch(() => log("offline: the plan did not open"));
  await shot(page, "phone-plan-offline");
  texts["offline"].plan = { note: await text(page, "#offline-note"), when: await text(page, ".trip-when") };
  await page.goto(`${SITE}site.html?station=DBNF26`).catch((e) => log("offline report:", e.message));
  await page.waitForTimeout(8000);
  await shot(page, "phone-report-offline");
  texts["offline"].report = { note: await text(page, "#offline-note"), status: await text(page, "#hero-status"), vitals: await text(page, "#vitals") };
  await page.goto(SITE).catch(() => {});
  await page.waitForTimeout(1500);
  texts["offline"].globe = await text(page, "body");
  await page.context().close();
}

// phone, field mode (white, high contrast, for the cab of a truck)
{
  const page = await newPage({ field: true, device: "Pixel 7" });
  await page.goto(`${SITE}site.html?station=DYTF20`);
  await reportSettled(page);
  await shot(page, "phone-field-report");
  await page.$eval("#brief", (e) => e.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(600);
  await shot(page, "phone-field-brief");
  await page.context().close();
}

writeFileSync(join(OUT, "texts.json"), JSON.stringify({ site: SITE, taken: new Date().toISOString(), texts }, null, 1));
await browser.close();
log("done");
