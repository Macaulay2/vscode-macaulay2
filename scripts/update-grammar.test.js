const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { updateGrammars } = require("./update-grammar");

const [macaulay2, simpleDoc, manifest] = [
  "syntaxes/macaulay2.tmLanguage.json",
  "syntaxes/simpledoc.tmLanguage.json",
  "cgmanifest.json",
];
const commit = "1234567890abcdef1234567890abcdef12345678";
const rawUrl = `https://raw.githubusercontent.com/Macaulay2/language-macaulay2/${commit}`;
const masterUrl =
  "https://api.github.com/repos/Macaulay2/language-macaulay2/commits/master";
const files = [macaulay2, simpleDoc, manifest];
const root = path.join(__dirname, "..");

function copyOutputs(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "m2-grammar-refresh-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "scripts"));
  fs.mkdirSync(path.join(dir, "syntaxes"));
  for (const file of files)
    fs.copyFileSync(path.join(root, file), path.join(dir, file));
  return dir;
}

function fixture(url) {
  if (url === masterUrl) return new Response(JSON.stringify({ sha: commit }));
  if (url === `${rawUrl}/package.json`) {
    return new Response(
      JSON.stringify({ name: "language-macaulay2", version: "0.2.0" }),
    );
  }
  const grammar = files.find(
    (file) => url === `${rawUrl}/grammars/${path.basename(file)}`,
  );
  assert.ok(grammar, `unexpected fetch ${url}`);
  const source = fs.readFileSync(path.join(root, grammar), "utf8");
  return new Response(source.replaceAll('"source.macaulay2"', '"source.m2"'));
}

test("grammar refresh resolves master once and uses that commit throughout", async (t) => {
  const dir = copyOutputs(t);
  const urls = [];
  await updateGrammars(dir, undefined, async (url) => {
    urls.push(url);
    return fixture(url);
  });

  assert.deepEqual(urls, [
    masterUrl,
    `${rawUrl}/grammars/${path.basename(macaulay2)}`,
    `${rawUrl}/grammars/${path.basename(simpleDoc)}`,
    `${rawUrl}/package.json`,
  ]);
  const contributions = require("../package.json").contributes.grammars;
  for (const file of [macaulay2, simpleDoc]) {
    const source = fs.readFileSync(path.join(dir, file), "utf8");
    const grammar = JSON.parse(source);
    assert.equal(
      grammar.version,
      `https://github.com/Macaulay2/language-macaulay2/commit/${commit}`,
    );
    assert.equal(
      grammar.scopeName,
      contributions.find((contribution) => contribution.path === `./${file}`)
        .scopeName,
    );
    assert.doesNotMatch(source, /"source\.m2"/);
  }
  const {
    registrations: [registration],
  } = JSON.parse(fs.readFileSync(path.join(dir, manifest), "utf8"));
  assert.equal(registration.component.git.commitHash, commit);
  assert.equal(registration.version, "0.2.0");
});

test("a failed SimpleDoc download leaves both grammar files and the manifest unchanged", async (t) => {
  const dir = copyOutputs(t);
  const snapshot = () =>
    files.map((file) => fs.readFileSync(path.join(dir, file), "utf8"));
  const original = snapshot();
  await assert.rejects(
    updateGrammars(dir, commit, async (url) => {
      assert.notEqual(url, masterUrl);
      return url.endsWith("/grammars/simpledoc.tmLanguage.json")
        ? new Response(null, { status: 503 })
        : fixture(url);
    }),
    /simpledoc\.tmLanguage\.json \(HTTP 503\)/,
  );
  assert.deepEqual(snapshot(), original);
  assert.deepEqual(fs.readdirSync(path.join(dir, "scripts")), []);
});
