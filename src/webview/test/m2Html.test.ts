import * as assert from "assert";

import { linkTarget, renderM2Html } from "../m2Html";
import { Dom, installDom } from "./dom";

suite("Macaulay2 HTML", function () {
  let dom: Dom;

  setup(function () {
    dom = installDom();
  });

  teardown(function () {
    dom.restore();
  });

  const render = function (
    html: string,
    options: Partial<Parameters<typeof renderM2Html>[2]> = {},
  ) {
    const container = document.createElement("div");
    renderM2Html(container, html, { openFileLocation: () => {}, ...options });
    return container;
  };

  test("renders math with the bundled KaTeX", function () {
    // RequireJS, which the Jupyter extension loads into notebooks, keeps
    // KaTeX's own scripts from setting window.katex
    (dom.window as any).define = Object.assign(() => {}, { amd: true });
    const container = render("<p>$x^2$, but not <code>$y$</code></p>");
    assert.strictEqual(container.querySelectorAll(".katex").length, 1);
    assert.strictEqual(container.querySelector("code").textContent, "$y$");
  });

  test("renders math in VectorGraphics labels but not in other SVG", function () {
    const container = render(
      "<svg><text>$a$</text><foreignObject><div>$x$</div></foreignObject></svg>",
    );
    assert.ok(container.querySelector("svg div .katex"));
    assert.strictEqual(container.querySelector("svg text").textContent, "$a$");
  });

  test("removes scripts and handlers, but keeps VectorGraphics rotation", function () {
    const container = render(
      '<p onclick="alert(1)">a</p><script>alert(2)</script>' +
        '<a href="javascript:alert(3)">b</a>' +
        '<svg><animate onbegin="gfxToggleRotation(event,true)"></animate></svg>',
    );
    assert.strictEqual(
      container.querySelector("p").hasAttribute("onclick"),
      false,
    );
    assert.strictEqual(container.querySelector("script"), null);
    assert.strictEqual(
      container.querySelector("a").hasAttribute("href"),
      false,
    );
    const animate = container.querySelector("animate");
    assert.strictEqual(animate.hasAttribute("onbegin"), false);
    assert.strictEqual(
      animate.getAttribute("data-gfx-toggle-rotation-onbegin"),
      "true",
    );
  });

  test("turns the Jupyter kernel's show into links", function () {
    const container = render(
      '<p><script>window.open("https://www.macaulay2.com/doc/x.html")</script></p>' +
        '<p><script>window.open("/files/show_files/note.txt")</script></p>' +
        '<script>window.open("javascript:alert(1)")</script>' +
        "<script>alert(2)</script>",
    );
    assert.strictEqual(container.querySelector("script"), null);
    assert.deepStrictEqual(
      Array.from(container.querySelectorAll("a")).map((a) => [
        a.getAttribute("href"),
        a.textContent,
      ]),
      [
        [
          "https://www.macaulay2.com/doc/x.html",
          "https://www.macaulay2.com/doc/x.html",
        ],
        ["show_files/note.txt", "show_files/note.txt"],
      ],
    );
  });

  test("highlights Macaulay2 code only", function () {
    const container = render(
      '<code>R = QQ[x]</code><code data-language="Python">R = 1</code>',
    );
    const [m2, python] = Array.from(container.querySelectorAll("code"));
    assert.ok(m2.querySelector(".token"));
    assert.strictEqual(m2.textContent, "R = QQ[x]");
    assert.strictEqual(python.querySelector(".token"), null);
  });

  test("initializes VectorGraphics", function () {
    const container = render('<svg class="M2Svg"></svg>');
    assert.deepStrictEqual(dom.initialized, [container]);
  });

  test("links source locations", function () {
    const opened: string[] = [];
    const container = render("<p>see foo.m2:3:4</p>", {
      openFileLocation: (target) => opened.push(target),
    });
    const link = container.querySelector("a");
    assert.strictEqual(link.textContent, "foo.m2:3:4");
    dom.click(link);
    assert.deepStrictEqual(opened, ["foo.m2#3:4"]);
  });

  const target = function (href: string, text = "link") {
    const link = document.createElement("a");
    link.setAttribute("href", href);
    link.textContent = text;
    return linkTarget(link);
  };

  test("opens help pages and local links in VS Code", function () {
    for (const href of ["file:///doc/index.html", "../doc/foo.html#bar"])
      assert.deepStrictEqual(target(href), {
        opener: "openHelp",
        target: href,
      });
    const local = "/usr/share/Core/ideals.m2#L12:C1";
    assert.deepStrictEqual(target(local), { opener: "open", target: local });
    assert.strictEqual(target("https://macaulay2.com/"), undefined);
  });

  test("opens source locations from their text, wherever they point", function () {
    // as from locate, whose links the Jupyter kernel points at the website
    for (const href of [
      "file:///Core/matrix1.m2#L538:C25-L551:C98",
      "https://www.macaulay2.com/doc/Macaulay2/share/Macaulay2/Core/matrix1.m2",
    ])
      assert.deepStrictEqual(target(href, "/Core/matrix1.m2:538:25-551:98"), {
        opener: "open",
        target: "/Core/matrix1.m2#538:25-551:98",
      });
    // but not just any link that mentions one
    assert.strictEqual(
      target("https://macaulay2.com/", "see matrix1.m2:538"),
      undefined,
    );
  });

  test("follows links from show and viewHelp only if asked", function () {
    const html = '<a class="auto" href="file:///doc/index.html">Opening</a>';
    assert.ok(render(html).querySelector("a.auto"));
    const opened: string[] = [];
    render(html, { openAuto: (url) => opened.push(url) });
    assert.deepStrictEqual(opened, ["file:///doc/index.html"]);
  });
});
