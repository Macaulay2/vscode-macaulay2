import type {
  OutputItem,
  RendererApi,
  RendererContext,
} from "vscode-notebook-renderer";

// Extension point exposed by vscode.builtin-renderer (not in the typings, and
// experimental, so it may go away)
interface BuiltinRendererApi extends RendererApi {
  experimental_registerHtmlRenderingHook?(hook: {
    postRender(
      outputItem: OutputItem,
      element: HTMLElement,
      signal: AbortSignal,
    ): HTMLElement | undefined | Promise<HTMLElement | undefined>;
  }): { dispose(): void };
}

type M2Html = typeof import("./m2Html");

// KaTeX itself is bundled into m2Html.js
const assets = [
  "katex/katex.min.css",
  "VectorGraphics.css",
  "m2Html.css",
  "VectorGraphics.js",
];

// How long to wait for the extension to say whether this is a Macaulay2
// notebook before leaving an output as it is
const notebookCheckTimeout = 2000;

// The assets are only loaded once an output needs them, since this runs in
// every notebook.  A failed load is forgotten so that the next output tries
// again.
const assetsLoaded = new Map<string, Promise<void>>();

const loadAsset = function (asset: string): Promise<void> {
  let loaded = assetsLoaded.get(asset);
  if (loaded) return loaded;
  loaded = new Promise((resolve) => {
    const url = new URL(asset, import.meta.url).href;
    let element: HTMLLinkElement | HTMLScriptElement;
    if (asset.endsWith(".css")) {
      element = document.createElement("link");
      element.rel = "stylesheet";
      element.href = url;
    } else {
      element = document.createElement("script");
      element.src = url;
    }
    element.onload = () => resolve();
    element.onerror = () => {
      console.warn(`Could not load ${asset}`);
      assetsLoaded.delete(asset);
      element.remove();
      resolve();
    };
    document.head.appendChild(element);
  });
  assetsLoaded.set(asset, loaded);
  return loaded;
};

// The REPL's code for displaying Macaulay2's HTML, which is kept out of this
// module since only Macaulay2 notebooks need it
let m2HtmlLoaded: Promise<M2Html | undefined> | undefined;

const loadM2Html = function (): Promise<M2Html | undefined> {
  m2HtmlLoaded ??= import(new URL("m2Html.js", import.meta.url).href).catch(
    (error) => {
      console.warn("Could not load m2Html.js", error);
      m2HtmlLoaded = undefined;
      return undefined;
    },
  );
  return m2HtmlLoaded;
};

export const activate = async (ctx: RendererContext<void>) => {
  // The renderer can't tell which notebook it's in, so it asks the extension.
  const pendingChecks = new Map<number, (value: boolean) => void>();
  let nextRequestId = 0;
  ctx.onDidReceiveMessage?.((message) => {
    if (message?.type == "isMacaulay2")
      pendingChecks.get(message.requestId)?.(message.value === true);
  });

  // Outputs drawn at the same time, as when a notebook opens, share a check.
  let currentCheck: Promise<boolean> | undefined;

  const isMacaulay2Notebook = function (): Promise<boolean> {
    if (!ctx.postMessage) return Promise.resolve(false);
    currentCheck ??= new Promise<boolean>((resolve) => {
      const requestId = nextRequestId++;
      const finish = (value: boolean) => {
        clearTimeout(timer);
        pendingChecks.delete(requestId);
        resolve(value);
      };
      const timer = setTimeout(() => finish(false), notebookCheckTimeout);
      pendingChecks.set(requestId, finish);
      ctx.postMessage({ type: "isMacaulay2", requestId });
    }).finally(() => (currentCheck = undefined));
    return currentCheck;
  };

  // shaped like the REPL webview's messages
  const openLink = (type: "open" | "openHelp") => (target: string) =>
    ctx.postMessage?.({ type, data: target });

  // Redo the output the way the REPL displays it.  Any of Macaulay2's HTML
  // might need this, e.g. locate's links have neither math nor pictures.
  // Stop if the output is replaced while waiting, as no one will see it.
  const renderM2Output = async function (
    outputItem: OutputItem,
    element: HTMLElement,
    signal: AbortSignal,
  ): Promise<void> {
    const html = outputItem.text();
    if (!(await isMacaulay2Notebook()) || signal.aborted) return;
    const [m2Html] = await Promise.all([
      loadM2Html(),
      ...assets.map(loadAsset),
    ]);
    if (!m2Html || signal.aborted) return;

    element.replaceChildren();
    m2Html.renderM2Html(element, html, {
      openFileLocation: openLink("open"),
    });
    // links open in VS Code, as they do from the REPL
    element.addEventListener("click", (event) => {
      const anchor = (event.target as Element).closest?.("a");
      const link = anchor && m2Html.linkTarget(anchor);
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      openLink(link.opener)(link.target);
    });
  };

  const builtinRenderer = (await ctx.getRenderer("vscode.builtin-renderer")) as
    | BuiltinRendererApi
    | undefined;
  // the builtin renderer awaits this before attaching the output
  builtinRenderer?.experimental_registerHtmlRenderingHook?.({
    async postRender(outputItem, element, signal) {
      await renderM2Output(outputItem, element, signal);
      return element;
    },
  });
};
