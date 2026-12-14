// wasm으로 빌드한 ns-3 V16 시뮬레이터를 Node에서 실행한다.
// 기본은 V17 빌드(자가회복 모드 포함). NS3_MODULE=v16 이면 수정 없는 V16 빌드를 쓴다.
// 사용: node ns3-wasm/run-node.mjs <placement.csv> <obstacles.csv> <out.json> [--key=value ...]
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
const createModule = (await import(process.env.NS3_MODULE === 'v16' ? './dist/ns3-gopher.mjs' : '../v17/ns3/ns3-gopher-v17.mjs')).default;

const [placement, obstacles, out, ...extra] = process.argv.slice(2);
const read = path => { const b = readFileSync(path); return b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b; };
const log = [];
const mod = await createModule({ print: t => { log.push(t); if (process.env.NS3_PROGRESS) console.log(t); }, printErr: t => log.push(t) });
mod.FS.mkdir('/in'); mod.FS.mkdir('/out');
mod.FS.writeFile('/in/placement.csv', read(placement));
mod.FS.writeFile('/in/obstacles.csv', read(obstacles));
const started = performance.now();
const code = mod.callMain(['--placement=/in/placement.csv', '--obstacles=/in/obstacles.csv', '--output=/out/result.json', ...extra]);
const ms = performance.now() - started;
if (code !== 0) { console.error(log.join('\n')); process.exit(code || 1); }
writeFileSync(out, mod.FS.readFile('/out/result.json'));
console.log(`exit ${code}, ${ms.toFixed(0)} ms`);
