import { JSDOM } from "jsdom";

// The webview code expects a browser, so the tests give it jsdom's globals,
// and put back whatever was there before afterwards.
const globalNames = [
  "window",
  "document",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLAnchorElement",
  "Text",
  "NodeFilter",
];

export type Dom = {
  window: JSDOM["window"];
  // what VectorGraphics.js was asked to set up, as jsdom doesn't run it
  initialized: HTMLElement[];
  click(element: Element): void;
  restore(): void;
};

export const installDom = function (): Dom {
  // pretendToBeVisual gives it requestAnimationFrame, which the REPL uses
  const { window } = new JSDOM("<!DOCTYPE html><html><head></head></html>", {
    pretendToBeVisual: true,
  });
  const saved = globalNames.map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  for (const name of globalNames)
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value: name === "window" ? window : window[name],
    });
  const initialized: HTMLElement[] = [];
  (window as any).gfxInitializeMacaulay2Graphics = (container: HTMLElement) =>
    initialized.push(container);
  // jsdom can't navigate, so stop the links that nothing else handles
  window.document.addEventListener("click", (event) => event.preventDefault());
  return {
    window,
    initialized,
    click(element) {
      element.dispatchEvent(
        new window.MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    },
    restore() {
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
      window.close();
    },
  };
};
