// v17 화면에서 자가회복 시험에 필요한 것만 web/ 으로 모은다.
// - V16 목적지별 결과(reachability/, 약 236MB)는 시험에 쓰지 않으므로 뺀다.
// - S3에서 gzip으로 받은 자산은 풀어서 넣는다(앱은 Content-Encoding을 붙이지 않는다).
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'v17');
const dst = join(here, 'web');
const SKIP_DIRS = new Set(['.omc', 'reachability']);
const SKIP_FILES = new Set(['.DS_Store']);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

rmSync(dst, { recursive: true, force: true });
let count = 0, total = 0;
const walk = dir => {
  for (const name of readdirSync(dir)) {
    const from = join(dir, name);
    if (statSync(from).isDirectory()) { if (!SKIP_DIRS.has(name)) walk(from); continue; }
    if (SKIP_FILES.has(name)) continue;
    let bytes = readFileSync(from);
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
    const to = join(dst, relative(src, from));
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, bytes);
    count += 1; total += bytes.length;
  }
};
walk(src);

// 시험 전용 화면: v17 index.html 에 덮어쓰기 스타일·스크립트만 더한다.
const indexPath = join(dst, 'index.html');
let html = readFileSync(indexPath, 'utf8');
const inject = (text, marker, addition) => {
  if (text.split(marker).length !== 2) throw new Error(`index.html 에 ${marker} 가 하나가 아닙니다.`);
  return text.replace(marker, addition + marker);
};
html = inject(html, '</head>', '  <link rel="stylesheet" href="./ktl.css">\n');
html = inject(html, '<script type="module" src="./app.js"></script>', '<script src="./ktl-pre.js"></script>\n  ');
html = inject(html, '</body>', '  <script type="module" src="./ktl.js"></script>\n');
if (html.split('<body>').length !== 2) throw new Error('index.html 의 <body> 를 찾지 못했습니다.');
html = html.replace('<body>', '<body class="ktl">');
writeFileSync(indexPath, html);
cpSync(join(here, 'overlay'), dst, { recursive: true });

// 프로그램 식별 정보. 화면과 CSV 끝에 표시된다.
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const hashOf = path => sha256(readFileSync(join(dst, path)));
const info = {
  product: 'LoRa 재난통신 디지털 트윈 V17',
  program: '자가회복 시험 프로그램(오프라인 단일 앱)',
  app_version: pkg.version,
  simulator: 'ns-3.48 + LoRaWAN 모듈(signetlabdei/lorawan), WebAssembly',
  sha256: {
    simulator_wasm: hashOf('ns3/ns3.48-gopher-building-sim-v17.wasm'),
    simulator_loader: hashOf('ns3/ns3-gopher-v17.mjs'),
    selfheal_core: hashOf('selfheal-core.js'),
    selfheal_ns3: hashOf('selfheal-ns3.js'),
    selfheal_ui: hashOf('selfheal-ui.js')
  }
};
writeFileSync(join(dst, 'build-info.json'), JSON.stringify(info, null, 2) + '\n');
console.log(`web/ ${count} files, ${(total / 1048576).toFixed(1)} MB, wasm ${info.sha256.simulator_wasm.slice(0, 12)}…`);
