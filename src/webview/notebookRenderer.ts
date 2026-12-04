import type {
  OutputItem,
  RendererApi,
  RendererContext,
} from "vscode-notebook-renderer";

// Extension point exposed by vscode.builtin-renderer (not in the typings)
interface BuiltinRendererApi extends RendererApi {
  experimental_registerHtmlRenderingHook?(hook: {
    postRender(
      outputItem: OutputItem,
      element: HTMLElement,
      signal: AbortSignal,
    ): HTMLElement | undefined | Promise<HTMLElement | undefined>;
  }): { dispose(): void };
}

type VectorGraphicsAsset = "VectorGraphics.css" | "VectorGraphics.js";

// The hook runs in every notebook. Load each asset once a picture needs it,
// and let later outputs retry an asset that failed to load.
const assetLoads = new Map<VectorGraphicsAsset, Promise<void>>();

function loadAsset(asset: VectorGraphicsAsset): Promise<void> {
  const existing = assetLoads.get(asset);
  if (existing) return existing;

  const url = new URL(asset, import.meta.url).href;
  const load = new Promise<void>((resolve) => {
    let element: HTMLLinkElement | HTMLScriptElement;
    if (asset === "VectorGraphics.css") {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = url;
      element = link;
    } else {
      const script = document.createElement("script");
      script.src = url;
      element = script;
    }
    element.onload = () => resolve();
    element.onerror = () => {
      assetLoads.delete(asset);
      element.remove();
      console.warn(`Could not load ${asset}`);
      resolve();
    };
    document.head.appendChild(element);
  });
  assetLoads.set(asset, load);
  return load;
}

export const activate = async (ctx: RendererContext<void>) => {
  const builtinRenderer = (await ctx.getRenderer("vscode.builtin-renderer")) as
    | BuiltinRendererApi
    | undefined;
  // The built-in renderer awaits this before attaching the output, so the
  // styles and functions used by the SVG's inline handlers are ready in time.
  builtinRenderer?.experimental_registerHtmlRenderingHook?.({
    async postRender(_outputItem, element) {
      if (element.querySelector("svg.M2Svg")) {
        await Promise.all([
          loadAsset("VectorGraphics.css"),
          loadAsset("VectorGraphics.js"),
        ]);
      }
      return element;
    },
  });
};
