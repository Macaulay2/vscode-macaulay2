import Prism from "prismjs";
import macaulay2 from "prismjs-macaulay2";

Prism.manual = true; // The REPL renders every highlighted fragment itself.
macaulay2(Prism);

// These are the multi-character operators from the Macaulay2 grammar. Match
// longer operators first so, for example, //= becomes one token.
const compoundOperators = String.raw`
  <==>= ===>= ..<= <=== <==> ===> ==>= @@?= ^**= **= ++= ..= //=
  <<= >>= <== =!= === ==> ??= @@= \\= ^<= ^>= ^^= _<= _>= |-= |_= ||=
  (*) ..< @@? ^** != #? ** ++ -> .. .? // << <= == => >= >> ?? @@
  \\ ^! ^* ^< ^> ^^ ^~ _! _* _< _> _~ |- |_ || %= &= *= += -= /=
  := <- @= \= ^= _= |= ~= ·= ⊠= ⧢=
`
  .trim()
  .split(/\s+/)
  .sort((a, b) => b.length - a.length)
  .map((operator) => operator.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

const operator = new RegExp(
  `${compoundOperators.join("|")}|[!#%&*+./:<=>?@\\\\^_|~·←→⇒≠≤≥≪≫⊕⊗⊠⊢⧢∧∨-]`,
  "u",
);

const grammar = Prism.languages.insertBefore("macaulay2", "string", {
  string: [
    { pattern: /"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)/, greedy: true },
    {
      // Even slash runs remain part of the string. Odd runs close it. A
      // submitted line may end before the closing delimiter arrives.
      pattern:
        /\/{3}(?:[^/]|\/(?!\/)|\/{2}(?:\/{2})*(?!\/))*(?:\/{3}(?:\/{2})*(?!\/)|$)/,
      greedy: true,
    },
  ],
  number: {
    // Keep the dots in 1..5 together as a range operator.
    pattern:
      /(?<![\p{L}\p{N}'$])0(?:[xX][\da-fA-F]+|[oO][0-7]+|[bB][01]+)|(?:(?<![\p{L}\p{N}'$])\d+(?:\.(?!\.)\d*)?|(?<!\.)\.\d+)(?:p\d+)?(?:[eE][+-]?\d+)?/u,
    alias: "constant",
  },
  operator,
});

export function highlightMacaulay2(
  text: string,
  owner: Document,
  markers: readonly { offset: number; node: Node }[] = [],
): DocumentFragment {
  const fragment = owner.createDocumentFragment();
  let offset = 0;
  let markerIndex = 0;

  function appendText(parent: Node, value: string) {
    const start = offset;
    const end = start + value.length;
    while (markerIndex < markers.length && markers[markerIndex].offset < end) {
      const marker = markers[markerIndex++];
      if (offset < marker.offset) {
        parent.appendChild(
          owner.createTextNode(
            value.slice(offset - start, marker.offset - start),
          ),
        );
      }
      parent.appendChild(marker.node);
      offset = marker.offset;
    }
    if (offset < end) {
      parent.appendChild(owner.createTextNode(value.slice(offset - start)));
    }
    offset = end;
  }

  function appendTokens(parent: Node, tokens: (string | Prism.Token)[]) {
    for (const token of tokens) {
      while (markers[markerIndex]?.offset === offset) {
        parent.appendChild(markers[markerIndex++].node);
      }
      if (typeof token === "string") {
        appendText(parent, token);
        continue;
      }

      const span = owner.createElement("span");
      span.classList.add("token", token.type);
      if (token.alias) {
        const aliases = Array.isArray(token.alias)
          ? token.alias
          : [token.alias];
        span.classList.add(...aliases);
      }
      const children = Array.isArray(token.content)
        ? token.content
        : [token.content];
      appendTokens(span, children);
      parent.appendChild(span);
    }
  }

  // Prism.highlight normalizes nonbreaking spaces when producing HTML. The
  // REPL reads the rendered text back when the user recalls a past command.
  appendTokens(fragment, Prism.tokenize(text, grammar));
  while (markers[markerIndex]?.offset === offset) {
    fragment.appendChild(markers[markerIndex++].node);
  }
  return fragment;
}
