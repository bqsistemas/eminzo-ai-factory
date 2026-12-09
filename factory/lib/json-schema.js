// A small JSON Schema (draft-07) validator without dependencies, for the schemas the engine pins (see contracts/).
// It supports a fixed list of keywords and REFUSES any other: `checkSchema` throws on the first keyword it does not
// know, so nothing is ever silently left unchecked. Pure: no network, no files.
// Errors are `{ path, keyword }`: `path` is a JSON Pointer to the value that failed; the value itself is never included.

/** Keywords that validate something. */
const VALIDATING = new Set([
  'type', 'const', 'enum', 'properties', 'required', 'additionalProperties', 'patternProperties', 'maxProperties',
  'items', 'minItems', 'maxItems', 'uniqueItems', 'minLength', 'maxLength', 'pattern', 'format', 'minimum', 'maximum',
  'allOf', 'anyOf', 'not', 'if', 'then', 'else',
]);
/** Annotations: accepted, validate nothing. */
const ANNOTATIONS = new Set(['$schema', '$id', '$comment', 'title', 'description', 'default', 'examples']);
const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);

const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt]([01]\d|2[0-3]):([0-5]\d):([0-5]\d|60)(\.\d+)?([Zz]|[+-]([01]\d|2[0-3]):[0-5]\d)$/;
const UUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
const FORMATS = {
  'date-time': (s) => {
    const m = DATE_TIME.exec(s);
    if (!m) return false;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
  },
  uuid: (s) => UUID.test(s),
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const pointer = (base, key) => `${base}/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;

const patterns = new Map();
function regexOf(source) {
  let re = patterns.get(source);
  if (!re) {
    re = new RegExp(source, 'u');
    patterns.set(source, re);
  }
  return re;
}

/**
 * Walks the whole schema and throws an Error naming the first unknown keyword (or unknown `format`, or a malformed
 * keyword value) and where it is. Returns the schema when it is usable.
 */
export function checkSchema(schema) {
  walk(schema, '#');
  return schema;
}

function walk(node, where) {
  if (typeof node === 'boolean') return;
  if (!isObject(node)) throw new Error(`schema: ${where}: a schema must be an object or a boolean`);
  for (const key of Object.keys(node)) {
    if (!VALIDATING.has(key) && !ANNOTATIONS.has(key)) throw new Error(`schema: ${where}: unsupported keyword ${key}`);
  }
  const at = (key) => `${where}/${key}`;
  if (node.type !== undefined) {
    const list = Array.isArray(node.type) ? node.type : [node.type];
    if (!list.length || list.some((t) => !TYPES.has(t))) throw new Error(`schema: ${at('type')}: unsupported type`);
  }
  if (node.format !== undefined && !Object.hasOwn(FORMATS, node.format)) throw new Error(`schema: ${at('format')}: unsupported format ${JSON.stringify(node.format)}`);
  if (node.enum !== undefined && !Array.isArray(node.enum)) throw new Error(`schema: ${at('enum')}: must be an array`);
  if (node.required !== undefined && (!Array.isArray(node.required) || node.required.some((k) => typeof k !== 'string'))) throw new Error(`schema: ${at('required')}: must be a list of names`);
  for (const key of ['maxProperties', 'minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum']) {
    if (node[key] !== undefined && typeof node[key] !== 'number') throw new Error(`schema: ${at(key)}: must be a number`);
  }
  if (node.pattern !== undefined) {
    try { regexOf(node.pattern); } catch { throw new Error(`schema: ${at('pattern')}: not a valid pattern`); }
  }
  for (const [key, sub] of Object.entries(node.properties ?? {})) walk(sub, `${at('properties')}/${key}`);
  for (const [source, sub] of Object.entries(node.patternProperties ?? {})) {
    try { regexOf(source); } catch { throw new Error(`schema: ${at('patternProperties')}: ${JSON.stringify(source)} is not a valid pattern`); }
    walk(sub, `${at('patternProperties')}/${source}`);
  }
  if (node.additionalProperties !== undefined) walk(node.additionalProperties, at('additionalProperties'));
  if (node.items !== undefined) {
    if (Array.isArray(node.items)) throw new Error(`schema: ${at('items')}: a list of schemas is not supported`);
    walk(node.items, at('items'));
  }
  for (const key of ['allOf', 'anyOf']) {
    if (node[key] === undefined) continue;
    if (!Array.isArray(node[key]) || !node[key].length) throw new Error(`schema: ${at(key)}: must be a non-empty list`);
    node[key].forEach((sub, i) => walk(sub, `${at(key)}/${i}`));
  }
  for (const key of ['not', 'if', 'then', 'else']) if (node[key] !== undefined) walk(node[key], at(key));
}

function equal(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]));
  }
  return false;
}

function typeOf(value) {
  if (value === null) return ['null'];
  if (Array.isArray(value)) return ['array'];
  if (typeof value === 'number') return Number.isFinite(value) ? (Number.isInteger(value) ? ['integer', 'number'] : ['number']) : [];
  return [typeof value];
}

/** Every error of `value` against `node` (already checked with checkSchema). */
function check(node, value, path, errors) {
  if (node === true) return;
  if (node === false) { errors.push({ path, keyword: 'false schema' }); return; }
  const fail = (keyword, at = path) => errors.push({ path: at, keyword });

  if (node.type !== undefined) {
    const wanted = Array.isArray(node.type) ? node.type : [node.type];
    if (!typeOf(value).some((t) => wanted.includes(t))) fail('type');
  }
  if (node.const !== undefined && !equal(node.const, value)) fail('const');
  if (node.enum !== undefined && !node.enum.some((v) => equal(v, value))) fail('enum');

  if (typeof value === 'string') {
    const length = [...value].length;
    if (node.minLength !== undefined && length < node.minLength) fail('minLength');
    if (node.maxLength !== undefined && length > node.maxLength) fail('maxLength');
    if (node.pattern !== undefined && !regexOf(node.pattern).test(value)) fail('pattern');
    if (node.format !== undefined && !FORMATS[node.format](value)) fail('format');
  }
  if (typeof value === 'number') {
    if (node.minimum !== undefined && value < node.minimum) fail('minimum');
    if (node.maximum !== undefined && value > node.maximum) fail('maximum');
  }
  if (Array.isArray(value)) {
    if (node.minItems !== undefined && value.length < node.minItems) fail('minItems');
    if (node.maxItems !== undefined && value.length > node.maxItems) fail('maxItems');
    if (node.uniqueItems === true && value.some((v, i) => value.findIndex((w) => equal(v, w)) !== i)) fail('uniqueItems');
    if (node.items !== undefined) value.forEach((item, i) => check(node.items, item, pointer(path, i), errors));
  }
  if (isObject(value)) {
    const keys = Object.keys(value);
    if (node.maxProperties !== undefined && keys.length > node.maxProperties) fail('maxProperties');
    for (const key of node.required ?? []) if (!Object.hasOwn(value, key)) fail('required', pointer(path, key));
    const patterns = Object.keys(node.patternProperties ?? {});
    for (const key of keys) {
      const at = pointer(path, key);
      let known = false;
      if (node.properties && Object.hasOwn(node.properties, key)) {
        known = true;
        check(node.properties[key], value[key], at, errors);
      }
      for (const source of patterns) {
        if (!regexOf(source).test(key)) continue;
        known = true;
        check(node.patternProperties[source], value[key], at, errors);
      }
      if (!known && node.additionalProperties !== undefined) {
        if (node.additionalProperties === false) fail('additionalProperties', at);
        else check(node.additionalProperties, value[key], at, errors);
      }
    }
  }

  for (const sub of node.allOf ?? []) check(sub, value, path, errors);
  if (node.anyOf !== undefined && !node.anyOf.some((sub) => matches(sub, value))) fail('anyOf');
  if (node.not !== undefined && matches(node.not, value)) fail('not');
  if (node.if !== undefined) {
    const branch = matches(node.if, value) ? node.then : node.else;
    if (branch !== undefined) check(branch, value, path, errors);
  }
}

function matches(node, value) {
  const errors = [];
  check(node, value, '', errors);
  return errors.length === 0;
}

/**
 * The errors of `value` against `schema` as `[{ path, keyword }]` (`path` a JSON Pointer such as `/repos/0/branch`),
 * or `[]` when it is valid. The value never appears in an error. Run `checkSchema` on the schema first.
 */
export function validate(schema, value) {
  const errors = [];
  check(schema, value, '', errors);
  return errors;
}
