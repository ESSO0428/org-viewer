const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

const isWatch = process.argv.includes("--watch");

/** @type {import('esbuild').BuildOptions} */
const extensionOptions = {
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "dist/extension.js",
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node18",
  sourcemap: true,
  minify: !isWatch,
};

/** @type {import('esbuild').BuildOptions} */
const webviewOptions = {
  entryPoints: ["src/webview.ts"],
  bundle: true,
  outfile: "media/preview.js",
  format: "iife",
  platform: "browser",
  target: "es2020",
  sourcemap: false,
  minify: !isWatch,
};

/** @type {import('esbuild').BuildOptions} */
const testOptions = {
  entryPoints: [
    "test/suite/orgParser.test.ts",
    "test/suite/mdParser.test.ts",
    "test/suite/scrollMath.test.ts",
    "test/suite/alerts.test.ts",
    "test/suite/extension.test.ts",
    "test/suite/preview.test.ts",
    "test/suite/links.test.ts",
    "test/suite/index.ts",
    "test/runTest.ts",
  ],
  bundle: true,
  outdir: "out/test",
  outbase: "test",
  external: ["vscode", "mocha", "@vscode/test-electron"],
  format: "cjs",
  platform: "node",
  target: "node18",
  sourcemap: true,
};

/** Copy KaTeX's stylesheet and fonts to media/, where the webview can load them. */
function copyKatexAssets() {
  const src = path.join(__dirname, "node_modules/katex");
  const dest = path.join(__dirname, "media/katex");
  fs.mkdirSync(path.join(dest, "fonts"), { recursive: true });
  fs.copyFileSync(path.join(src, "LICENSE"), path.join(dest, "LICENSE"));
  fs.copyFileSync(path.join(src, "dist/katex.min.css"), path.join(dest, "katex.min.css"));
  // VS Code's Chromium only needs the woff2 variants.
  for (const font of fs.readdirSync(path.join(src, "dist/fonts"))) {
    if (font.endsWith(".woff2")) {
      fs.copyFileSync(path.join(src, "dist/fonts", font), path.join(dest, "fonts", font));
    }
  }
}

/** Copy browser assets that are loaded as they are from node_modules to media/. */
function copyAssets() {
  fs.copyFileSync(
    path.join(__dirname, "node_modules/mermaid/dist/mermaid.min.js"),
    path.join(__dirname, "media/mermaid.min.js")
  );
  copyKatexAssets();
}

async function main() {
  copyAssets();
  if (isWatch) {
    const extCtx = await esbuild.context(extensionOptions);
    const webCtx = await esbuild.context(webviewOptions);
    await extCtx.watch();
    await webCtx.watch();
    console.log("Watching for changes...");
  } else {
    await Promise.all([
      esbuild.build(extensionOptions),
      esbuild.build(webviewOptions),
      esbuild.build(testOptions),
    ]);
    console.log("Build complete.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
