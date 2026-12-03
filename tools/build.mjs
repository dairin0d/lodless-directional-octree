/**
 * Builds the demo as one self-contained HTML file: `node tools/build.mjs [model.bin] [out.html]`.
 * With a model path, that packed-octree model is embedded and opens first; without, the page starts
 * with a procedural scene. (Pass "" as the model to only choose the output path.)
 * With a model path, that packed-octree model is embedded and opens first; without, the page
 * starts with a procedural scene. (Pass "" as the model to only set the output path.)
 *
 * 1. Bundles the Web Worker (src/app/worker.ts) to a string.
 * 2. Bundles the page (src/app/main.ts) with that string as __WORKER_SOURCE__.
 * 3. Inlines the bundle and (optionally) a packed-octree model as base64 into src/app/index.html.
 */
import { build } from "esbuild";
import fs from "node:fs";

const [modelPath = "", outputPath = "dist/ldo_demo.html"] = process.argv.slice(2);
const common = {
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2022",
  write: false,
  legalComments: "none",
};

// The bundle includes lil-gui (MIT), whose license must travel with it; see THIRD_PARTY_NOTICES.md.
const lilGuiLicense = fs.readFileSync("node_modules/lil-gui/LICENSE.md", "utf8").trim();
const notice =
  "/*! LODless octrees demo: public domain (Unlicense), see LICENSE.\n" +
  " * Bundles lil-gui 0.21.0, https://github.com/georgealways/lil-gui, under this license:\n *\n" +
  lilGuiLicense
    .split("\n")
    .map((line) => ` * ${line}`.trimEnd())
    .join("\n") +
  "\n */";

const worker = await build({ ...common, entryPoints: ["src/app/worker.ts"] });
const app = await build({
  ...common,
  banner: { js: notice },
  entryPoints: ["src/app/main.ts"],
  define: { __WORKER_SOURCE__: JSON.stringify(worker.outputFiles[0].text) },
});

const script = app.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const model = modelPath ? fs.readFileSync(modelPath).toString("base64") : "";
const html = fs
  .readFileSync("src/app/index.html", "utf8")
  .replace("/*MODEL_BASE64*/", () => model)
  .replace("/*APP_BUNDLE*/", () => script);
fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync(outputPath, html);
console.log(
  `wrote ${outputPath} (${(html.length / 1024).toFixed(0)} KiB${modelPath ? `, model ${modelPath}` : ", no embedded model"})`,
);
