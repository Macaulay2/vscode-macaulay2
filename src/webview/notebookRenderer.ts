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

const assets = ["VectorGraphics.css", "notebook.css", "VectorGraphics.js"];

// M2's SVG calls VectorGraphics.js from inline handlers, so it just needs to
// be loaded, but only once a picture shows up, since this runs in every notebook.
// A failed load is forgotten so that the next picture tries again.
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

export const activate = async (ctx: RendererContext<void>) => {
  const builtinRenderer = (await ctx.getRenderer("vscode.builtin-renderer")) as
    | BuiltinRendererApi
    | undefined;
  // the builtin renderer awaits this before attaching the output
  builtinRenderer?.experimental_registerHtmlRenderingHook?.({
    async postRender(_outputItem, element) {
      if (element.querySelector("svg.M2Svg"))
        await Promise.all(assets.map(loadAsset));
      return element;
    },
  });
};
