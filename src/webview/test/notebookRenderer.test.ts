import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";

type Output = { querySelector(selector: string): object | null };

type HtmlHook = {
  postRender(
    outputItem: object,
    output: Output,
    signal: AbortSignal,
  ): Promise<Output>;
};

type Renderer = {
  activate(context: {
    getRenderer(
      id: string,
    ): Promise<
      | { experimental_registerHtmlRenderingHook?(hook: HtmlHook): void }
      | undefined
    >;
  }): Promise<void>;
};

// Stands in for the <link> and <script> elements the renderer adds
class Asset {
  src = "";
  href = "";
  rel = "";
  onload: () => void;
  onerror: () => void;
  removed = false;

  constructor(readonly tagName: string) {}

  get name(): string {
    return path.basename(this.src || this.href);
  }

  remove(): void {
    this.removed = true;
  }
}

const assetNames = ["VectorGraphics.css", "notebook.css", "VectorGraphics.js"];
const plainOutput: Output = { querySelector: () => null };
const svgOutput: Output = {
  querySelector: (selector) => (selector === "svg.M2Svg" ? {} : null),
};

suite("Notebook Renderer", function () {
  let tempDirectory: string;
  let rendererUrl: string;
  let assets: Asset[];

  suiteSetup(function () {
    // The renderer is an ES module that uses import.meta.url, so load the
    // built file, under an .mjs name so that Node treats it as one.
    tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "m2-renderer-"));
    const modulePath = path.join(tempDirectory, "notebookRenderer.mjs");
    fs.copyFileSync(
      path.join(__dirname, "../../media/notebookRenderer.js"),
      modulePath,
    );
    rendererUrl = pathToFileURL(modulePath).href;
  });

  suiteTeardown(function () {
    fs.unlinkSync(path.join(tempDirectory, "notebookRenderer.mjs"));
    fs.rmdirSync(tempDirectory);
  });

  setup(function () {
    assets = [];
    (globalThis as any).document = {
      createElement: (tagName: string) => new Asset(tagName),
      head: { appendChild: (asset: Asset) => assets.push(asset) },
    };
  });

  teardown(function () {
    delete (globalThis as any).document;
  });

  // Each test gets a fresh copy of the module, as each notebook webview does.
  const loadRenderer = (test: string): Promise<Renderer> =>
    import(`${rendererUrl}#${test}`);

  const getHook = async function (test: string): Promise<HtmlHook> {
    let hook: HtmlHook | undefined;
    await (
      await loadRenderer(test)
    ).activate({
      getRenderer: async () => ({
        experimental_registerHtmlRenderingHook: (h) => (hook = h),
      }),
    });
    assert.ok(hook);
    return hook;
  };

  const render = (hook: HtmlHook, output: Output) =>
    hook.postRender({}, output, new AbortController().signal);

  test("works without the experimental HTML hook", async function () {
    const renderer = await loadRenderer("no-hook");
    await renderer.activate({ getRenderer: async () => undefined });
    await renderer.activate({ getRenderer: async () => ({}) });
    assert.strictEqual(assets.length, 0);
  });

  test("loads the assets once, when a picture first shows up", async function () {
    const hook = await getHook("once");
    assert.strictEqual(await render(hook, plainOutput), plainOutput);
    assert.strictEqual(assets.length, 0);

    let rendered = false;
    const first = render(hook, svgOutput).then((output) => {
      rendered = true;
      return output;
    });
    const second = render(hook, svgOutput);
    assert.deepStrictEqual(
      assets.map((asset) => asset.name),
      assetNames,
    );
    for (const asset of assets) {
      const url = new URL(asset.name, rendererUrl).href;
      if (asset.tagName === "link") {
        assert.strictEqual(asset.rel, "stylesheet");
        assert.strictEqual(asset.href, url);
      } else {
        assert.strictEqual(asset.tagName, "script");
        assert.strictEqual(asset.src, url);
      }
    }

    // the output waits for every asset
    assets.slice(1).forEach((asset) => asset.onload());
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(rendered, false);
    assets[0].onload();
    assert.strictEqual(await first, svgOutput);
    assert.strictEqual(await second, svgOutput);

    assert.strictEqual(await render(hook, svgOutput), svgOutput);
    assert.strictEqual(assets.length, assetNames.length);
  });

  for (const failed of assetNames) {
    test(`retries ${failed} after a failed load`, async function () {
      const hook = await getHook(`retry-${failed}`);
      const first = render(hook, svgOutput);
      for (const asset of assets) {
        if (asset.name === failed) asset.onerror();
        else asset.onload();
      }
      assert.strictEqual(await first, svgOutput);
      assert.ok(assets.find((asset) => asset.name === failed).removed);

      const retry = render(hook, svgOutput);
      assert.deepStrictEqual(
        assets.slice(assetNames.length).map((asset) => asset.name),
        [failed],
      );
      assets[assetNames.length].onload();
      assert.strictEqual(await retry, svgOutput);
    });
  }
});
