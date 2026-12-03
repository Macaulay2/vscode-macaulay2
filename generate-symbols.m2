-- Generate completionProviders.ts and operators.ts from Macaulay2.
-- Run via "npm run update", which also formats both files with prettier.

needsPackage "Style"
needsPackage "JSON"

generateGrammar("src/backend/completionProviders.ts",
    x -> demark(", ", format \ x))

-- Style's symbol lists skip symbolic operators, so use the keywords.
keywords = toString \ select(values Core.Dictionary, k -> instance(k, Keyword))

-- Longest first, which is what lets the formatter match greedily.
spacedOperators = last \ sort apply(
    unique join(select(keywords, s -> match("=", s)), {"->", "<-", "++"}),
    s -> (-#utf8 s, s))

-- replace reads the backslashes in "\=" and "\\=" as escapes.
template = get "src/backend/operators.ts.in"
template = replace("@M2VERSION@", version#"VERSION", template)
template = replace("@M2SPACEDOPS@",
    regexQuote toJSON spacedOperators, template)
printerr("generating src/backend/operators.ts")
"src/backend/operators.ts" << template << close
