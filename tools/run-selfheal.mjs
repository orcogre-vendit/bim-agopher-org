// Node에서 자가회복 시험 실행(화면과 같은 코드). 사용: node tools/run-selfheal.mjs [시작시드=1] [반복=30] [출력.csv]
// 설정의 simulation.engine 이 ns3-wasm 이면 ns-3(WebAssembly)로, 아니면 JS 시뮬레이션으로 계산한다.
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as core from '../v17/selfheal-core.js';
import { usesNs3, runNs3, NS3_ENGINE_TEXT } from '../v17/selfheal-ns3.js';
const root = new URL('../v17/', import.meta.url);
const bytes = p => { const b = readFileSync(new URL(p, root)); return b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b; };
const startSeed = Number(process.argv[2] ?? 1), repeats = Number(process.argv[3] ?? 30), out = process.argv[4];
const layoutBytes = bytes(process.env.LAYOUT || 'layout_101.json'), configBytes = bytes(process.env.CONFIG || 'selfheal_config.json'), obstacleBytes = bytes('assets/simulation/101-link-obstacles-thickness-v16.csv');
const layout = JSON.parse(layoutBytes), config = JSON.parse(configBytes);
const m = core.buildModel(layout, config, core.parseObstacleCsv(obstacleBytes.toString('utf8')), layout);
let trials, summary;
if (usesNs3(config)) {
  const createModule = (await import('../v17/ns3/ns3-gopher-v17.mjs')).default;
  ({ trials } = await runNs3(createModule, { layout, config, obstacleBytes, startSeed, repeats }));
  summary = core.summarize(trials, config);
} else {
  ({ trials, summary } = await core.runCampaign(m, { repeats, startSeed }));
}
const meta = { layoutName: 'layout_101.json', layoutHash: await core.sha256Hex(layoutBytes), configName: 'selfheal_config.json', configHash: await core.sha256Hex(configBytes), obstacleHash: await core.sha256Hex(obstacleBytes), counts: core.countRoles(layout), startSeed, pairCondition: core.pairConditionText(config),
  engine: usesNs3(config) ? NS3_ENGINE_TEXT : '', mode: config.traffic.mode ? `${config.traffic.mode}(데이터 ${config.lora.payload_bytes}바이트)` : '' };
const body = core.buildCsvBody({ trials, summary, meta }); const bodyHash = await core.sha256Hex(body);
if (!process.env.QUIET) for (const t of trials) console.log(String(t.round).padStart(2), t.seed, t.source, '→', t.target, 'X', t.failed_node, t.failed_on_pre_path ? '' : '!!NOT-ON-PATH', '|', t.pre_path, '=>', t.post_path || '-', '|', t.recovery_s ?? 'FAIL', t.recovery_packet, 'draws', t.pair_draws, t.rejected_draws);
console.log(JSON.stringify(summary), 'bodyHash', bodyHash);
if (process.env.JSON_OUT) writeFileSync(process.env.JSON_OUT, JSON.stringify({ trials, summary }));
if (out) writeFileSync(out, core.buildCsv(body, bodyHash, new Date().toISOString()));
