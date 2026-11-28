// Wiederverwendbarer Batch-Runner für den Odoo-MCP (stdio).
// Spawnt server.mjs, initialisiert die MCP-Session und ruft viele tools nacheinander
// auf. Nützlich für Massen-Writes (Produkte anlegen, stock.quant + action_apply_inventory,
// standard_price setzen), ohne hunderte IDs einzeln im Chat zu transkribieren.
//
// Aufruf:  node mcp_batch.mjs <calls.json>
//   calls.json = [ { "_tag": "label", "name": "odoo_execute", "arguments": { ... } }, ... ]
// Ergebnis:  <calls>.result.json  (Array der Rückgaben, gleiche Reihenfolge)
//
// Tipp: Für echte Batches lieber ein eigenes .mjs schreiben, das die Rückgabe-IDs
// eines Schritts (z. B. create) direkt in den nächsten (action_apply_inventory) einspeist
// — dieses Skript ist die Vorlage/Transport-Schicht dafür (send/call unten kopieren).

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// server.mjs liegt eine Ebene über scripts/; per ODOO_MCP_SERVER überschreibbar.
const SERVER = process.env.ODOO_MCP_SERVER
  || resolve(dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs');
const NODE = process.execPath;

const callsFile = process.argv[2];
if (!callsFile) { console.error('Usage: node mcp_batch.mjs <calls.json>'); process.exit(1); }
const calls = JSON.parse(readFileSync(callsFile, 'utf8'));

const child = spawn(NODE, [SERVER], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = ''; const pending = new Map(); let idc = 100;
child.stdout.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  }
});
const send = (method, params) => new Promise((res) => {
  const id = idc++; pending.set(id, res);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
});
async function call(name, args) {
  const m = await send('tools/call', { name, arguments: args });
  if (m.error) return { error: m.error };
  const t = m.result?.content?.[0]?.text;
  if (m.result?.isError) return { toolError: t };
  try { return { ok: JSON.parse(t) }; } catch { return { ok: t }; }
}

const results = [];
await send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'mcp_batch', version: '1' } });
for (let k = 0; k < calls.length; k++) {
  const c = calls[k];
  const r = await call(c.name, c.arguments);
  results.push(r);
  const tag = c._tag || c.name;
  if (r.error) console.log(`[${k}] ${tag} -> RPC-ERROR: ${r.error.message || JSON.stringify(r.error)}`);
  else if (r.toolError) console.log(`[${k}] ${tag} -> TOOL-ERROR: ${String(r.toolError).slice(0, 200)}`);
  else console.log(`[${k}] ${tag} -> OK: ${String(JSON.stringify(r.ok) ?? 'null').slice(0, 200)}`);
}
writeFileSync(callsFile.replace(/\.json$/, '') + '.result.json', JSON.stringify(results));
child.stdin.end();
process.exit(0);
