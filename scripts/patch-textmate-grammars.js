const extensionScope = "source.macaulay2";

function adaptScopeIncludes(rule) {
  if (!rule || typeof rule !== "object") return;
  if (typeof rule.include === "string") {
    rule.include = rule.include.replace(/^source\.m2(?=$|#)/, extensionScope);
  }
  Object.values(rule).forEach(adaptScopeIncludes);
}

function patchTextMateGrammars(macaulay2, simpleDoc) {
  const doubleQuotedString = macaulay2.repository?.strings?.patterns?.find(
    (rule) => rule.name === "string.quoted.double.macaulay2",
  );
  const inlineExpression = simpleDoc.repository?.inline?.patterns?.find(
    (rule) => rule.name === "meta.embedded.line.macaulay2",
  );
  const sourceIndex =
    inlineExpression?.patterns?.findIndex(
      (rule) => rule.include === macaulay2.scopeName,
    ) ?? -1;
  if (!Array.isArray(doubleQuotedString?.patterns) || sourceIndex === -1) {
    throw new Error(
      "Could not locate the SimpleDoc inline expression and Macaulay2 string rules",
    );
  }

  const menuMatch = /^[ \t]*([*>] )?([ \t]*\S.*)$/.source;
  const menuEntry = simpleDoc.repository?.["menu-entry"]?.patterns?.find(
    (rule) =>
      rule.match === /^[ \t]*([*>] )?(\S.*)$/.source ||
      rule.match === menuMatch,
  );
  if (!menuEntry) {
    throw new Error("Could not locate the SimpleDoc menu entry rule");
  }

  // SimpleDoc removes the backslash from \@ before evaluating an @...@ expression.
  simpleDoc.repository["inline-string"] = {
    ...doubleQuotedString,
    patterns: [
      {
        name: "constant.character.escape.simpledoc.macaulay2",
        match: /\\@/.source,
      },
      ...doubleQuotedString.patterns,
    ],
  };
  if (
    !inlineExpression.patterns.some((rule) => rule.include === "#inline-string")
  ) {
    inlineExpression.patterns.splice(sourceIndex, 0, {
      include: "#inline-string",
    });
  }

  menuEntry.match = menuMatch;

  // Keep the contributed scope that VS Code themes and grammar injections use.
  macaulay2.scopeName = extensionScope;
  adaptScopeIncludes(macaulay2);
  adaptScopeIncludes(simpleDoc);
}

module.exports = { patchTextMateGrammars };
