import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL, URL } from "url";

type Output = {
  querySelector(selector: string): object | null;
};

type HtmlHook = {
  postRender(
    outputItem: object,
    output: Output,
    signal: AbortSignal,
  ): Promise<Output>;
};

type BuiltinRenderer = {
  experimental_registerHtmlRenderingHook?: (hook: HtmlHook) => void;
};

type Renderer = {
  activate(context: {
    getRenderer(id: string): Promise<BuiltinRenderer | undefined>;
  }): Promise<void>;
};

class Asset {
  src = "";
  href = "";
  rel = "";
  onload?: () => void;
  onerror?: () => void;
  removed = false;

  constructor(readonly tagName: string) {}

  remove(): void {
    this.removed = true;
  }
}

const plainOutput: Output = { querySelector: () => null };
const svgOutput: Output = {
  querySelector: (selector) => (selector === "svg.M2Svg" ? {} : null),
};

suite("Notebook VectorGraphics renderer", function () {
  let tempDirectory: string;
  let modulePath: string;
  let rendererUrl: URL;
  let originalDocument: PropertyDescriptor | undefined;
  let assets: Asset[];

  suiteSetup(function () {
    tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "m2-renderer-"));
    modulePath = path.join(tempDirectory, "notebookRenderer.mjs");
    // The browser loads the built .js as a module. Use an .mjs suffix to
    // preserve that behavior in Node regardless of package type.
    fs.copyFileSync(
      path.join(__dirname, "../../media/notebookRenderer.js"),
      modulePath,
    );
    rendererUrl = pathToFileURL(fs.realpathSync(modulePath));
  });

  suiteTeardown(function () {
    fs.unlinkSync(modulePath);
    fs.rmdirSync(tempDirectory);
  });

  setup(function () {
    originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    assets = [];
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        createElement: (tagName: string) => new Asset(tagName),
        head: { appendChild: (asset: Asset) => assets.push(asset) },
      },
    });
  });

  teardown(function () {
    if (originalDocument) {
      Object.defineProperty(globalThis, "document", originalDocument);
    } else {
      Reflect.deleteProperty(globalThis, "document");
    }
  });

  async function loadRenderer(scenario: string): Promise<Renderer> {
    // Each scenario gets a fresh instance, as separate notebook webviews do.
    return import(`${rendererUrl.href}#${scenario}`);
  }

  async function renderHook(renderer: Renderer): Promise<HtmlHook> {
    let hook: HtmlHook | undefined;
    await renderer.activate({
      async getRenderer(id) {
        assert.strictEqual(id, "vscode.builtin-renderer");
        return {
          experimental_registerHtmlRenderingHook(registeredHook) {
            hook = registeredHook;
          },
        };
      },
    });
    assert.ok(hook);
    return hook;
  }

  function render(hook: HtmlHook, output: Output): Promise<Output> {
    return hook.postRender({}, output, new AbortController().signal);
  }

  function assetFor(tagName: string): Asset {
    const asset = assets.find((entry) => entry.tagName === tagName);
    assert.ok(asset, `Expected a ${tagName} asset`);
    return asset;
  }

  test("opens notebooks without the experimental HTML hook", async function () {
    const renderer = await loadRenderer("no-hook");
    await renderer.activate({ getRenderer: async () => undefined });
    await renderer.activate({ getRenderer: async () => ({}) });
    assert.strictEqual(assets.length, 0);
  });

  test("loads both assets once for concurrent VectorGraphics outputs", async function () {
    const hook = await renderHook(await loadRenderer("concurrent"));
    assert.strictEqual(await render(hook, plainOutput), plainOutput);
    assert.strictEqual(assets.length, 0);

    let rendered = false;
    const first = render(hook, svgOutput).then((output) => {
      rendered = true;
      return output;
    });
    const second = render(hook, svgOutput);
    assert.strictEqual(assets.length, 2);
    const script = assetFor("script");
    const stylesheet = assetFor("link");
    assert.strictEqual(
      script.src,
      new URL("VectorGraphics.js", rendererUrl).href,
    );
    assert.strictEqual(stylesheet.rel, "stylesheet");
    assert.strictEqual(
      stylesheet.href,
      new URL("VectorGraphics.css", rendererUrl).href,
    );

    script.onload();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.strictEqual(rendered, false);
    stylesheet.onload();
    assert.strictEqual(await first, svgOutput);
    assert.strictEqual(await second, svgOutput);
    assert.strictEqual(await render(hook, svgOutput), svgOutput);
    assert.strictEqual(assets.length, 2);
  });

  for (const failedTag of ["link", "script"]) {
    test(`allows a later output to retry a failed ${failedTag} load`, async function () {
      const hook = await renderHook(await loadRenderer(`retry-${failedTag}`));
      const first = render(hook, svgOutput);
      assert.strictEqual(assets.length, 2);
      for (const asset of assets) {
        if (asset.tagName === failedTag) {
          asset.onerror();
        } else {
          asset.onload();
        }
      }
      assert.strictEqual(await first, svgOutput);
      assert.strictEqual(assetFor(failedTag).removed, true);

      const retry = render(hook, svgOutput);
      assert.strictEqual(assets.length, 3);
      assert.strictEqual(assets[2].tagName, failedTag);
      assets[2].onload();
      assert.strictEqual(await retry, svgOutput);
    });
  }
});
