/**
 * Lockfile parsing. Pure: takes text, returns entries. No IO, no network.
 * Supports npm v1/v2/v3, and pnpm/yarn classic shapes where they are unambiguous.
 */

export const MAX_ENTRIES = 4000;

export class LockfileError extends Error {}

/** Resolve a hoisted path like "node_modules/a/node_modules/b" to its package name. */
function nameFromPath(key) {
  const marker = 'node_modules/';
  const at = key.lastIndexOf(marker);
  if (at === -1) return null;
  const tail = key.slice(at + marker.length);
  if (!tail) return null;
  const parts = tail.split('/');
  if (tail.startsWith('@')) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
  return parts[0] || null;
}

function push(map, name, version, dev) {
  if (!name || !version || typeof version !== 'string') return;
  if (!/^\d+\.\d+\.\d+/.test(version)) return;
  const existing = map.get(name);
  if (existing) {
    existing.dev = existing.dev && Boolean(dev);
    existing.versions.add(version);
    return;
  }
  map.set(name, { name, versions: new Set([version]), dev: Boolean(dev) });
}

/**
 * Parse lockfile text.
 * @param {string} text
 * @param {string} filename used to pick the shape and to reject unsupported files
 * @returns {{ entries: Array<{name:string,version:string,dev:boolean,versions:string[]}>, total: number, truncated: boolean }}
 */
export function parseLockfile(text, filename = 'package-lock.json') {
  if (typeof text !== 'string' || !text.trim()) throw new LockfileError('Lockfile is empty.');

  const base = String(filename).toLowerCase();
  const isYarn = base.endsWith('yarn.lock');

  if (isYarn) return parseYarn(text);

  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new LockfileError('Lockfile is not valid JSON.');
  }
  if (!doc || typeof doc !== 'object') throw new LockfileError('Lockfile is not an object.');

  const map = new Map();
  const packages = doc.packages;
  const dependencies = doc.dependencies;

  if (packages && typeof packages === 'object') {
    for (const [key, meta] of Object.entries(packages)) {
      if (!key) continue;
      if (!key.includes('node_modules/')) continue;
      if (!meta || typeof meta !== 'object') continue;
      if (meta.link) continue;
      const name = meta.name && typeof meta.name === 'string' ? meta.name : nameFromPath(key);
      push(map, name, meta.version, meta.dev);
    }
  } else if (dependencies && typeof dependencies === 'object') {
    const walk = (deps) => {
      for (const [name, meta] of Object.entries(deps)) {
        if (!meta || typeof meta !== 'object') continue;
        push(map, name, meta.version, meta.dev);
        if (meta.dependencies) walk(meta.dependencies);
      }
    };
    walk(dependencies);
  } else {
    throw new LockfileError('No packages or dependencies found. Is this a package-lock.json?');
  }

  const all = [...map.values()]
    .map((e) => {
      const versions = [...e.versions].sort();
      return { name: e.name, version: versions[versions.length - 1], versions, dev: e.dev };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const entries = all.slice(0, MAX_ENTRIES);
  return { entries, total: all.length, truncated: all.length > entries.length };
}

/** Minimal yarn.lock v1 reader: block keys are `name@range`. */
function parseYarn(text) {
  const map = new Map();
  let devBlock = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line || line.startsWith('#')) continue;
    if (!line.startsWith(' ') && line.endsWith(':')) {
      devBlock = false;
      continue;
    }
    const dev = /^\s+dev:\s*true/.test(line);
    if (dev) devBlock = true;
    const version = /^\s+version:?\s+"?([^"\s]+)"?/.exec(line)?.[1];
    if (!version) continue;
    // The owning key is the nearest preceding unindented block header.
    continue;
  }

  // Second pass: associate headers with the version that follows them.
  const lines = text.split(/\r?\n/);
  let pending = null;
  let pendingDev = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line || line.startsWith('#')) continue;
    if (!line.startsWith(' ')) {
      const header = line.replace(/:$/, '').replace(/^"|"$/g, '');
      const first = header.split(',')[0].trim();
      const at = first.lastIndexOf('@');
      pending = at > 0 ? first.slice(0, at) : null;
      pendingDev = false;
      continue;
    }
    if (/^\s+dev:\s*true/.test(line)) pendingDev = true;
    const version = /^\s+version:?\s+"?([^"\s]+)"?/.exec(line)?.[1];
    if (version && pending) {
      push(map, pending, version, pendingDev);
      pending = null;
    }
  }
  void devBlock;

  if (!map.size) throw new LockfileError('No packages found in yarn.lock.');
  const all = [...map.values()]
    .map((e) => {
      const versions = [...e.versions].sort();
      return { name: e.name, version: versions[versions.length - 1], versions, dev: e.dev };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const entries = all.slice(0, MAX_ENTRIES);
  return { entries, total: all.length, truncated: all.length > entries.length };
}