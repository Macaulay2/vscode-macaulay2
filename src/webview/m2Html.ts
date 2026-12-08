// Turns the HTML that Macaulay2 prints in WebApp mode into what the user
// sees.  Shared by the REPL webview and the notebook renderer.
import { language } from "./htmlTools.js";

import autoRender from "katex/contrib/auto-render";
import Prism from "prismjs";
import macaulay2 from "prismjs-macaulay2";

Prism.manual = true;
macaulay2(Prism);

type OpenTarget = (target: string) => void;

const continuationIndentClass = "M2ContinuationIndent";

const isHtmlHelpLink = function (href: string) {
  const path = href.split("#", 1)[0].split("?", 1)[0];
  return (
    /^file:\/\/.+\.html?$/i.test(path) ||
    /^[a-zA-Z]:[\\/].+\.html?$/i.test(path) ||
    (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path) && /\.html?$/i.test(path))
  );
};

const getM2FileLocationLinks = function (txt: string) {
  const re =
    /((?:[A-Za-z]:[\\/])?[^\s:"'<>]+\.m2):(\d+)(?::(\d+))?(?:-(\d+)(?::(\d+))?)?/g;
  const links: {
    index: number;
    text: string;
    target: string;
  }[] = [];
  let match: RegExpExecArray | null;

  while ((match = re.exec(txt)) !== null) {
    const [, filePath, lineNum, colNum, endLineNum, endColNum] = match;
    let target = filePath + "#" + lineNum;
    if (colNum !== undefined) target += ":" + colNum;
    if (endLineNum !== undefined) {
      target += "-" + endLineNum;
      if (endColNum !== undefined) target += ":" + endColNum;
    }
    links.push({
      index: match.index,
      text: match[0],
      target,
    });
  }

  return links;
};

// Where a link in Macaulay2's output opens, and what it opens.  A link whose
// text is a source location, as from locate, opens that location: its href
// may not say where, as the Jupyter kernel points them at the website.  Help
// pages open in the help viewer, and other local links in the editor.  Links
// to other sites are left to the webview.
const linkTarget = function (
  link: HTMLAnchorElement,
): { opener: "openHelp" | "open"; target: string } | undefined {
  const text = (link.textContent || "").trim();
  const [location] = getM2FileLocationLinks(text);
  if (location?.text === text)
    return { opener: "open", target: location.target };
  const href = link.getAttribute("href");
  if (!href) return;
  if (isHtmlHelpLink(href)) return { opener: "openHelp", target: href };
  if (!link.host || link.host == window.location.host)
    return { opener: "open", target: href };
};

// Bound cross-chunk rescans while still catching normal split file locations.
const m2FileLocationChunkTailLength = 4096;
const shouldSkipM2FileLocationTextNode = function (node: Node) {
  const parent = node.parentElement;
  if (!parent) return true;
  if (parent.closest("a")) return true;
  return !!parent.closest("script, style, textarea, .M2Input");
};
const linkifyM2FileLocationTextNode = function (node: Text, open: OpenTarget) {
  const text = node.nodeValue || "";
  const links = getM2FileLocationLinks(text);
  if (links.length === 0) return;

  const fragment = document.createDocumentFragment();
  let lastIndex = 0;

  for (const linkInfo of links) {
    if (linkInfo.index > lastIndex) {
      fragment.appendChild(
        document.createTextNode(text.substring(lastIndex, linkInfo.index)),
      );
    }

    const link = document.createElement("a");
    link.textContent = linkInfo.text;
    link.href = "#";
    link.title = "Open source";
    link.style.textDecoration = "underline";
    link.style.cursor = "pointer";
    link.dataset.macaulay2SourceLocation = "true";
    link.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      open(linkInfo.target);
    };
    fragment.appendChild(link);
    lastIndex = linkInfo.index + linkInfo.text.length;
  }

  if (lastIndex < text.length) {
    fragment.appendChild(document.createTextNode(text.substring(lastIndex)));
  }

  node.replaceWith(fragment);
};
const linkifyM2FileLocationTextNodeWithPreviousTail = function (
  node: Text,
  open: OpenTarget,
) {
  if (shouldSkipM2FileLocationTextNode(node)) return;

  const previous = node.previousSibling;
  if (previous instanceof Text && !shouldSkipM2FileLocationTextNode(previous)) {
    const previousText = previous.nodeValue || "";
    const nodeText = node.nodeValue || "";
    if (previousText.length > m2FileLocationChunkTailLength) {
      const splitIndex = previousText.length - m2FileLocationChunkTailLength;
      previous.nodeValue = previousText.substring(0, splitIndex);
      node.nodeValue = previousText.substring(splitIndex) + nodeText;
    } else {
      previous.nodeValue = previousText + nodeText;
      node.remove();
      node = previous;
    }
  }

  linkifyM2FileLocationTextNode(node, open);
};
const linkifyM2FileLocations = function (container: Node, open: OpenTarget) {
  container.normalize();
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return shouldSkipM2FileLocationTextNode(node)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  const textNodes: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    textNodes.push(node as Text);
    node = walker.nextNode();
  }
  textNodes.forEach((node) => linkifyM2FileLocationTextNode(node, open));
};

const blockedHtmlElementNames = new Set([
  "base",
  "embed",
  "iframe",
  "link",
  "meta",
  "object",
  "script",
]);
const urlAttributeNames = new Set([
  "action",
  "formaction",
  "href",
  "poster",
  "src",
  "xlink:href",
]);
const isDangerousUrl = function (value: string) {
  const normalized = value
    .trim()
    .replace(/[\u0000-\u001f\u007f\s]+/g, "")
    .toLowerCase();
  if (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:")
  )
    return true;
  return (
    normalized.startsWith("data:") &&
    !/^data:image\/(?:gif|jpe?g|png|svg\+xml|webp);/i.test(normalized)
  );
};
const preserveTrustedVectorGraphicsHandler = function (
  el: Element,
  attrName: string,
  attrValue: string,
) {
  if (el.tagName.toLowerCase() != "animate" || attrName != "onbegin") return;

  const match = attrValue.match(
    /^\s*gfxToggleRotation\s*\(\s*event\s*,\s*(true|false)\s*\)\s*;?\s*$/,
  );
  if (!match) return;

  el.setAttribute("data-gfx-toggle-rotation-onbegin", match[1]);
};
const sanitizeHtmlElement = function (el: Element) {
  Array.from(el.attributes).forEach((attr) => {
    const attrName = attr.name.toLowerCase();
    if (attrName.startsWith("on") || attrName == "srcdoc") {
      preserveTrustedVectorGraphicsHandler(el, attrName, attr.value);
      el.removeAttribute(attr.name);
      return;
    }
    if (urlAttributeNames.has(attrName) && isDangerousUrl(attr.value)) {
      el.removeAttribute(attr.name);
      return;
    }
    if (
      attrName == "style" &&
      /(?:expression\s*\(|url\s*\(\s*['"]?\s*(?:javascript|vbscript):)/i.test(
        attr.value,
      )
    ) {
      el.removeAttribute(attr.name);
    }
  });
};
// The Jupyter kernel's show prints a script that opens the page, with files
// under JupyterLab's /files/ route, i.e. relative to the kernel's directory.
// Notebooks redraw their outputs, so make it a link to follow instead.
const windowOpenLink = function (el: Element) {
  if (el.tagName.toLowerCase() != "script") return;
  const match = (el.textContent || "").match(
    /^\s*window\.open\("([^"\\]*)"\)\s*;?\s*$/,
  );
  if (!match || isDangerousUrl(match[1])) return;
  const url = match[1].replace(/^\/files\//, "");
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.textContent = url;
  return link;
};
const sanitizeHtmlTree = function (root: ParentNode) {
  Array.from(root.children).forEach((el) => {
    if (blockedHtmlElementNames.has(el.tagName.toLowerCase())) {
      const link = windowOpenLink(el);
      if (link) el.replaceWith(link);
      else el.remove();
      return;
    }
    sanitizeHtmlElement(el);
    sanitizeHtmlTree(el);
  });
};
const sanitizedHtmlFragment = function (html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  sanitizeHtmlTree(template.content);
  return template.content;
};
const initializeVectorGraphics = function (
  container: HTMLElement,
  retries = 100,
) {
  const initializer = (window as any).gfxInitializeMacaulay2Graphics;
  if (typeof initializer == "function") {
    initializer(container);
    return;
  }
  if (retries <= 0) return;
  setTimeout(() => initializeVectorGraphics(container, retries - 1), 25);
};
const defaultMathIgnoredTags = [
  "script",
  "noscript",
  "style",
  "textarea",
  "pre",
  "code",
  "option",
];
const renderMathInElement = function (
  container: HTMLElement | Element,
  ignoredTags: string[],
) {
  try {
    autoRender(container, {
      strict: false,
      trust: true,
      // Dense Macaulay2 output can contain thousands of thin-space macros.
      maxExpand: 100000,
      delimiters: [{ left: "$", right: "$", display: false }],
      ignoredTags,
    });
  } catch (err) {
    console.warn("Could not render Macaulay2 output math", err);
  }
};
const renderMathInHtml = function (container: HTMLElement) {
  // SVG output is already structured markup, not TeX-bearing prose.
  renderMathInElement(container, defaultMathIgnoredTags.concat(["svg"]));
  // VectorGraphics uses foreignObject text for axis labels such as $x$ and
  // $y$, so render just those HTML islands inside the skipped SVG trees.
  container
    .querySelectorAll("svg foreignObject, svg foreignobject")
    .forEach((el) => renderMathInElement(el, defaultMathIgnoredTags));
};

const highlightedMacaulay2Text = function (text: string) {
  const template = document.createElement("template");
  template.innerHTML = Prism.highlight(
    text,
    Prism.languages.macaulay2,
    "macaulay2",
  );
  return template.content;
};

const highlightMacaulay2Element = function (el: HTMLElement) {
  const originalNodes = Array.from(el.childNodes);
  const hasContinuationIndent = originalNodes.some(
    (node) =>
      node instanceof HTMLElement &&
      node.classList.contains(continuationIndentClass),
  );
  const text = el.textContent || "";
  if (!el.dataset.m2code) el.dataset.m2code = text;
  el.textContent = "";
  if (!hasContinuationIndent) {
    el.appendChild(highlightedMacaulay2Text(text));
    return;
  }

  originalNodes.forEach((node) => {
    if (
      node instanceof HTMLElement &&
      node.classList.contains(continuationIndentClass)
    ) {
      el.appendChild(node);
    } else {
      el.appendChild(highlightedMacaulay2Text(node.textContent || ""));
    }
  });
};

const highlightMacaulay2CodeElements = function (container: HTMLElement) {
  Array.from(container.querySelectorAll("code") as NodeListOf<HTMLElement>)
    .filter((code) => language(code) == "Macaulay2")
    .forEach((code) => {
      if (code.classList.contains("M2HighlightedCode")) return;
      highlightMacaulay2Element(code);
      code.classList.add("M2HighlightedCode");
    });
};

// What the REPL does with each finished WebApp HTML fragment.  openAuto gets
// the "Opening ..." links from show/viewHelp, which the REPL follows at once.
const renderM2Html = function (
  container: HTMLElement,
  html: string,
  options: { openFileLocation: OpenTarget; openAuto?: OpenTarget },
) {
  container.appendChild(sanitizedHtmlFragment(html));
  renderMathInHtml(container);
  highlightMacaulay2CodeElements(container);
  initializeVectorGraphics(container);
  linkifyM2FileLocations(container, options.openFileLocation);
  if (!options.openAuto) return;
  // auto opening links
  Array.from(
    container.querySelectorAll("a.auto") as NodeListOf<HTMLAnchorElement>,
  ).forEach((x) => {
    let url = x.getAttribute("href") || x.href;
    console.log("Opening URL " + url);
    options.openAuto(url);
  });
};

export {
  continuationIndentClass,
  highlightMacaulay2Element,
  highlightedMacaulay2Text,
  isHtmlHelpLink,
  linkifyM2FileLocationTextNodeWithPreviousTail,
  linkTarget,
  renderM2Html,
};
