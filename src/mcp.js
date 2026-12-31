#!/usr/bin/env node
/**
 * MCP server over stdio, so a coding agent can ask before it installs something.
 *
 * Protocol: JSON-RPC 2.0, newline-delimited. Three tools: check_package,
 * audit_lockfile and check_many. No dependencies, no HTTP listener, no state.
 *
 * Point an agent at it with:
 *   { "command": "npx", "args": ["-y", "@xdlabs/cascade", "mcp"] }
 */

import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { analyse, validName } from './sources.js';
import { audit, LockfileError } from './audit.js';
import { scorePackage } from './score.js';

const PROTOCOL = '2024-11-05';
const NAME = 'cascade';
const VERSION = '0.3.0';

const TOOLS = [
  {
    name: 'check_package',
    description:
      'Assess the blast radius of an npm package before installing it. Returns exposure, impact, likelihood, confidence, a verdict (proceed, proceed-with-caution, review, avoid), the signals driving it and any open advisories. Call this before adding a dependency.',
    inputSchema: {
      type: 'object',
      properties: {
        package: { type: 'string', description: 'npm package name, optionally scoped (@scope/name)' },
      },
      required: ['package'],
    },
  },
  {
    name: 'audit_lockfile',
    description:
      'Assess every package in a package-lock.json or yarn.lock already on disk, ranked widest exposure first. Use after generating a lockfile, or to review a tree.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'absolute path to a lockfile' },
        min: { type: 'number', description: 'only return packages at or above this exposure' },
        prod: { type: 'boolean', description: 'skip dev dependencies' },
      },
      required: ['path'],
    },
  },
  {
    name: 'check_many',
    description: 'Assess several packages at once and return them sorted by exposure, worst first.',
    inputSchema: {
      type: 'object',
      properties: {
        packages: { type: 'array', items: { type: 'string' }, description: 'package names' },
      },
      required: ['packages'],
    },
  },
];

/** Trim a report to what an agent needs to decide, not the whole fact sheet. */
function brief(r) {
  return {
    package: r.target,
    verdict: r.verdict.key,
    exposure: r.exposure,
    impact: r.impact,
    likelihood: r.likelihood,
    confidence: r.confidence,
    band: r.band.key,
    reasons: r.drivers.map((d) => d.note),
    advisories: r.advisories.slice(0, 5).map((a) => ({ severity: a.severity, id: a.id, summary: a.summary })),
    ...(r.confidence < 80 ? { caveat: `confidence ${r.confidence}%; treat exposure as a floor` } : {}),
  };
}

const text = (payload) => ({ content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }] });
const fail = (message) => ({ content: [{ type: 'text', text: message }], isError: true });

async function callTool(name, args = {}) {
  if (name === 'check_package') {
    if (!validName(args.package)) return fail(`Not a valid npm package name: ${args.package}`);
    return text(brief(await analyse(args.package)));
  }

  if (name === 'check_many') {
    const names = (Array.isArray(args.packages) ? args.packages : []).filter(validName).slice(0, 25);
    if (!names.length) return fail('No valid package names supplied.');
    const reports = await Promise.all(names.map(async (n) => {
      try {
        return brief(await analyse(n));
      } catch (err) {
        return { package: n, error: err.message };
      }
    }));
    reports.sort((a, b) => (b.exposure ?? -1) - (a.exposure ?? -1));
    return text(reports);
  }

  if (name === 'audit_lockfile') {
    const file = String(args.path || '');
    if (!file) return fail('path is required');
    try {
      const content = await readFile(file, 'utf8');
      const report = await audit(content, file.split(/[\\/]/).pop());
      const results = report.results
        .filter((r) => r.exposure >= (Number(args.min) || 0) && (!args.prod || !r.dev))
        .slice(0, 60);
      return text({
        lockfile: report.filename,
        total: report.total,
        mean: report.mean,
        lowConfidence: report.lowConfidence,
        counts: report.counts,
        worst: results.slice(0, 15),
      });
    } catch (err) {
      return fail(err instanceof LockfileError ? err.message : `Cannot read ${file}: ${err.message}`);
    }
  }

  return fail(`Unknown tool: ${name}`);
}

function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function handle(msg) {
  const { id, method, params } = msg;

  if (method === 'initialize') {
    return send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: NAME, version: VERSION },
      },
    });
  }

  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });

  if (method === 'tools/call') {
    try {
      const result = await callTool(params?.name, params?.arguments);
      return send({ jsonrpc: '2.0', id, result });
    } catch (err) {
      return send({ jsonrpc: '2.0', id, result: fail(err.message) });
    }
  }

  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });

  // Notifications carry no id and expect no reply.
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${method}` } });
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  await handle(msg);
});

process.on('uncaughtException', (err) => {
  process.stderr.write(`cascade mcp: ${err.message}\n`);
});

void scorePackage;
void VERSION;