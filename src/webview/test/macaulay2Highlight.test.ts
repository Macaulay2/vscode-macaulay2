import * as assert from "assert";

import { highlightMacaulay2 } from "../macaulay2Highlight";

class TestNode {
  readonly classes: string[] = [];
  readonly classList = {
    add: (...classes: string[]) => this.classes.push(...classes),
  };
  readonly children: TestNode[] = [];

  constructor(readonly value = "") {}

  appendChild(child: TestNode) {
    this.children.push(child);
    return child;
  }

  get textContent(): string {
    return (
      this.value + this.children.map((child) => child.textContent).join("")
    );
  }
}

function render(
  text: string,
  markers: readonly { offset: number; node: TestNode }[] = [],
): TestNode {
  const document = {
    createDocumentFragment: () => new TestNode(),
    createTextNode: (value: string) => new TestNode(value),
    createElement: (tagName: string) => {
      assert.strictEqual(tagName, "span");
      return new TestNode();
    },
  };
  return highlightMacaulay2(
    text,
    document as unknown as Document,
    markers as unknown as { offset: number; node: Node }[],
  ) as unknown as TestNode;
}

function tokens(text: string): [string, string][] {
  return render(text)
    .children.filter((node) => node.classes.includes("token"))
    .map((node) => [node.classes[1], node.textContent]);
}

suite("Macaulay2 REPL highlighting", function () {
  test("preserves the exact text of a recalled command", function () {
    const command = 'print "a\u00a0b <i>&\r\n\0"';
    const highlighted = render(command);

    assert.strictEqual(highlighted.textContent, command);
    assert.ok(
      highlighted.children.some((node) => node.classes.includes("string")),
    );
  });

  test("colors numbers and operators without splitting compound operators", function () {
    assert.deepStrictEqual(tokens("R = QQ[x, y]; x^2 + 1.5"), [
      ["operator", "="],
      ["class-name", "QQ"],
      ["operator", "^"],
      ["number", "2"],
      ["operator", "+"],
      ["number", "1.5"],
    ]);
    assert.deepStrictEqual(tokens("x //= 0x10; 1..5; a >> b"), [
      ["operator", "//="],
      ["number", "0x10"],
      ["number", "1"],
      ["operator", ".."],
      ["number", "5"],
      ["operator", ">>"],
    ]);
  });

  test("keeps open raw strings and even slash runs colored as strings", function () {
    assert.deepStrictEqual(tokens("a = ///newline 2"), [
      ["operator", "="],
      ["string", "///newline 2"],
    ]);
    assert.deepStrictEqual(tokens("/// 2 //// 3 ///// + 5"), [
      ["string", "/// 2 //// 3 /////"],
      ["operator", "+"],
      ["number", "5"],
    ]);
    assert.deepStrictEqual(tokens("////// + 5"), [
      ["string", "//////"],
      ["operator", "+"],
      ["number", "5"],
    ]);
  });

  test("highlights a raw string across visual continuation indents", function () {
    const start = "x = ///start\n";
    const middle = "if true then 3\n";
    const text = start + middle + "end/// + 5";
    const firstIndent = new TestNode();
    const secondIndent = new TestNode();
    const highlighted = render(text, [
      { offset: start.length, node: firstIndent },
      { offset: start.length + middle.length, node: secondIndent },
    ]);
    const rawString = highlighted.children.find((node) =>
      node.classes.includes("string"),
    );

    assert.strictEqual(highlighted.textContent, text);
    assert.deepStrictEqual(
      rawString?.children.map((node) => node.textContent),
      ["///start\n", "", middle, "", "end///"],
    );
    assert.strictEqual(rawString?.children[1], firstIndent);
    assert.strictEqual(rawString?.children[3], secondIndent);
    const trailingToken = highlighted.children[highlighted.children.length - 1];
    assert.strictEqual(trailingToken.textContent, "5");
    assert.ok(trailingToken.classes.includes("number"));
  });
});
