// 코어 대조 검증: ToA, 평균 RSSI, V16 ns-3 계획경로 일치 여부
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as core from '../v17/selfheal-core.js';
const root = new URL('../v17/', import.meta.url);
const read = p => { const b = readFileSync(new URL(p, root)); return (b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b).toString('utf8'); };
const layout = JSON.parse(read('layout_101.json')), config = JSON.parse(read('selfheal_config.json'));
const csvText = read('assets/simulation/101-link-obstacles-thickness-v16.csv');
const m = core.buildModel(layout, config, core.parseObstacleCsv(csvText), layout);
console.log('timing', m.timing);
// RSSI vs V16 precheck
const lines = csvText.split(/\r?\n/).filter(Boolean); const h = lines[0].split(','); const ci = h.indexOf('mean_rx_power_dbm_precheck');
let maxErr = 0; for (const l of lines.slice(1)) { const f = l.split(','); const e = Math.abs(m.rssi(m.indexByAddress.get(f[0]), m.indexByAddress.get(f[1])) - Number(f[ci])); if (e > maxErr) maxErr = e; }
console.log('pairs', lines.length - 1, 'max |RSSI - V16 precheck| dB =', maxErr.toExponential(3));
// planned path vs ns-3
let total = 0, same = 0, noPlan = 0; const diffs = [];
const dir = new URL('assets/simulation/ns3-v16/scenarios/full/reachability/', root);
for (const file of readdirSync(dir)) {
  const data = JSON.parse(readFileSync(new URL(file, dir), 'utf8')); const s = m.indexByAddress.get(data.source.address);
  for (const t of data.targets) { total++; const p = core.planRoute(m, s, m.indexByAddress.get(t.address)); const mine = p ? p.nodes.map(i => m.nodes[i].address).join('>') : ''; const theirs = (t.planned_path || []).join('>');
    if (mine === theirs) same++; else { if (!theirs) noPlan++; if (diffs.length < 5) diffs.push([data.source.address, t.address, mine, theirs]); } }
}
console.log('planned route match', same, '/', total, 'ns3-without-plan', noPlan, diffs);
