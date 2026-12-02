// What counts as documentation: the paths whose change cannot break a build or a test run. The gate skips a repository's
// checks when every path its branch changes is documentation (gate.js), and selfcheck does not ask for a `test` criterion
// for a branch that changes nothing else (selfcheck.js).
//
// The default is .md, .rst and .adoc in three places only, on purpose:
//   - the repository root (README.md, CONTRIBUTING.md, ...);
//   - anything under docs/;
//   - a README at any depth.
// Markdown elsewhere is often an input of the program: prompts, skills and agent files (.claude/**, SKILL.md), testdata and fixtures,
// files that code embeds (Go //go:embed, Rust include_str!), templates, and site content (Hugo content/**). A repository whose docs
// live somewhere else lists them in `checks.docs_paths`.
//   - .txt is not documentation (requirements.txt is a dependency list), and neither is .mdx (it compiles as code);
//   - config of any kind (package.json, tsconfig, YAML, CI files) can break a build, so it is never a default.
// A symlink is never documentation: it can point at code (the gate checks the mode, see gate.js).
// `checks.docs_paths` of factory/config.json is an array of globs (`*`, `**`, `?`, as in diff.js) that REPLACES the default.
// `[]` turns the classification off. A value that is not an array of non-empty strings also turns it off: a mistake in the
// config must never make the engine skip more than the team asked for.
// A repository whose tests read some of its own markdown (prompts, templates, docs checked by a test) lists only the
// files that no test reads, or `[]`.
import { globRegex } from './diff.js';

export const DEFAULT_DOCS_PATHS = Object.freeze(['*.md', '*.rst', '*.adoc', 'docs/**/*.md', 'docs/**/*.rst', 'docs/**/*.adoc', '**/README.md', '**/README.rst', '**/README.adoc']);

/** The globs in force: the default when `checks.docs_paths` is unset, else the configured list (`[]` when it is malformed). */
export function docsGlobs(config) {
  const value = config?.checks?.docs_paths;
  if (value === undefined) return [...DEFAULT_DOCS_PATHS];
  return Array.isArray(value) && value.every((g) => typeof g === 'string' && g.trim() !== '') ? [...value] : [];
}

const matcher = (config) => {
  const res = docsGlobs(config).map((g) => globRegex(g.replace(/^\.\//, ''), 'i'));
  return (path) => res.some((re) => re.test(path));
};

/** True when the repo-relative `path` is documentation under `config`. */
export const isDocsPath = (path, config) => matcher(config)(String(path));

/** True when `paths` is not empty and every one is documentation: an empty diff is never "only documentation". */
export function docsOnly(paths, config) {
  const is = matcher(config);
  return Array.isArray(paths) && paths.length > 0 && paths.every((p) => is(String(p)));
}
