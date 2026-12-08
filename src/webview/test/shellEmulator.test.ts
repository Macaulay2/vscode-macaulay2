import * as assert from "assert";

import { Shell } from "../shellEmulator";
import { webAppTags as tags } from "../tags";
import { Dom, installDom } from "./dom";

// M2's output in WebApp mode, as the REPL receives it
const prompt = (text: string) => tags.Prompt + text + tags.End;
const input = (text: string) => tags.Input + text + tags.End;
const html = (text: string) => tags.Html + text + tags.End;

suite("REPL", function () {
  let dom: Dom;
  let terminal: HTMLElement;
  let sent: [string, string?][];
  let shell: any;

  setup(function () {
    dom = installDom();
    terminal = document.createElement("div");
    document.body.appendChild(terminal);
    sent = [];
    shell = new (Shell as any)(
      terminal,
      (type: string, msg?: string) => sent.push([type, msg]),
      null,
      null,
      true,
      [],
      false,
      "webapp",
    );
  });

  teardown(function () {
    dom.restore();
  });

  // Displays an input and its output, as M2 sends them
  const show = (code: string, output: string) =>
    shell.displayOutput(
      prompt("i1 : ") + input(code) + "\n" + prompt("o1 = ") + output + "\n",
    );

  const link = (text: string) =>
    Array.from(terminal.querySelectorAll("a")).find(
      (a) => a.textContent === text,
    );

  test("highlights input", function () {
    show("R = QQ[x]", html("<p>R</p>"));
    const pastInput = terminal.querySelector(".M2PastInput") as HTMLElement;
    assert.strictEqual(pastInput.textContent, "R = QQ[x]");
    assert.strictEqual(pastInput.dataset.m2code, "R = QQ[x]");
    assert.ok(pastInput.querySelector(".token"));
  });

  test("displays HTML output as m2Html.js does", function () {
    show(
      "x",
      html('<p>$x^2$ <code>R = QQ[x]</code></p><svg class="M2Svg"></svg>'),
    );
    const output = terminal.querySelector(".M2Html") as HTMLElement;
    assert.ok(output.querySelector(".katex"));
    assert.ok(output.querySelector("code .token"));
    assert.deepStrictEqual(dom.initialized, [output]);
  });

  test("links source locations split across chunks of text", function () {
    shell.displayOutput("error at foo.m");
    shell.displayOutput("2:3:4\n");
    dom.click(link("foo.m2:3:4"));
    assert.deepStrictEqual(sent, [["open", "foo.m2#3:4"]]);
  });

  test("opens links in VS Code", function () {
    show(
      "x",
      html(
        '<a href="file:///doc/index.html">help</a>' +
          '<a href="https://www.macaulay2.com/doc/Macaulay2/share/Macaulay2/Core/m.m2">' +
          "/opt/Core/m.m2:1:2</a>" +
          '<a href="https://macaulay2.com/">website</a>' +
          '<a href="stdio#1:1-1:3">stdio:1:1-1:3</a>',
      ),
    );
    for (const text of [
      "help",
      "/opt/Core/m.m2:1:2",
      "website",
      "stdio:1:1-1:3",
    ])
      dom.click(link(text));
    assert.deepStrictEqual(sent, [
      ["openHelp", "file:///doc/index.html"],
      ["open", "/opt/Core/m.m2#1:2"],
    ]);
  });

  test("runs Macaulay2 code that's clicked", function () {
    show("x", html("<p><code>R = QQ[x]</code></p>"));
    dom.click(terminal.querySelector(".M2Html code"));
    assert.deepStrictEqual(sent, [["input", "R = QQ[x]\n"]]);
  });

  test("follows links from show and viewHelp at once", function () {
    show("viewHelp", html('<a class="auto" href="file:///doc/x.html">x</a>'));
    assert.deepStrictEqual(sent, [["openHelp", "file:///doc/x.html"]]);
    assert.strictEqual(shell.openedHelp, true);
  });
});
