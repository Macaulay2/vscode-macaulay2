const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");
const test = process.argv.includes("--test");

const baseConfig = {
  bundle: true,
  sourcemap: !production,
  minify: production,
};

async function build() {
  if (test) {
    const testCtx = await esbuild.context({
      ...baseConfig,
      entryPoints: {
        "client.test": "src/backend/test/client.test.ts",
        "extension.test": "src/backend/test/extension.test.ts",
        "grammar.test": "src/backend/test/grammar.test.ts",
        "m2Html.test": "src/webview/test/m2Html.test.ts",
        "notebookRenderer.test": "src/webview/test/notebookRenderer.test.ts",
        "outputLayout.test": "src/webview/test/outputLayout.test.ts",
        "shellEmulator.test": "src/webview/test/shellEmulator.test.ts",
      },
      outdir: "out/test",
      platform: "node",
      format: "cjs",
      target: "node18",
      // vscode-oniguruma loads onig.wasm relative to its own location, so it
      // has to stay in node_modules rather than being bundled.
      external: [
        "vscode",
        "vscode-textmate",
        "vscode-oniguruma",
        // jsdom reads its own files at runtime, so it can't be bundled either.
        "jsdom",
        // The test server resolves its own JSON-RPC module in a child process.
        "vscode-jsonrpc/package.json",
      ],
    });

    if (watch) {
      await testCtx.watch();
      console.log("Watching tests...");
    } else {
      await testCtx.rebuild();
      await testCtx.dispose();
    }
    return;
  }

  const backendCtx = await esbuild.context({
    ...baseConfig,
    entryPoints: ["src/backend/extension.ts"],
    outfile: "out/extension.js",
    platform: "node",
    format: "cjs",
    target: "node18",
    external: ["vscode"],
  });

  const webviewCtx = await esbuild.context({
    ...baseConfig,
    entryPoints: {
      main: "src/webview/main.ts",
      // shared by the REPL and notebooks, which load it once a Macaulay2
      // output shows up
      m2Html: "src/webview/m2Html.ts",
      notebookRenderer: "src/webview/notebookRenderer.ts",
    },
    outdir: "media",
    platform: "browser",
    format: "esm",
    // so that main.js loads m2Html.js rather than bundling a copy of it
    external: ["./m2Html.js"],
  });

  copyKatex();

  if (watch) {
    await backendCtx.watch();
    await webviewCtx.watch();
    console.log("Watching for changes...");
  } else {
    await backendCtx.rebuild();
    await webviewCtx.rebuild();
    await backendCtx.dispose();
    await webviewCtx.dispose();
  }
}

function copyKatex() {
  const katexDist = path.join("node_modules", "katex", "dist");
  const dest = path.join("media", "katex");
  // The scripts are bundled from the katex package, so just the stylesheet
  // and its fonts.  Start afresh so that nothing stale gets packaged.
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(path.join(katexDist, "fonts"), path.join(dest, "fonts"), { recursive: true });
  fs.copyFileSync(path.join(katexDist, "katex.min.css"), path.join(dest, "katex.min.css"));
}

build().catch((e) => {
  console.error(e);
  process.exit(1);
});
