// Node에서 자가회복 시험 실행(브라우저와 같은 코어). 사용: node tools/run-selfheal.mjs [시작시드=1] [반복=30] [출력.csv]
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as core from '../v17/selfheal-core.js';
const root = new URL('../v17/', import.meta.url);
const bytes = p => { const b = readFileSync(new URL(p, root)); return b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b; };
const startSeed = Number(process.argv[2] ?? 1), repeats = Number(process.argv[3] ?? 30), out = process.argv[4];
const layoutBytes = bytes('layout_101.json'), configBytes = bytes('selfheal_config.json'), obstacleBytes = bytes('assets/simulation/101-link-obstacles-thickness-v16.csv');
const layout = JSON.parse(layoutBytes), config = JSON.parse(configBytes);
const m = core.buildModel(layout, config, core.parseObstacleCsv(obstacleBytes.toString('utf8')), layout);
const { trials, summary } = await core.runCampaign(m, { repeats, startSeed });
const meta = { layoutName: 'layout_101.json', layoutHash: await core.sha256Hex(layoutBytes), configName: 'selfheal_config.json', configHash: await core.sha256Hex(configBytes), obstacleHash: await core.sha256Hex(obstacleBytes), counts: core.countRoles(layout), startSeed, pairCondition: core.pairConditionText(config) };
const body = core.buildCsvBody({ trials, summary, meta }); const bodyHash = await core.sha256Hex(body);
if (!process.env.QUIET) for (const t of trials) console.log(String(t.round).padStart(2), t.seed, t.source, '→', t.target, 'X', t.failed_node, t.failed_on_pre_path ? '' : '!!NOT-ON-PATH', '|', t.pre_path, '=>', t.post_path || '-', '|', t.recovery_s ?? 'FAIL', t.recovery_packet, 'draws', t.pair_draws, t.rejected_draws);
console.log(JSON.stringify(summary), 'bodyHash', bodyHash);
if (out) writeFileSync(out, core.buildCsv(body, bodyHash, new Date().toISOString()));
