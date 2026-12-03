/**
 * Opens the built page in headless Chromium (software WebGL), switches through the renderers and
 * settings, saves screenshots to dist/shots and prints stats and errors.
 * `node tools/browserCheck.mjs [dist/ldo_demo.html]`
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const pagePath = path.resolve(process.argv[2] ?? "dist/ldo_demo.html");
fs.mkdirSync("dist/shots", { recursive: true });
const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
await page.goto(`file://${pagePath}`);
await page.waitForFunction(() => document.getElementById("status").hidden, null, { timeout: 60000 });

const set = (changes) =>
  page.evaluate(async (changes) => {
    Object.assign(window.demo.settings, changes);
    if ("model" in changes || "tiled" in changes || "mergeSubtrees" in changes)
      await window.demo.reloadModel();
    window.demo.requestRender();
  }, changes);
const settle = () => page.waitForTimeout(400);
const stats = () => page.evaluate(() => document.getElementById("stats").innerText.replace(/\n/g, " | "));
const shot = async (name) => {
  await page.screenshot({ path: `dist/shots/${name}.png` });
  console.log(`${name}: ${await stats()}`);
};

const scenarios = process.env.SCENARIOS
  ? process.env.SCENARIOS.split(",")
  : ["software", "ray", "points", "explainer", "inspect", "terrain"];
if (scenarios.includes("software")) {
  await settle();
  await shot("software_ortho");
  await set({ projection: "perspective" });
  await settle();
  await shot("software_perspective");
  await set({ split: true });
  await settle();
  await shot("software_split");
  await set({ split: false, showDifferences: true, projection: "orthographic" });
  await page.evaluate(() => (window.demo.camera.distance *= 8));
  await set({});
  await settle();
  await shot("software_differences_far");
  await set({ showDifferences: false });
}
if (scenarios.includes("ray")) {
  await set({ renderer: "rayCaster", projection: "perspective" });
  await settle();
  await shot("ray_perspective");
  await page.evaluate(() => window.demo.validateRayCaster());
  console.log(
    "validation:",
    await page.evaluate(() => document.querySelector("#inspector .content").innerText),
  );
  await set({ projection: "orthographic" });
  await page.evaluate(() => window.demo.validateRayCaster());
  console.log(
    "validation (ortho):",
    await page.evaluate(() => document.querySelector("#inspector .content").innerText),
  );
  await set({ rayView: 2 });
  await settle();
  await shot("ray_heat_backtrack");
  await set({ rayView: 0 });
}
if (scenarios.includes("points")) {
  await page.evaluate(
    () => (window.demo.camera.reset(window.demo.gridSize()), (window.demo.camera.distance *= 5)),
  );
  for (const pointMode of ["whole", "prefix", "prefixLdoRule", "wholeLdoRule"]) {
    for (const showDifferences of [false, true]) {
      await set({
        renderer: "pointCloud",
        pointMode,
        showDifferences,
        projection: "orthographic",
        maxNodePixels: Number(process.env.NODE_PIXELS ?? 6),
      });
      await settle();
      await shot(`points_${pointMode}${showDifferences ? "_diff" : ""}`);
    }
  }
  await set({ pointMode: "prefixLdoRule", showDifferences: true, projection: "perspective" });
  await settle();
  await shot("points_prefixLdoRule_diff_perspective");
  await set({ showDifferences: false });
}
if (scenarios.includes("explainer")) {
  await set({ renderer: "explainer2d" });
  await settle();
  await page.mouse.move(250, 300);
  await settle();
  await shot("explainer2d");
}
if (scenarios.includes("inspect")) {
  await set({ renderer: "software", projection: "orthographic" });
  await page.evaluate(() => window.demo.camera.reset(window.demo.gridSize()));
  await set({});
  await settle();
  await page.mouse.click(640, 380);
  await settle();
  console.log(
    "inspector:",
    await page.evaluate(() => document.querySelector("#inspector .content").innerText),
  );
  await shot("inspector");
}
if (scenarios.includes("terrain")) {
  await set({ renderer: "software", model: "terrain", projection: "perspective" });
  await settle();
  await shot("terrain_software");
  await set({ renderer: "pointCloud", pointMode: "prefixLdoRule" });
  await settle();
  await shot("terrain_points");
}
console.log("errors:", errors);
await browser.close();
