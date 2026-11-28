#!/usr/bin/env node
// -----------------------------------------------------------------------------
// Odoo MCP Server (self-contained, zero external dependencies)
//
// Speaks the Model Context Protocol over stdio (newline-delimited JSON-RPC 2.0)
// and talks to Odoo via its JSON-RPC external API (/jsonrpc). No third-party
// npm packages are used — only the Node standard library. This file is meant to
// be read in full and audited.
//
// Security model:
//   * Each configured environment carries a `readonly` flag.
//   * Environments flagged readonly (e.g. production) HARD-REFUSE
//     every write/create/unlink operation in code, regardless of what the Odoo
//     user is technically allowed to do. This is enforced below in `assertWrite`
//     and in the read-method whitelist for the generic `odoo_execute` tool.
//   * Credentials live only in the local config.json (see config.example.json).
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, isAbsolute } from 'node:path';
import https from 'node:https';
import http from 'node:http';
import { URL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Config loading
// ---------------------------------------------------------------------------
const CONFIG_PATH = process.env.ODOO_MCP_CONFIG
  ? (isAbsolute(process.env.ODOO_MCP_CONFIG)
      ? process.env.ODOO_MCP_CONFIG
      : resolve(process.cwd(), process.env.ODOO_MCP_CONFIG))
  : resolve(__dirname, 'config.json');

let CONFIG;
try {
  CONFIG = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
} catch (err) {
  process.stderr.write(`[odoo-mcp] Konnte Config nicht laden (${CONFIG_PATH}): ${err.message}\n`);
  process.exit(1);
}

const ENVIRONMENTS = CONFIG.environments || {};
const ENV_NAMES = Object.keys(ENVIRONMENTS);
if (ENV_NAMES.length === 0) {
  process.stderr.write('[odoo-mcp] Keine environments in der Config definiert.\n');
  process.exit(1);
}

// Read-only whitelist for the generic execute tool.
const READ_METHODS = new Set([
  'search', 'read', 'search_read', 'search_count', 'fields_get',
  'name_search', 'name_get', 'read_group', 'default_get', 'check_access_rights',
]);

function getEnv(name) {
  const env = ENVIRONMENTS[name];
  if (!env) {
    throw new Error(`Unbekannte environment "${name}". Verfügbar: ${ENV_NAMES.join(', ')}`);
  }
  return env;
}

function assertWrite(name, env) {
  if (env.readonly) {
    throw new Error(`Umgebung "${name}" ist read-only — Schreiboperationen sind gesperrt.`);
  }
}

// ---------------------------------------------------------------------------
// Odoo JSON-RPC transport
// ---------------------------------------------------------------------------
let rpcId = 1;
const uidCache = new Map(); // env name -> uid

function odooJsonRpc(env, service, method, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      method: 'call',
      params: { service, method, args },
      id: rpcId++,
    });

    let target;
    try {
      target = new URL('/jsonrpc', env.url);
    } catch (e) {
      return rejectPromise(new Error(`Ungültige URL für Umgebung: ${env.url}`));
    }
    const lib = target.protocol === 'http:' ? http : https;
    const req = lib.request(
      target,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
        timeout: 60000,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            return rejectPromise(new Error(`HTTP ${res.statusCode} von ${target.host}`));
          }
          let parsed;
          try {
            parsed = JSON.parse(body);
          } catch (e) {
            return rejectPromise(new Error(`Ungültige JSON-Antwort von Odoo: ${body.slice(0, 300)}`));
          }
          if (parsed.error) {
            const d = parsed.error.data || {};
            rejectPromise(new Error(d.message || parsed.error.message || 'Odoo-Fehler'));
          } else {
            resolvePromise(parsed.result);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung bei Odoo-Anfrage')));
    req.on('error', rejectPromise);
    req.write(payload);
    req.end();
  });
}

async function authenticate(name, env) {
  if (uidCache.has(name)) return uidCache.get(name);
  const secret = env.apiKey || env.password;
  if (!env.db) throw new Error(`Umgebung "${name}": "db" fehlt in der Config.`);
  if (!env.username) throw new Error(`Umgebung "${name}": "username" fehlt in der Config.`);
  if (!secret) throw new Error(`Umgebung "${name}": "apiKey" (oder "password") fehlt in der Config.`);
  const uid = await odooJsonRpc(env, 'common', 'authenticate', [env.db, env.username, secret, {}]);
  if (!uid) throw new Error(`Authentifizierung fehlgeschlagen für "${name}" (uid leer). Login/API-Key prüfen.`);
  uidCache.set(name, uid);
  return uid;
}

async function execKw(name, model, method, args = [], kwargs = {}) {
  const env = getEnv(name);
  const uid = await authenticate(name, env);
  const secret = env.apiKey || env.password;
  return odooJsonRpc(env, 'object', 'execute_kw', [env.db, uid, secret, model, method, args, kwargs]);
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------
const envEnumDesc = `Ziel-Umgebung. Verfügbar: ${ENV_NAMES.join(', ')}.`;

const TOOLS = [
  {
    name: 'odoo_list_environments',
    description: 'Listet die konfigurierten Odoo-Umgebungen mit URL und Schreibrechten (read-only ja/nein).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => ENV_NAMES.map((n) => ({
      name: n,
      url: ENVIRONMENTS[n].url,
      readonly: !!ENVIRONMENTS[n].readonly,
    })),
  },
  {
    name: 'odoo_search_read',
    description: 'Sucht und liest Datensätze eines Odoo-Modells (read). domain ist eine Odoo-Domain-Liste.',
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', enum: ENV_NAMES, description: envEnumDesc },
        model: { type: 'string', description: 'Technischer Modellname, z.B. "res.partner", "sale.order".' },
        domain: { type: 'array', description: 'Odoo-Domain, z.B. [["customer_rank",">",0]]. Default: [].' },
        fields: { type: 'array', items: { type: 'string' }, description: 'Zu ladende Felder. Default: alle.' },
        limit: { type: 'integer', description: 'Max. Anzahl Datensätze. Default 80.' },
        offset: { type: 'integer', description: 'Offset für Paginierung. Default 0.' },
        order: { type: 'string', description: 'Sortierung, z.B. "create_date desc".' },
      },
      required: ['environment', 'model'],
      additionalProperties: false,
    },
    handler: async (a) => execKw(a.environment, a.model, 'search_read', [a.domain || []], {
      fields: a.fields || [],
      limit: a.limit ?? 80,
      offset: a.offset ?? 0,
      ...(a.order ? { order: a.order } : {}),
    }),
  },
  {
    name: 'odoo_read',
    description: 'Liest bestimmte Datensätze anhand ihrer IDs (read).',
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', enum: ENV_NAMES, description: envEnumDesc },
        model: { type: 'string' },
        ids: { type: 'array', items: { type: 'integer' } },
        fields: { type: 'array', items: { type: 'string' } },
      },
      required: ['environment', 'model', 'ids'],
      additionalProperties: false,
    },
    handler: async (a) => execKw(a.environment, a.model, 'read', [a.ids], { fields: a.fields || [] }),
  },
  {
    name: 'odoo_search_count',
    description: 'Zählt Datensätze, die einer Domain entsprechen (read).',
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', enum: ENV_NAMES, description: envEnumDesc },
        model: { type: 'string' },
        domain: { type: 'array' },
      },
      required: ['environment', 'model'],
      additionalProperties: false,
    },
    handler: async (a) => execKw(a.environment, a.model, 'search_count', [a.domain || []]),
  },
  {
    name: 'odoo_fields_get',
    description: 'Liefert die Feld-Metadaten (Typen, Labels, Relationen) eines Modells (read).',
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', enum: ENV_NAMES, description: envEnumDesc },
        model: { type: 'string' },
        attributes: { type: 'array', items: { type: 'string' }, description: 'z.B. ["string","type","help","required"].' },
      },
      required: ['environment', 'model'],
      additionalProperties: false,
    },
    handler: async (a) => execKw(a.environment, a.model, 'fields_get', [], {
      attributes: a.attributes || ['string', 'type', 'help', 'required', 'relation', 'readonly'],
    }),
  },
  {
    name: 'odoo_create',
    description: 'Legt einen neuen Datensatz an (WRITE — auf read-only-Umgebungen gesperrt).',
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', enum: ENV_NAMES, description: envEnumDesc },
        model: { type: 'string' },
        values: { type: 'object', description: 'Feld/Wert-Paare für den neuen Datensatz.' },
      },
      required: ['environment', 'model', 'values'],
      additionalProperties: false,
    },
    handler: async (a) => {
      const env = getEnv(a.environment);
      assertWrite(a.environment, env);
      return execKw(a.environment, a.model, 'create', [a.values]);
    },
  },
  {
    name: 'odoo_write',
    description: 'Aktualisiert bestehende Datensätze anhand ihrer IDs (WRITE — auf read-only-Umgebungen gesperrt).',
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', enum: ENV_NAMES, description: envEnumDesc },
        model: { type: 'string' },
        ids: { type: 'array', items: { type: 'integer' } },
        values: { type: 'object' },
      },
      required: ['environment', 'model', 'ids', 'values'],
      additionalProperties: false,
    },
    handler: async (a) => {
      const env = getEnv(a.environment);
      assertWrite(a.environment, env);
      return execKw(a.environment, a.model, 'write', [a.ids, a.values]);
    },
  },
  {
    name: 'odoo_execute',
    description:
      'Generischer Aufruf einer Modell-Methode via execute_kw. Auf read-only-Umgebungen sind nur Lese-Methoden erlaubt ' +
      `(${[...READ_METHODS].join(', ')}).`,
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', enum: ENV_NAMES, description: envEnumDesc },
        model: { type: 'string' },
        method: { type: 'string' },
        args: { type: 'array', description: 'Positionsargumente. Default [].' },
        kwargs: { type: 'object', description: 'Keyword-Argumente. Default {}.' },
      },
      required: ['environment', 'model', 'method'],
      additionalProperties: false,
    },
    handler: async (a) => {
      const env = getEnv(a.environment);
      if (env.readonly && !READ_METHODS.has(a.method)) {
        throw new Error(
          `Umgebung "${a.environment}" ist read-only — Methode "${a.method}" ist nicht in der Lese-Whitelist.`
        );
      }
      return execKw(a.environment, a.model, a.method, a.args || [], a.kwargs || {});
    },
  },
];

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

// ---------------------------------------------------------------------------
// MCP protocol (stdio, newline-delimited JSON-RPC 2.0)
// ---------------------------------------------------------------------------
const PROTOCOL_VERSION = '2025-06-18';

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleMessage(msg) {
  const { id, method, params } = msg;

  // Notifications (no id) — acknowledge silently.
  if (id === undefined || id === null) {
    return; // e.g. notifications/initialized, notifications/cancelled
  }

  try {
    switch (method) {
      case 'initialize':
        return sendResult(id, {
          protocolVersion: (params && params.protocolVersion) || PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'odoo-mcp', version: '1.0.0' },
        });

      case 'ping':
        return sendResult(id, {});

      case 'tools/list':
        return sendResult(id, {
          tools: TOOLS.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        });

      case 'tools/call': {
        const tool = TOOL_MAP.get(params?.name);
        if (!tool) return sendError(id, -32602, `Unbekanntes Tool: ${params?.name}`);
        try {
          const data = await tool.handler(params.arguments || {});
          return sendResult(id, {
            content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          });
        } catch (err) {
          // Tool-level error: report as tool result with isError so the model sees it.
          return sendResult(id, {
            content: [{ type: 'text', text: `Fehler: ${err.message}` }],
            isError: true,
          });
        }
      }

      default:
        return sendError(id, -32601, `Methode nicht unterstützt: ${method}`);
    }
  } catch (err) {
    sendError(id, -32603, err.message);
  }
}

// ---------------------------------------------------------------------------
// stdin reader (line-delimited)
// ---------------------------------------------------------------------------
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (e) {
      process.stderr.write(`[odoo-mcp] Ungültige JSON-Zeile ignoriert: ${e.message}\n`);
      continue;
    }
    handleMessage(msg);
  }
});
// Beim Schließen von stdin NICHT sofort beenden — noch laufende Odoo-Anfragen
// zuerst abschließen lassen. Node beendet sich von selbst, sobald der Event-Loop
// leer ist (stdin beendet + keine offenen Requests mehr).
process.stdin.on('end', () => {});

process.stderr.write(
  `[odoo-mcp] gestartet. Umgebungen: ${ENV_NAMES.map((n) => `${n}${ENVIRONMENTS[n].readonly ? ' (read-only)' : ''}`).join(', ')}\n`
);
