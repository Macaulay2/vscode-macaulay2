import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import * as vscode from "vscode";

import { Dom, installDom } from "./dom";

type Listener = (message: any) => void;

type OutputItem = {
  id: string;
  mime: string;
  metadata: object;
  text(): string;
};

type BuiltinRenderer = {
  renderOutputItem(
    outputItem: OutputItem,
    element: HTMLElement,
    signal: AbortSignal,
  ): Promise<void>;
};

type Context = {
  getRenderer(id: string): Promise<object | undefined>;
  postMessage?(message: any): void;
  onDidReceiveMessage?(listener: Listener): void;
};

type Renderer = { activate(context: object): Promise<any> };

type Asset = HTMLLinkElement | HTMLScriptElement;

// VS Code's own renderer for HTML outputs, which ours extends
const builtinRendererPath = [
  "extensions",
  "notebook-renderers",
  "renderer-out",
  "index.js",
];

const assetPaths = [
  "katex/katex.min.css",
  "VectorGraphics.css",
  "m2Html.css",
  "VectorGraphics.js",
];
const assetNames = assetPaths.map((asset) => path.basename(asset));
const helpUrl = "file:///usr/share/doc/Macaulay2/index.html";
// What locate gives: the link text says where, but the Jupyter kernel points
// the href at the website (broken, until the kernel is fixed)
const sourceText = "/usr/share/Macaulay2/Core/matrix1.m2:538:25-551:98";
const sourceTarget = "/usr/share/Macaulay2/Core/matrix1.m2#538:25-551:98";
const sourceHrefs = [
  "file:///usr/share/Macaulay2/Core/matrix1.m2#L538:C25-L551:C98",
  "https://www.macaulay2.com/doc/Macaulay2/Cellar/macaulay2/1.26.11/share/Macaulay2/Core/matrix1.m2",
  "https://www.macaulay2.com/doc/Macaulay2/share/Macaulay2/Core/matrix1.m2",
];
const svgHtml = '<p><svg class="M2Svg"></svg></p>';
const mathHtml = "<p>$x^2$</p>";

const settle = () => new Promise((resolve) => setImmediate(resolve));

suite("Notebook Renderer", function () {
  let tempDirectory: string;
  let moduleUrl: (file: string) => string;
  let dom: Dom;

  suiteSetup(function () {
    // The renderers and m2Html.js are ES modules, and ours use
    // import.meta.url, so load them from a directory where Node treats .js
    // files as modules.  realpath, since import.meta.url sees through the
    // /var symlink on macOS.
    tempDirectory = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "m2-renderer-")),
    );
    fs.writeFileSync(
      path.join(tempDirectory, "package.json"),
      '{ "type": "module" }',
    );
    for (const file of ["notebookRenderer.js", "m2Html.js"])
      fs.copyFileSync(
        path.join(__dirname, "../../media", file),
        path.join(tempDirectory, file),
      );
    fs.copyFileSync(
      path.join(vscode.env.appRoot, ...builtinRendererPath),
      path.join(tempDirectory, "builtinRenderer.js"),
    );
    moduleUrl = (file) => pathToFileURL(path.join(tempDirectory, file)).href;
  });

  suiteTeardown(function () {
    for (const file of fs.readdirSync(tempDirectory))
      fs.unlinkSync(path.join(tempDirectory, file));
    fs.rmdirSync(tempDirectory);
  });

  setup(function () {
    dom = installDom();
  });

  teardown(function () {
    dom.restore();
  });

  // Each test gets fresh copies of the modules, as each notebook webview does.
  const load = (file: string, test: string): Promise<Renderer> =>
    import(`${moduleUrl(file)}#${test}`);

  // Activates both renderers as VS Code does, with the extension answering
  // whether this is a Macaulay2 notebook if isMacaulay2 is given, and not
  // answering if it's null
  const activate = async function (
    test: string,
    isMacaulay2?: boolean | null,
    isTrusted = true,
  ) {
    const builtin: BuiltinRenderer = await (
      await load("builtinRenderer.js", test)
    ).activate({
      settings: {
        outputWordWrap: true,
        outputScrolling: true,
        lineLimit: 30,
        linkifyFilePaths: true,
        minimalError: false,
      },
      onDidChangeSettings: () => ({ dispose() {} }),
      workspace: { isTrusted },
    });

    const sent: any[] = [];
    let listener: Listener | undefined;
    const context: Context = {
      getRenderer: async (id) =>
        id === "vscode.builtin-renderer" ? builtin : undefined,
    };
    if (isMacaulay2 !== undefined) {
      context.onDidReceiveMessage = (l) => (listener = l);
      context.postMessage = (message) => {
        sent.push(message);
        if (message.type == "isMacaulay2" && isMacaulay2 !== null)
          setImmediate(() => listener?.({ ...message, value: isMacaulay2 }));
      };
    }
    await (await load("notebookRenderer.js", test)).activate(context);

    // Renders an HTML output into the element the notebook gives it
    const render = function (html: string) {
      const output = document.createElement("div");
      const controller = new AbortController();
      const rendered = builtin.renderOutputItem(
        { id: "1", mime: "text/html", metadata: {}, text: () => html },
        output,
        controller.signal,
      );
      return { output, rendered, abort: () => controller.abort() };
    };
    return { render, sent };
  };

  const assets = () =>
    Array.from(document.head.querySelectorAll("link, script")) as Asset[];

  const assetName = (asset: Asset) =>
    path.basename(asset.getAttribute("href") || asset.getAttribute("src"));

  // Waits for the renderer to add an asset
  const added = async function (name: string): Promise<Asset> {
    for (let i = 0; i < 100; i++) {
      const asset = assets().find((asset) => assetName(asset) === name);
      if (asset) return asset;
      await settle();
    }
    assert.fail(`${name} was never loaded`);
  };

  const fire = (asset: Asset, type: "load" | "error") =>
    asset.dispatchEvent(new dom.window.Event(type));

  // Loads (or fails to load) each asset the renderer adds until the output
  // is done
  const finish = async function (rendered: Promise<void>, failed?: string) {
    let done = false;
    rendered.then(() => (done = true));
    const finished = new Set<Asset>();
    for (let i = 0; i < 100 && !done; i++) {
      for (const asset of assets().filter((asset) => !finished.has(asset))) {
        finished.add(asset);
        fire(asset, assetName(asset) === failed ? "error" : "load");
      }
      await settle();
    }
    return rendered;
  };

  // Checks that an output is shown just as the builtin renderer shows it
  const assertUntouched = function (output: HTMLElement, html: string) {
    assert.strictEqual(output.childElementCount, 1);
    assert.strictEqual(output.firstElementChild.innerHTML, html);
  };

  test("works without the experimental HTML hook", async function () {
    const renderer = await load("notebookRenderer.js", "no-hook");
    await renderer.activate({ getRenderer: async () => undefined });
    await renderer.activate({ getRenderer: async () => ({}) });
    assert.strictEqual(assets().length, 0);
  });

  test("asks once about outputs drawn at the same time", async function () {
    const { render, sent } = await activate("together", false);
    const outputs = [mathHtml, svgHtml, mathHtml].map(render);
    await Promise.all(outputs.map(({ rendered }) => rendered));
    assert.deepStrictEqual(
      sent.map((message) => message.type),
      ["isMacaulay2"],
    );
  });

  test("handles Macaulay2 outputs without math, such as locate's", async function () {
    const { render, sent } = await activate("locate", true);
    const { output, rendered } = render(
      "<ol>" +
        sourceHrefs
          .map(
            (href) =>
              `<li><samp><a href="${href}">${sourceText}</a></samp></li>`,
          )
          .join("") +
        "</ol>",
    );
    await finish(rendered);
    document.body.appendChild(output);
    output.querySelectorAll("a").forEach(dom.click);
    assert.deepStrictEqual(
      sent.slice(1),
      sourceHrefs.map(() => ({ type: "open", data: sourceTarget })),
    );
  });

  test("leaves outputs in other notebooks alone", async function () {
    const { render, sent } = await activate("other-notebook", false);
    for (const html of [mathHtml, svgHtml]) {
      const { output, rendered } = render(html);
      await rendered;
      assertUntouched(output, html);
    }
    assert.deepStrictEqual(
      sent.map((message) => message.type),
      ["isMacaulay2", "isMacaulay2"],
    );
    assert.strictEqual(assets().length, 0);
    assert.deepStrictEqual(dom.initialized, []);
  });

  test("leaves outputs alone without renderer messaging", async function () {
    const { render } = await activate("no-messaging");
    for (const html of [mathHtml, svgHtml]) {
      const { output, rendered } = render(html);
      await rendered;
      assertUntouched(output, html);
    }
    assert.strictEqual(assets().length, 0);
  });

  test("leaves outputs alone if the extension doesn't answer", async function () {
    const { render } = await activate("no-answer", null);
    const timers: (() => void)[] = [];
    const { setTimeout, clearTimeout } = globalThis;
    (globalThis as any).setTimeout = (callback: () => void) =>
      timers.push(callback);
    (globalThis as any).clearTimeout = () => {};
    try {
      const { output, rendered } = render(mathHtml);
      await settle();
      assert.strictEqual(timers.length, 1);
      timers[0]();
      await rendered;
      assertUntouched(output, mathHtml);
      assert.strictEqual(assets().length, 0);
    } finally {
      Object.assign(globalThis, { setTimeout, clearTimeout });
    }
  });

  test("stops on outputs replaced while asking the extension", async function () {
    const { render } = await activate("abort-asking", true);
    const { output, rendered, abort } = render(mathHtml);
    abort();
    await rendered;
    assert.strictEqual(output.childElementCount, 0);
    assert.strictEqual(assets().length, 0);
  });

  test("stops on outputs replaced while loading", async function () {
    const { render } = await activate("abort-loading", true);
    const { output, rendered, abort } = render(svgHtml);
    await added(assetNames[assetNames.length - 1]);
    abort();
    await finish(rendered);
    assert.strictEqual(output.childElementCount, 0);
    // m2Html.js never drew it
    assert.deepStrictEqual(dom.initialized, []);
  });

  test("never sees HTML outputs in untrusted workspaces", async function () {
    const { render, sent } = await activate("untrusted", true, false);
    const { output, rendered } = render(mathHtml);
    await rendered;
    assert.strictEqual(output.childElementCount, 0);
    assert.deepStrictEqual(sent, []);
  });

  test("displays Macaulay2 outputs as the REPL does", async function () {
    const { render, sent } = await activate("macaulay2", true);
    const html =
      `<p>$x^2$ from foo.m2:3:4, see <a href="${helpUrl}">help</a>` +
      ` or <samp><a href="${sourceHrefs[1]}">${sourceText}</a></samp>` +
      ' or <a href="https://macaulay2.com/">the website</a></p>' +
      `<a class="auto" href="${helpUrl}">Opening</a>` +
      '<svg class="M2Svg"></svg>';
    const { output, rendered } = render(html);

    await added(assetNames[assetNames.length - 1]);
    assert.deepStrictEqual(assets().map(assetName), assetNames);
    for (const [i, asset] of assets().entries()) {
      const url = new URL(assetPaths[i], moduleUrl("notebookRenderer.js")).href;
      if (asset instanceof dom.window.HTMLLinkElement) {
        assert.strictEqual(asset.rel, "stylesheet");
        assert.strictEqual(asset.href, url);
      } else {
        assert.ok(asset instanceof dom.window.HTMLScriptElement);
        assert.strictEqual(asset.src, url);
      }
    }

    // nothing is shown until every asset has loaded
    assets()
      .slice(1)
      .forEach((asset) => fire(asset, "load"));
    await settle();
    assert.strictEqual(output.childElementCount, 0);
    fire(assets()[0], "load");
    await rendered;

    const element = output.firstElementChild as HTMLElement;
    assert.ok(element.querySelector(".katex"));
    assert.deepStrictEqual(dom.initialized, [element]);
    // outputs are redrawn, so help pages don't open unasked
    assert.deepStrictEqual(sent.slice(1), []);

    // links are opened by the extension
    document.body.appendChild(output);
    const links = Array.from(element.querySelectorAll("a"));
    const link = (text: string) => links.find((a) => a.textContent === text);
    for (const text of ["foo.m2:3:4", "help", sourceText, "the website"])
      dom.click(link(text));
    assert.deepStrictEqual(sent.slice(1), [
      { type: "open", data: "foo.m2#3:4" },
      { type: "openHelp", data: helpUrl },
      { type: "open", data: sourceTarget },
    ]);

    // the assets are only loaded once
    const again = render(mathHtml);
    await again.rendered;
    assert.ok(again.output.querySelector(".katex"));
    assert.strictEqual(assets().length, assetNames.length);
  });

  for (const failed of assetNames) {
    test(`retries ${failed} after a failed load`, async function () {
      const { render } = await activate(`retry-${failed}`, true);
      const first = render(mathHtml);
      const failedAsset = await added(failed);
      await finish(first.rendered, failed);
      assert.ok(first.output.querySelector(".katex"));
      assert.strictEqual(failedAsset.isConnected, false);
      const loaded = assets().map(assetName);

      const retry = render(mathHtml);
      await finish(retry.rendered);
      assert.ok(retry.output.querySelector(".katex"));
      assert.deepStrictEqual(assets().map(assetName), [...loaded, failed]);
    });
  }
});
