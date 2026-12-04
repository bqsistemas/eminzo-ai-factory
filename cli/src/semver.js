// The engine version ranges a repository may pin in factory/config.json `engine`. Zero dependencies.
// Accepted forms: 1.2.3, 1.2.x (or 1.2.*), 1.x (or 1.x.x), ^1.2.3, ~1.2.3, >=1.2.3 and >=1.2.3 <2.0.0.

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const NUM = '(0|[1-9]\\d*)';

/** [major, minor, patch] or null. Pre-release and build tags are not supported. */
export function parseVersion(text) {
  const m = VERSION.exec(typeof text === 'string' ? text.trim() : '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

const compare = (a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);

/** A predicate over a parsed version, or null when `text` is not an accepted range. */
export function parseRange(text) {
  if (typeof text !== 'string') return null;
  const range = text.trim();
  let m;
  if ((m = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}$`).exec(range))) {
    const want = parseVersion(range);
    return (v) => compare(v, want) === 0;
  }
  if ((m = new RegExp(`^${NUM}\\.${NUM}\\.[x*]$`).exec(range))) {
    const [major, minor] = [Number(m[1]), Number(m[2])];
    return (v) => v[0] === major && v[1] === minor;
  }
  if ((m = new RegExp(`^${NUM}\\.[x*](?:\\.[x*])?$`).exec(range))) {
    const major = Number(m[1]);
    return (v) => v[0] === major;
  }
  if ((m = new RegExp(`^\\^(${NUM}\\.${NUM}\\.${NUM})$`).exec(range))) {
    const low = parseVersion(m[1]);
    if (low[0] > 0) return (v) => v[0] === low[0] && compare(v, low) >= 0;
    if (low[1] > 0) return (v) => v[0] === 0 && v[1] === low[1] && compare(v, low) >= 0;
    return (v) => compare(v, low) === 0; // npm: ^0.0.z is exactly 0.0.z
  }
  if ((m = new RegExp(`^~(${NUM}\\.${NUM}\\.${NUM})$`).exec(range))) {
    const low = parseVersion(m[1]);
    return (v) => v[0] === low[0] && v[1] === low[1] && compare(v, low) >= 0;
  }
  if ((m = new RegExp(`^>=\\s*(${NUM}\\.${NUM}\\.${NUM})(?:\\s+<\\s*(${NUM}\\.${NUM}\\.${NUM}))?$`).exec(range))) {
    const low = parseVersion(m[1]);
    const high = m[5] ? parseVersion(m[5]) : null;
    return (v) => compare(v, low) >= 0 && (!high || compare(v, high) < 0);
  }
  return null;
}

/** True when `version` is in `range`. Throws when the range (or the version) is not one this CLI accepts. */
export function satisfies(version, range) {
  const v = parseVersion(version);
  if (!v) throw new Error(`not a version: ${JSON.stringify(version)}`);
  const test = parseRange(range);
  if (!test) throw new Error(`not a supported range: ${JSON.stringify(range)} (use 1.2.3, 1.2.x, 1.x, ^1.2.3, ~1.2.3 or >=1.2.3 <2.0.0)`);
  return test(v);
}

/** The range `eminzo enable` pins for a version: its minor, e.g. 0.4.x. */
export const minorRange = (version) => {
  const v = parseVersion(version);
  if (!v) throw new Error(`not a version: ${JSON.stringify(version)}`);
  return `${v[0]}.${v[1]}.x`;
};

/** [low, high) of a range: `high` is the first version above it, or null when nothing is above. Null when `text` is not a supported range. */
function rangeBounds(text) {
  if (!parseRange(text)) return null;
  const range = text.trim();
  const ver = (re) => parseVersion(re.exec(range)[1]);
  let m;
  if (new RegExp(`^${NUM}\\.${NUM}\\.${NUM}$`).test(range)) {
    const v = parseVersion(range);
    return [v, [v[0], v[1], v[2] + 1]];
  }
  if ((m = new RegExp(`^${NUM}\\.${NUM}\\.[x*]$`).exec(range))) return [[+m[1], +m[2], 0], [+m[1], +m[2] + 1, 0]];
  if ((m = new RegExp(`^${NUM}\\.[x*](?:\\.[x*])?$`).exec(range))) return [[+m[1], 0, 0], [+m[1] + 1, 0, 0]];
  if (range.startsWith('^')) {
    const low = ver(new RegExp(`^\\^(.*)$`));
    if (low[0] > 0) return [low, [low[0] + 1, 0, 0]];
    if (low[1] > 0) return [low, [0, low[1] + 1, 0]];
    return [low, [0, 0, low[2] + 1]];
  }
  if (range.startsWith('~')) {
    const low = ver(new RegExp(`^~(.*)$`));
    return [low, [low[0], low[1] + 1, 0]];
  }
  m = new RegExp(`^>=\\s*(${NUM}\\.${NUM}\\.${NUM})(?:\\s+<\\s*(${NUM}\\.${NUM}\\.${NUM}))?$`).exec(range);
  return [parseVersion(m[1]), m[5] ? parseVersion(m[5]) : null];
}

/**
 * Where `version` stands against `range`: 'repository-behind' (above every version the range accepts: the repository
 * should move forward), 'cli-behind' (below it: the installed CLI is older) or 'other' (it matches, or either is not valid).
 */
export function rangeDirection(version, range) {
  const v = parseVersion(version);
  const bounds = v ? rangeBounds(range) : null;
  if (!bounds) return 'other';
  const [low, high] = bounds;
  if (compare(v, low) < 0) return 'cli-behind';
  if (high && compare(v, high) >= 0) return 'repository-behind';
  return 'other';
}

/** The range to suggest for an installed version, in the style repositories use: 0.3.x, or 1.x from major 1. Null when `version` is not one. */
export function suggestedRange(version) {
  const v = parseVersion(version);
  if (!v) return null;
  return v[0] === 0 ? `0.${v[1]}.x` : `${v[0]}.x`;
}

/** The oldest Node.js the engine runs on: `node:sqlite` (the local job index) needs 22.13. */
export const MIN_NODE = '22.13.0';

/** [major, minor, patch] from a Node version: a leading `v`, a `-prerelease` or `+build` tail and a missing patch are tolerated. */
function parseNodeVersion(text) {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$/.exec(typeof text === 'string' ? text.trim() : '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

/** True when `version` (default: this Node) is MIN_NODE or newer, comparing major, minor and patch (a prerelease tag is ignored). */
export function nodeSupported(version = process.versions.node) {
  const v = parseNodeVersion(version);
  return v !== null && compare(v, parseVersion(MIN_NODE)) >= 0;
}
