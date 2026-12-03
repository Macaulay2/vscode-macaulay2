import type {
  OutputItem,
  RendererApi,
  RendererContext,
} from "vscode-notebook-renderer";

// Extension point exposed by vscode.builtin-renderer (not in the typings)
interface BuiltinRendererApi extends RendererApi {
  experimental_registerHtmlRenderingHook(hook: {
    postRender(
      outputItem: OutputItem,
      element: HTMLElement,
      signal: AbortSignal,
    ): HTMLElement | undefined | Promise<HTMLElement | undefined>;
  }): { dispose(): void };
}

// M2's SVG calls VectorGraphics.js from inline handlers, so it just needs to
// be loaded, but only once a picture shows up, since this runs in every notebook.
let vectorGraphicsLoaded: Promise<void> | undefined;

const loadVectorGraphics = function (): Promise<void> {
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = new URL("./VectorGraphics.js", import.meta.url).href;
    script.onload = () => resolve();
    script.onerror = () => {
      console.warn("Could not load VectorGraphics.js");
      resolve();
    };
    document.head.appendChild(script);
  });
};

export const activate = async (ctx: RendererContext<void>) => {
  const builtinRenderer = (await ctx.getRenderer("vscode.builtin-renderer")) as
    | BuiltinRendererApi
    | undefined;
  // the builtin renderer awaits this before attaching the output
  builtinRenderer?.experimental_registerHtmlRenderingHook({
    async postRender(_outputItem, element) {
      if (element.querySelector("svg.M2Svg"))
        await (vectorGraphicsLoaded ??= loadVectorGraphics());
      return element;
    },
  });
};
