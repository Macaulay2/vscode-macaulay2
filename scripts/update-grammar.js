const fs = require("node:fs");
const path = require("node:path");
const { patchTextMateGrammars } = require("./patch-textmate-grammars");

const repository = "Macaulay2/language-macaulay2";
const repositoryUrl = `https://github.com/${repository}`;
const masterUrl = `https://api.github.com/repos/${repository}/commits/master`;
const commitPattern = /^[a-f0-9]{40}$/i;
const grammarFiles = [
  ["macaulay2.tmLanguage.json", "source.m2"],
  ["simpledoc.tmLanguage.json", "text.macaulay2.simpledoc"],
];

async function getJson(request, url, headers) {
  try {
    const response = await request(url, {
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (error) {
    throw new Error(`Could not read ${url} (${error.message})`, {
      cause: error,
    });
  }
}

function importedGrammar(grammar, file, scope, commit) {
  if (
    typeof grammar?.name !== "string" ||
    grammar.scopeName !== scope ||
    !Array.isArray(grammar.patterns) ||
    !grammar.repository ||
    typeof grammar.repository !== "object" ||
    Array.isArray(grammar.repository)
  ) {
    throw new Error(`${file} does not contain the expected ${scope} grammar`);
  }

  const result = {
    information_for_contributors: [
      `Imported from ${repositoryUrl}/blob/${commit}/grammars/${file}`,
      "VS Code compatibility adjustments are applied by scripts/patch-textmate-grammars.js.",
      "Run npm run update-grammar to refresh this file.",
    ],
    version: `${repositoryUrl}/commit/${commit}`,
  };
  for (const key of [
    "name",
    "scopeName",
    "comment",
    "injections",
    "patterns",
    "repository",
  ]) {
    if (Object.hasOwn(grammar, key)) result[key] = grammar[key];
  }
  return result;
}

function replaceFiles(root, outputs) {
  const staging = path.join(root, "scripts", ".update-grammar");
  try {
    fs.mkdirSync(staging);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error(
      `A refresh is already running or left staging files in ${staging}`,
      {
        cause: error,
      },
    );
  }

  const replaced = [];
  let keepBackups = false;
  try {
    const changes = [];
    for (const [file, value] of outputs) {
      const destination = path.join(root, file);
      const previous = fs.readFileSync(destination, "utf8");
      const formatted = previous.includes("\r\n")
        ? value.replaceAll("\n", "\r\n")
        : value;
      if (previous === formatted) continue;
      const backup = path.join(staging, `${path.basename(file)}.previous`);
      const pending = path.join(staging, path.basename(file));
      fs.writeFileSync(backup, previous);
      fs.writeFileSync(pending, formatted);
      changes.push({ destination, backup, pending });
    }

    for (const change of changes) {
      fs.renameSync(change.pending, change.destination);
      replaced.push(change);
    }
  } catch (error) {
    const errors = [error];
    for (const { backup, destination } of replaced.reverse()) {
      try {
        fs.renameSync(backup, destination);
      } catch (rollbackError) {
        errors.push(rollbackError);
      }
    }
    if (errors.length > 1) {
      keepBackups = true;
      throw new AggregateError(
        errors,
        `Could not restore the original files. Backups remain in ${staging}`,
      );
    }
    throw error;
  } finally {
    if (!keepBackups) fs.rmSync(staging, { recursive: true });
  }
}

async function updateGrammars(root, commit, request = fetch) {
  if (commit === undefined) {
    const headers = { Accept: "application/vnd.github+json" };
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    const master = await getJson(request, masterUrl, headers);
    commit = master?.sha;
    if (typeof commit !== "string" || !commitPattern.test(commit)) {
      throw new Error("GitHub did not return a full commit SHA for master");
    }
  } else if (!commitPattern.test(commit)) {
    throw new Error("Expected a full 40-character upstream commit SHA");
  }
  commit = commit.toLowerCase();

  const rawUrl = `https://raw.githubusercontent.com/${repository}/${commit}`;
  const [macaulay2, simpleDoc, upstreamPackage] = await Promise.all([
    ...grammarFiles.map(async ([file, scope]) => {
      const grammar = await getJson(request, `${rawUrl}/grammars/${file}`);
      return importedGrammar(grammar, file, scope, commit);
    }),
    getJson(request, `${rawUrl}/package.json`),
  ]);
  if (
    upstreamPackage?.name !== "language-macaulay2" ||
    typeof upstreamPackage.version !== "string" ||
    !upstreamPackage.version.trim()
  ) {
    throw new Error(
      "The upstream package.json does not identify a language-macaulay2 version",
    );
  }
  patchTextMateGrammars(macaulay2, simpleDoc);

  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "cgmanifest.json"), "utf8"),
  );
  const registration = manifest.registrations.find(
    (item) => item.component?.git?.repositoryUrl === repositoryUrl,
  );
  if (!registration)
    throw new Error("The upstream grammar is missing from cgmanifest.json");
  registration.component.git.commitHash = commit;
  registration.version = upstreamPackage.version;

  replaceFiles(root, [
    [
      path.join("syntaxes", grammarFiles[0][0]),
      JSON.stringify(macaulay2, null, "\t"),
    ],
    [
      path.join("syntaxes", grammarFiles[1][0]),
      JSON.stringify(simpleDoc, null, "\t"),
    ],
    ["cgmanifest.json", JSON.stringify(manifest, null, "\t")],
  ]);
  return commit;
}

if (require.main === module) {
  const [commit, ...extraArgs] = process.argv.slice(2);
  if (extraArgs.length > 0) {
    console.error("Usage: npm run update-grammar -- [full-commit-sha]");
    process.exitCode = 1;
  } else {
    updateGrammars(path.join(__dirname, ".."), commit)
      .then((sha) =>
        console.log(`Updated both TextMate grammars from ${repository}@${sha}`),
      )
      .catch((error) => {
        console.error(error.message);
        if (error instanceof AggregateError) console.error(...error.errors);
        process.exitCode = 1;
      });
  }
}

module.exports = { updateGrammars };
