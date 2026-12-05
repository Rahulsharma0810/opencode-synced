#!/usr/bin/env node
// Settings menu for opencode-synced: a small local web page with checkboxes for every
// sync option, an overrides editor, and Status / Pull / Push buttons.
//   node sync-settings-ui.mjs [--port 4877] [--open]
// Binds to 127.0.0.1 only. Mutations require the per-run token embedded in the page.
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { createSyncService } from '../dist/sync/service.js';
import { createNodeShell } from '../dist/shell-node.js';
import { executeSyncCommand } from '../dist/shared.js';
import { resolveSyncLocations } from '../dist/sync/paths.js';
import {
  readSettingsDocument,
  writeSetting,
  readOverrides,
  writeOverrides,
  redactOverrides,
} from '../dist/sync/settings-commands.js';

const argv = process.argv.slice(2);
const port = Number(argv[argv.indexOf('--port') + 1]) || 4877;
const token = crypto.randomBytes(16).toString('hex');
const locations = resolveSyncLocations();
const noop = async () => ({});
const service = createSyncService({
  $: createNodeShell(),
  directory: process.cwd(),
  worktree: process.cwd(),
  client: { app: { log: noop }, tui: { showToast: noop } },
});

const page = () => `<!doctype html><meta charset=utf-8><title>opencode-synced settings</title>
<style>
 body{font:15px system-ui;max-width:760px;margin:2rem auto;padding:0 1rem;color:#222}
 h1{font-size:1.3rem} h2{font-size:1rem;margin:1.4rem 0 .3rem;border-bottom:1px solid #ddd}
 label{display:flex;gap:.6rem;align-items:flex-start;padding:.3rem 0}
 small{color:#666;display:block} textarea{width:100%;height:12rem;font:13px ui-monospace,monospace}
 button{padding:.4rem .9rem;margin:.2rem .3rem .2rem 0} pre{background:#f4f4f4;padding:.6rem;white-space:pre-wrap}
 .warn{color:#b45309} input[type=number]{width:6rem}
</style>
<h1>opencode-synced settings</h1>
<p><small>Config: ${locations.syncConfigPath}<br>Overrides: ${locations.overridesPath}</small></p>
<div id=settings></div>
<h2>Machine-local overrides (never synced)</h2>
<small>Secret-looking values are shown as *** and kept when unchanged. Edit as JSON; saved merge-style.</small>
<textarea id=ov spellcheck=false></textarea><br><button onclick=saveOv()>Save overrides</button>
<h2>Sync</h2>
<button onclick="run('status')">Status</button><button onclick="run('pull',true)">Pull (dry run)</button>
<button onclick="run('pull')">Pull</button><button onclick="run('push',true)">Push (dry run)</button>
<button onclick="run('push')">Push</button>
<h2>Secrets</h2><small>Scan checks the files a push would copy plus the sync repo for secret values and token patterns. Infisical status lists rendered secret names, never values.</small><br>
<button onclick="run('scan')">Scan for secrets</button><button onclick="run('infisical-status')">Infisical status</button><button onclick="run('infisical-status',true)">Infisical status (online check)</button>
<pre id=out>Restart opencode after changing settings.</pre>
<script>
const T=${JSON.stringify(token)};
const api=(p,b)=>fetch(p,{method:b?'POST':'GET',headers:{'x-token':T,'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(r=>r.json());
async function load(){
 const {states,warnings}=await api('/api/settings'); let g='',h='';
 for(const s of states){ if(s.group!==g){g=s.group;h+='<h2>'+g+'</h2>'}
  h+='<label><input type='+(s.type==='boolean'?'checkbox':'number')+' data-k="'+s.key+'" '+(s.type==='boolean'?(s.value?'checked':''):'value="'+s.value+'"')+'><span>'+s.label+'<small>'+s.description+'</small></span></label>'}
 h+=warnings.map(w=>'<p class=warn>'+w+'</p>').join('');
 document.getElementById('settings').innerHTML=h;
 document.querySelectorAll('[data-k]').forEach(e=>e.onchange=async()=>{
  const r=await api('/api/setting',{key:e.dataset.k,value:e.type==='checkbox'?e.checked:e.value});
  out(r.error||'Saved '+e.dataset.k+'. Restart opencode to apply.'); load()});
 document.getElementById('ov').value=(await api('/api/overrides')).content;
}
const out=t=>document.getElementById('out').textContent=t;
async function saveOv(){const r=await api('/api/overrides',{content:document.getElementById('ov').value});out(r.error||'Overrides saved.');load()}
async function run(c,d){out('Running '+c+'...');out((await api('/api/run',{command:c,dryRun:d})).result)}
load();
</script>`;

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data ? JSON.parse(data) : {}));
  });

// Overrides are shown redacted; restore any "***" the user left untouched before saving.
function restoreRedacted(edited, original) {
  const stars = /"\*\*\*"/;
  if (!stars.test(edited)) return edited;
  const origValues = [
    ...original.matchAll(/("(?:authorization|[\w-]*(?:secret|token|key|password)[\w-]*)"\s*:\s*)("[^"]*")/gi),
  ];
  let i = 0;
  return edited.replace(
    /("(?:authorization|[\w-]*(?:secret|token|key|password)[\w-]*)"\s*:\s*)"\*\*\*"/gi,
    (m, k) => {
      const hit = origValues.find((o, idx) => idx >= i && o[1].toLowerCase() === k.toLowerCase());
      if (!hit) return m;
      i = origValues.indexOf(hit) + 1;
      return k + hit[2];
    }
  );
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url === '/' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(page());
    }
    if (req.headers['x-token'] !== token) return json(res, 403, { error: 'forbidden' });
    if (req.url === '/api/settings') return json(res, 200, await readSettingsDocument(locations));
    if (req.url === '/api/setting') {
      const { key, value } = await readBody(req);
      try {
        await writeSetting(locations, key, value);
        return json(res, 200, { ok: true });
      } catch (e) {
        return json(res, 200, { error: String(e.message ?? e) });
      }
    }
    if (req.url === '/api/overrides' && req.method === 'GET') {
      return json(res, 200, { content: redactOverrides(await readOverrides(locations)) });
    }
    if (req.url === '/api/overrides') {
      const { content } = await readBody(req);
      try {
        const original = await readOverrides(locations);
        await writeOverrides(locations, restoreRedacted(content, original));
        return json(res, 200, { ok: true });
      } catch (e) {
        return json(res, 200, { error: `Not saved: ${e.message ?? e}` });
      }
    }
    if (req.url === '/api/run') {
      const { command, dryRun } = await readBody(req);
      if (!['status', 'pull', 'push', 'scan', 'infisical-status'].includes(command)) return json(res, 400, { error: 'bad command' });
      return json(res, 200, { result: await executeSyncCommand(service, { command, dryRun: dryRun || undefined }) });
    }
    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 500, { error: String(e.message ?? e) });
  }
});

server.listen(port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${port}/`;
  console.log(`opencode-synced settings: ${url}  (Ctrl+C to stop)`);
  if (argv.includes('--open')) execFile('open', [url]);
});
