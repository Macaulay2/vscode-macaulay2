//
// Validation for the TextMate grammars in syntaxes/.
//
// The Macaulay2 and SimpleDoc grammars are fetched from language-macaulay2
// (see "npm run update-grammar").
//

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import * as oniguruma from "vscode-oniguruma";
import * as textmate from "vscode-textmate";

const projectRoot = path.resolve(__dirname, "..", "..");
const syntaxesDir = path.join(projectRoot, "syntaxes");

interface TextMatePattern {
  name?: string;
  match?: string;
  begin?: string;
  end?: string;
  while?: string;
  patterns?: TextMatePattern[];
  repository?: { [key: string]: TextMatePattern };
  [key: string]: unknown;
}

interface GrammarContribution {
  scopeName: string;
  path: string;
  language?: string;
  injectTo?: string[];
}

function readGrammar(file: string): TextMatePattern {
  return JSON.parse(fs.readFileSync(path.join(syntaxesDir, file), "utf8"));
}

//
// Taken from the manifest rather than by globbing syntaxes/, so that a grammar
// added to the extension without being validated here fails a test rather than
// quietly going unchecked.
//
const grammarContributions: GrammarContribution[] = JSON.parse(
  fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"),
).contributes.grammars;

//
// Tokenizing for real is the only way to test a TextMate grammar: the scopes
// that come out depend on rule ordering, on the rule stack, and on Oniguruma's
// leftmost-first alternation, none of which are visible by reading the JSON.
//
const macaulay2Scope = "source.macaulay2";
const markdownScope = "text.html.markdown";
const injectionScope = "test.macaulay2.injection";
const fixtureGrammars: Record<string, TextMatePattern> = {
  [markdownScope]: { scopeName: markdownScope, patterns: [] },
  [injectionScope]: {
    scopeName: injectionScope,
    injectionSelector: `L:${macaulay2Scope}`,
    patterns: [{ match: "\\btestInjectionToken\\b", name: injectionScope }],
  },
};
const injectionContributions = [
  ...grammarContributions,
  { scopeName: injectionScope, injectTo: [macaulay2Scope] },
];

let registry: textmate.Registry | undefined;

async function tokenize(
  source: string,
  scopeName = macaulay2Scope,
): Promise<[string, string][]> {
  if (!registry) {
    const wasm = fs.readFileSync(
      path.join(
        projectRoot,
        "node_modules",
        "vscode-oniguruma",
        "release",
        "onig.wasm",
      ),
    );
    await oniguruma.loadWASM(wasm.buffer as ArrayBuffer);
    registry = new textmate.Registry({
      onigLib: Promise.resolve({
        createOnigScanner: (sources) => new oniguruma.OnigScanner(sources),
        createOnigString: (str) => new oniguruma.OnigString(str),
      }),
      loadGrammar: async (scope) => {
        const contribution = grammarContributions.find(
          (grammar) => grammar.scopeName === scope,
        );
        const grammar = contribution
          ? readGrammar(path.basename(contribution.path))
          : fixtureGrammars[scope];
        return (grammar as unknown as textmate.IRawGrammar) ?? null;
      },
      getInjections: (scope) =>
        injectionContributions
          .filter((grammar) => grammar.injectTo?.includes(scope))
          .map((grammar) => grammar.scopeName),
    });
  }

  const grammar = await registry.loadGrammar(scopeName);
  if (!grammar) throw new Error(`could not load ${scopeName}`);

  const tokens: [string, string][] = [];
  let ruleStack = textmate.INITIAL;

  for (const line of source.split("\n")) {
    const result = grammar.tokenizeLine(line, ruleStack);
    ruleStack = result.ruleStack;
    for (const token of result.tokens) {
      const text = line.slice(token.startIndex, token.endIndex);
      if (text.trim() === "") continue;
      tokens.push([text, token.scopes[token.scopes.length - 1]]);
    }
  }

  return tokens;
}

/** The innermost scope covering the first occurrence of `text`. */
async function scopeOf(
  source: string,
  text: string,
  scopeName?: string,
): Promise<string> {
  const tokens = await tokenize(source, scopeName);
  const hit = tokens.find(([tokenText]) => tokenText.trim() === text);
  assert.ok(
    hit,
    `no token exactly matching ${JSON.stringify(text)} in:\n` +
      tokens.map(([t, s]) => `  ${JSON.stringify(t)} ${s}`).join("\n"),
  );
  return hit[1];
}

suite("TextMate Grammars", () => {
  test("every contributed grammar is present in syntaxes/", () => {
    const grammarFiles = grammarContributions.map((grammar) =>
      path.basename(grammar.path),
    );
    const missing = grammarFiles.filter(
      (file) => !fs.existsSync(path.join(syntaxesDir, file)),
    );

    assert.deepStrictEqual(missing, []);
    assert.ok(
      grammarFiles.includes("macaulay2.tmLanguage.json"),
      `expected macaulay2.tmLanguage.json among ${grammarFiles.join(", ")}`,
    );
  });

  grammarContributions.forEach((contribution) => {
    const file = path.basename(contribution.path);
    suite(file, () => {
      test("is valid JSON with the contributed scopeName", () => {
        const grammar = readGrammar(file);
        assert.strictEqual(grammar.scopeName, contribution.scopeName);
      });

      test("every pattern is reachable from the root or an include", () => {
        const grammar = readGrammar(file);
        const repository = grammar.repository ?? {};
        const raw = fs.readFileSync(path.join(syntaxesDir, file), "utf8");

        const unreferenced = Object.keys(repository).filter(
          (key) => !raw.includes(`"#${key}"`),
        );

        assert.deepStrictEqual(
          unreferenced,
          [],
          `repository entries nothing includes: ${unreferenced.join(", ")}`,
        );
      });
    });
  });

  suite("tokenization", () => {
    test("existing theme scopes and grammar injections still match Macaulay2 files", async () => {
      assert.strictEqual(
        grammarContributions.find((grammar) => grammar.language === "macaulay2")
          ?.scopeName,
        macaulay2Scope,
      );
      assert.strictEqual(
        await scopeOf("plainMacaulayIdentifier", "plainMacaulayIdentifier"),
        macaulay2Scope,
      );
      assert.strictEqual(
        await scopeOf("testInjectionToken", "testInjectionToken"),
        injectionScope,
      );
    });

    test("Markdown fences still embed Macaulay2", async () => {
      const source = "```m2\nR = QQ[x]\n```\noutside";
      assert.strictEqual(
        await scopeOf(source, "QQ", markdownScope),
        "entity.name.type.macaulay2",
      );
      assert.strictEqual(
        await scopeOf(source, "outside", markdownScope),
        markdownScope,
      );
    });

    test("numbers are highlighted", async () => {
      assert.strictEqual(
        await scopeOf("n = 0x1f", "0x1f"),
        "constant.numeric.integer.macaulay2",
      );
      assert.strictEqual(
        await scopeOf("n = 0b1011", "0b1011"),
        "constant.numeric.integer.macaulay2",
      );
      assert.strictEqual(
        await scopeOf("n = 1.5e3", "1.5e3"),
        "constant.numeric.macaulay2",
      );
    });

    test("a range is not swallowed by the float pattern", async () => {
      // Without the (?!\.) guard, "1..5" lexes as the float "1." then ".5".
      const tokens = await tokenize("for i in 1..5 do print i");
      const shapes = tokens
        .filter(([text]) => ["1", "..", "5"].includes(text))
        .map(([text, scope]) => `${text}:${scope}`);

      assert.deepStrictEqual(shapes, [
        "1:constant.numeric.macaulay2",
        "..:keyword.operator.macaulay2",
        "5:constant.numeric.macaulay2",
      ]);
    });

    test("operators are scoped, longest match first", async () => {
      // "==" must not be split into two assignment "=" tokens by the
      // assignment pattern, which is tried first.
      assert.strictEqual(
        await scopeOf("if a == b then c", "=="),
        "keyword.operator.macaulay2",
      );
      assert.strictEqual(
        await scopeOf("n := 1", ":="),
        "keyword.operator.assignment.macaulay2",
      );
      assert.strictEqual(
        await scopeOf("R = QQ", "="),
        "keyword.operator.assignment.macaulay2",
      );
      assert.strictEqual(
        await scopeOf("m = a // b", "//"),
        "keyword.operator.macaulay2",
      );
    });

    test("only real assignments get the assignment scope", async () => {
      // getParsing reports {14, 13, -1} for "->", "=>" and ">>" as well as for
      // the assignments, so classifying on the signature alone painted the
      // option-handling idiom below as an assignment.
      assert.strictEqual(
        await scopeOf("f = opts >> o -> o.Verbose", ">>"),
        "keyword.operator.macaulay2",
      );
      assert.strictEqual(
        await scopeOf("x >>= 2", ">>="),
        "keyword.operator.assignment.macaulay2",
      );
      assert.strictEqual(
        await scopeOf("x <- 2", "<-"),
        "keyword.operator.assignment.macaulay2",
      );
      // These two keep dedicated scopes from patterns ahead of the generated
      // tables, so moving them out of the assignment group changes nothing.
      assert.strictEqual(
        await scopeOf("f = x -> x", "->"),
        "keyword.operator.functionArrow.macaulay2",
      );
      assert.strictEqual(
        await scopeOf("o = new HashTable from {a => 1}", "=>"),
        "keyword.operator.optionArrow.macaulay2",
      );
    });

    test("control keywords are distinguished from functions and types", async () => {
      assert.strictEqual(
        await scopeOf("if x then y", "if"),
        "keyword.control.macaulay2",
      );
      assert.strictEqual(
        await scopeOf("m = matrix {{1}}", "matrix"),
        "support.function.macaulay2",
      );
      assert.strictEqual(
        await scopeOf("R = QQ", "QQ"),
        "entity.name.type.macaulay2",
      );
    });

    test("a double dash inside a string is not a comment", async () => {
      assert.strictEqual(
        await scopeOf('s = "a -- b"', "a -- b"),
        "string.quoted.double.macaulay2",
      );
    });

    test("a bare /// string gets no inner Macaulay2 scopes", async () => {
      const tokens = await tokenize("s = /// matrix -- text ///");
      const inner = tokens.find(([text]) => text.includes("matrix"));
      assert.ok(inner, "expected the raw text to be tokenized");
      assert.strictEqual(inner[1], "string.quoted.other.tripleslash.macaulay2");
    });

    test("//// is an escape, not a terminator", async () => {
      // An even slash run represents literal content and must not end the string.
      const source = "s = /// a //// b /// + 1";

      assert.strictEqual(
        await scopeOf(source, "////"),
        "constant.character.escape.macaulay2",
      );
      assert.strictEqual(
        await scopeOf(source, "b"),
        "string.quoted.other.tripleslash.macaulay2",
      );
      // The string really did end at the third ///, so what follows is code.
      assert.strictEqual(
        await scopeOf(source, "+"),
        "keyword.operator.macaulay2",
      );
    });

    test("empty and slash-suffixed strings leave subsequent code outside the string", async () => {
      for (const prefix of ["s = ", "doc ", "TEST "]) {
        for (const content of ["", "foo", "foo//", "foo////", "foo//////"]) {
          const source = `${prefix}///${content}///; matrix {}\nZZ`;
          assert.strictEqual(
            await scopeOf(source, "matrix"),
            "support.function.macaulay2",
            source,
          );
          assert.strictEqual(
            await scopeOf(source, "ZZ"),
            "entity.name.type.macaulay2",
            source,
          );
        }
      }
    });

    test("even slash runs remain inside a raw string", async () => {
      for (const length of [4, 6, 8, 10]) {
        const slashes = "/".repeat(length);
        const source = `s = ///a ${slashes} b ///; matrix {}`;
        assert.strictEqual(
          await scopeOf(source, slashes),
          "constant.character.escape.macaulay2",
        );
        assert.strictEqual(
          await scopeOf(source, "b"),
          "string.quoted.other.tripleslash.macaulay2",
        );
        assert.strictEqual(
          await scopeOf(source, "matrix"),
          "support.function.macaulay2",
        );
      }
    });

    test("TEST /// holds real Macaulay2 code", async () => {
      assert.strictEqual(
        await scopeOf("TEST /// assert(1 == 1) ///", "assert"),
        "support.function.macaulay2",
      );
    });
  });

  suite("SimpleDoc tokenization", () => {
    const docstring = [
      "doc ///",
      "  Key",
      "    myFunction",
      "  Inputs",
      "    n:ZZ -- number of rows",
      "  Description",
      "    Text",
      '      Use @TO "matrix"@ -- this dash is prose.',
      "      -- but this whole line is a comment",
      "    Example",
      "      R = QQ[x]",
      "    Pre",
      "      raw @not code@ here",
      "  Subnodes",
      "    * someNode",
      "///",
    ].join("\n");

    test("section keywords are scoped", async () => {
      for (const keyword of ["Key", "Inputs", "Description", "Text", "Pre"]) {
        assert.strictEqual(
          await scopeOf(docstring, keyword),
          "keyword.other.simpledoc.macaulay2",
          `${keyword} should be a SimpleDoc keyword`,
        );
      }
    });

    // An unmatched @ runs to the end of the section rather than stopping at the
    // line, which looks wrong until you try it: SimpleDoc itself rejects an
    // unbalanced @, so there is no valid document that renders badly because of
    // it.  Checked against the interpreter, which errors out of
    // SimpleDoc.m2 rather than treating the text as prose.
    test("an @...@ span embeds Macaulay2", async () => {
      assert.strictEqual(
        await scopeOf(docstring, "TO"),
        "entity.name.type.macaulay2",
      );
    });

    test("escaped @ inside a string is valid only in an embedded expression", async () => {
      const source = [
        "doc ///",
        "  Description",
        "    Text",
        String.raw`      @"coder\@example.com"@`,
        "///",
      ].join("\n");

      assert.strictEqual(
        await scopeOf(source, "\\@"),
        "constant.character.escape.simpledoc.macaulay2",
      );
      assert.strictEqual(
        await scopeOf(String.raw`s = "coder\@example.com"`, "\\@"),
        "invalid.illegal.unrecognized-escape.macaulay2",
      );
    });

    test("Example bodies are Macaulay2 code", async () => {
      assert.strictEqual(
        await scopeOf(docstring, "QQ"),
        "entity.name.type.macaulay2",
      );
    });

    test("only a whole-line double dash is a comment", async () => {
      // SimpleDoc deletes lines matching ^[[:space:]]*-- and only those, so a
      // trailing "-- ..." in prose is literal text.
      assert.strictEqual(
        await scopeOf(docstring, "-- but this whole line is a comment"),
        "comment.line.double-dash.macaulay2",
      );

      const tokens = await tokenize(docstring);
      const prose = tokens.find(([text]) =>
        text.includes("this dash is prose"),
      );
      assert.ok(prose, "expected the prose tail to be tokenized");
      assert.strictEqual(prose[1], "meta.documentation.simpledoc.macaulay2");
    });

    test("item heads split into name, separator and type", async () => {
      assert.strictEqual(
        await scopeOf(docstring, "n"),
        "variable.parameter.simpledoc.macaulay2",
      );
      assert.strictEqual(
        await scopeOf(docstring, "ZZ"),
        "entity.name.type.macaulay2",
      );
      assert.strictEqual(
        await scopeOf(docstring, "-- number of rows"),
        "comment.line.double-dash.macaulay2",
      );
    });

    test("verbatim sections do not treat @...@ as code", async () => {
      const tokens = await tokenize(docstring);
      const verbatim = tokens.find(([text]) => text.includes("raw @not code@"));
      assert.ok(verbatim, "expected the Pre body to be one raw token");
      assert.strictEqual(verbatim[1], "meta.documentation.simpledoc.macaulay2");
    });

    test("menu entry prefixes are scoped", async () => {
      assert.strictEqual(
        await scopeOf(docstring, "*"),
        "punctuation.definition.list.simpledoc.macaulay2",
      );
    });

    test("menu entry prefixes are scoped with extra spaces before a key", async () => {
      for (const prefix of ["*", ">"]) {
        const source = `doc ///\n  Subnodes\n    ${prefix}  matrix\n///`;
        assert.strictEqual(
          await scopeOf(source, prefix),
          "punctuation.definition.list.simpledoc.macaulay2",
        );
        assert.strictEqual(
          await scopeOf(source, "matrix"),
          "support.function.macaulay2",
        );
      }
    });
  });
});
