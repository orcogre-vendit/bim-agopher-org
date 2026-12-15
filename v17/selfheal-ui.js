// LoRa 재난통신 디지털 트윈 V17 — 자가회복 시험 화면
import * as core from './selfheal-core.js';
import { usesNs3, ns3Arguments, NS3_ENGINE_TEXT } from './selfheal-ns3.js';

const OBSTACLE_URL = './assets/simulation/101-link-obstacles-thickness-v16.csv';
const $ = id => document.getElementById(id);
const el = Object.fromEntries([
  'openSelfheal', 'closeSelfheal', 'selfhealDrawer', 'resultsDrawer',
  'shLayoutName', 'shLayoutFile', 'shLayoutExport', 'shCountTotal', 'shCountTerminal', 'shCountEdge', 'shLayoutHash',
  'shObstacleHash', 'shObstacleCheck', 'shConfigName', 'shConfigFile', 'shConfigExport', 'shConfigList', 'shConfigHash',
  'shInputError', 'shRepeats', 'shSeed', 'shAutoSeed', 'shRun', 'shProgressBar', 'shProgressText', 'shCriterion', 'shVerdict',
  'shSumRuns', 'shSumSuccess', 'shSumMean', 'shSumMin', 'shSumMax', 'shCsv', 'shResultHash', 'shRunAt', 'shRows'
].map(id => [id, $(id)]));

const state = {
  basisLayout: null,          // 장애물 행렬의 기준 배치(서버의 layout_101.json)
  layout: null, layoutText: '', layoutName: 'layout_101.json', layoutHash: '',
  config: null, configText: '', configName: 'selfheal_config.json', configHash: '',
  obstacles: null, obstacleHash: '', obstacleBytes: null,
  model: null, running: false, result: null
};

const sec = value => (value === null || value === undefined ? '—' : `${Number(value).toFixed(3)} s`);
const escapeHtml = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showError(message) {
  el.shInputError.hidden = !message;
  el.shInputError.textContent = message || '';
}

function localIso(date) {
  const pad = (n, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const off = -date.getTimezoneOffset();
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${off >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

function renderInputs() {
  const counts = state.layout ? core.countRoles(state.layout) : null;
  el.shLayoutName.textContent = state.layoutName;
  el.shCountTotal.textContent = counts ? counts.total : '—';
  el.shCountTerminal.textContent = counts ? counts.terminals : '—';
  el.shCountEdge.textContent = counts ? counts.edges : '—';
  el.shLayoutHash.textContent = state.layoutHash || '—';
  el.shObstacleHash.textContent = state.obstacleHash || '—';
  const expected = state.layout?.obstacle_matrix?.sha256;
  if (state.obstacleHash && expected) {
    const same = expected === state.obstacleHash;
    el.shObstacleCheck.textContent = same ? '· layout 기록값과 일치' : '· layout 기록값과 다름';
    el.shObstacleCheck.className = same ? 'sh-ok' : 'sh-bad';
  } else { el.shObstacleCheck.textContent = ''; }

  el.shConfigName.textContent = state.configName;
  el.shConfigHash.textContent = state.configHash || '—';
  const c = state.config;
  if (!c) { el.shConfigList.innerHTML = ''; return; }
  const t = core.deriveTiming(c);
  const ms = value => `${(value * 1000).toFixed(1)} ms`;
  const groups = [
    ['시험 방식', [
      ['시뮬레이션', usesNs3(c) ? 'ns-3.48 + LoRaWAN (WebAssembly, 이 PC에서 실행)' : '브라우저 내 이산사건 시뮬레이션(ns-3 아님)'],
      ['통신 모드', c.traffic.mode ? `${c.traffic.mode} · 데이터 ${c.lora.payload_bytes}바이트` : `데이터 ${c.lora.payload_bytes}바이트`]
    ]],
    ['LoRa 설정', [
      ['주파수', `${c.lora.frequency_mhz} MHz`], ['확산계수 · 대역폭', `SF${c.lora.spreading_factor} · ${c.lora.bandwidth_khz} kHz`],
      ['부호율 · 프리앰블', `${c.lora.coding_rate} · ${c.lora.preamble_symbols} 심볼`], ['송신 출력', `${c.lora.tx_power_dbm} dBm`],
      ['페이로드 + 헤더', `${c.lora.payload_bytes} + ${c.lora.header_bytes} 바이트`], ['최대 hop (TTL)', `${c.mesh.ttl}`]
    ]],
    ['전파 설정', [
      ['콘크리트 ε′', Number(c.propagation.concrete_epsilon_real).toFixed(2)], ['콘크리트 감쇠율', `${t.concrete_attenuation_db_per_m.toFixed(2)} dB/m`],
      ['음영 변동 σ', `${c.propagation.shadow_sigma_db} dB`], ['수신 감도', `${c.propagation.receiver_sensitivity_dbm} dBm`],
      ['거리 감쇠', `${c.propagation.reference_loss_db_at_1m} + ${(10 * c.propagation.path_loss_exponent).toFixed(1)}·log10(d) dB`]
    ]],
    ['패킷 · 회복 규칙', [
      ['패킷 송신 주기', `${Number(c.traffic.packet_interval_s).toFixed(1)} s`], ['회복 제한 시간', `${Number(c.recovery.recovery_limit_s).toFixed(1)} s`],
      ['데이터 전송 시간(계산)', ms(t.data_airtime_s)], ['ACK 전송 시간(계산)', ms(t.ack_airtime_s)],
      ['ACK 타임아웃(계산)', ms(t.ack_timeout_s)], ['중계 backoff', `${c.mesh.forward_backoff_ms.base}~${c.mesh.forward_backoff_ms.base + c.mesh.forward_backoff_ms.span - 1} ms`],
      ['같은 이웃 재전송', `${c.recovery.same_hop_retries}회`], ['hop당 우회 한도', `${c.recovery.max_failover_per_hop}회`],
      ['경로 오류 통지', c.recovery.route_error_notify ? '사용' : '미사용'], ['우회 엣지 선택', c.recovery.failover_selection === 'link-margin' ? `신호 세기 우선(여유 ${c.recovery.failover_min_margin_sigma ?? 2}σ)` : 'V16 거리 우선'],
      ['시험 대상 쌍', c.test.require_bypass_path ? '우회 가능한 쌍만' : '제한 없음'],
      ['약한 링크 무응답 처리', c.recovery.distinguish_weak_links ? '링크 불량으로 구분' : '노드 장애로 간주'],
      ['수신 감도 미만 링크', c.recovery.skip_hopeless_links ? '우회에 쓰지 않음' : '다른 경로가 없으면 사용']
    ]]
  ];
  el.shConfigList.innerHTML = groups.map(([title, rows]) =>
    `<div class="sh-group">${title}</div>` + rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`).join('')).join('');
  el.shCriterion.textContent = `판정 기준: 평균 ≤ ${Number(c.test.pass_mean_recovery_s).toFixed(1)} s 이고 전 회차 성공`;
}

function rebuildModel() {
  state.model = null;
  if (!state.layout || !state.config || !state.obstacles) return;
  try {
    state.model = core.buildModel(state.layout, state.config, state.obstacles, state.basisLayout);
    if (usesNs3(state.config)) ns3Arguments(state.config, { startSeed: 0, repeats: 1 });   // ns-3로 표현할 수 없는 설정이면 여기서 막는다
    showError('');
  } catch (error) {
    showError(error.message);
  }
  el.shRun.disabled = !state.model || state.running;
}

function resetResult() {
  state.result = null;
  el.shVerdict.className = 'sh-verdict idle'; el.shVerdict.textContent = '미실행';
  for (const id of ['shSumRuns', 'shSumSuccess', 'shSumMean', 'shSumMin', 'shSumMax']) el[id].textContent = '—';
  el.shResultHash.textContent = '—'; el.shRunAt.textContent = '—';
  el.shRows.innerHTML = '<tr><td colspan="9">실행 후 회차별 결과가 표시됩니다.</td></tr>';
  el.shCsv.disabled = true;
  el.shProgressBar.style.width = '0'; el.shProgressText.textContent = '대기 중';
  setGate(null);
}

function setGate(summary) {
  window.gopherSelfhealGate = summary
    ? { pass: summary.verdict === '합격', text: `${summary.verdict} · 평균 ${summary.mean_s === null ? '—' : summary.mean_s.toFixed(3) + ' s'} · 성공 ${summary.successes}/${summary.runs}` }
    : null;
  window.gopherTwin?.refreshGates?.();
}

async function applyLayout(text, name) {
  const layout = JSON.parse(text);
  core.validateLayout(layout);
  state.layout = layout; state.layoutText = text; state.layoutName = name;
  state.layoutHash = await core.sha256Hex(text);
}

async function applyConfig(text, name) {
  const config = JSON.parse(text);
  core.validateConfig(config);
  state.config = config; state.configText = text; state.configName = name;
  state.configHash = await core.sha256Hex(text);
  el.shRepeats.value = String(config.test.default_repeats);
}

async function loadFile(input, apply) {
  const file = input.files?.[0];
  input.value = '';
  if (!file || state.running) return;
  try {
    await apply(await file.text(), file.name);
    resetResult(); renderInputs(); rebuildModel();
  } catch (error) {
    showError(`${file.name}: ${error.message}`);
  }
}

function summaryRow(summary) {
  el.shSumRuns.textContent = String(summary.runs);
  el.shSumSuccess.textContent = `${summary.successes} / ${summary.runs}`;
  el.shSumMean.textContent = sec(summary.mean_s);
  el.shSumMin.textContent = sec(summary.min_s);
  el.shSumMax.textContent = sec(summary.max_s);
}

function appendRow(trial) {
  const tr = document.createElement('tr');
  tr.dataset.round = String(trial.round);
  const cell = (text, cls) => `<td${cls ? ` class="${cls}"` : ''}>${escapeHtml(text || '—')}</td>`;
  tr.innerHTML = cell(String(trial.round)) + cell(String(trial.seed)) + cell(trial.source) + cell(trial.target) +
    cell(trial.failed_node, 'sh-failed-node') + cell(trial.pre_path) + cell(trial.post_path) +
    cell(core.formatCell('recovery_s', trial)) + cell(trial.success ? '성공' : '실패', trial.success ? 'sh-success' : 'sh-failure');
  if (trial.note) tr.title = trial.note;
  el.shRows.appendChild(tr);
}

const splitPath = text => (text ? text.split(' → ') : []);
function showTrialIn3d(trial) {
  window.gopherTwin?.showSelfHealTrial?.({ prePath: splitPath(trial.pre_path), postPath: splitPath(trial.post_path), failed: trial.failed_node });
}

async function run() {
  if (state.running || !state.model) return;
  const repeats = Number(el.shRepeats.value);
  // 자동 생성이 켜져 있으면 실행할 때마다 새 시작 시드를 뽑아 입력 칸에 적는다.
  // 이 값은 어떤 시험을 할지 고르는 데만 쓰이고 결과 파일에 남으므로, 같은 값을 직접 넣으면 같은 결과가 재현된다.
  if (el.shAutoSeed.checked) el.shSeed.value = String(1 + crypto.getRandomValues(new Uint32Array(1))[0] % 999999);
  const startSeed = Number(el.shSeed.value);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 1000) { showError('반복 횟수는 1~1000 사이의 정수여야 합니다.'); return; }
  if (!Number.isInteger(startSeed) || Math.abs(startSeed) > 2000000000) { showError('시작 시드 N은 정수여야 합니다.'); return; }
  showError('');
  state.running = true;
  resetResult();
  el.shRows.innerHTML = '';
  for (const control of [el.shRun, el.shRepeats, el.shSeed, el.shAutoSeed, el.shLayoutFile, el.shConfigFile]) control.disabled = true;
  el.shVerdict.className = 'sh-verdict running'; el.shVerdict.textContent = '시험 중';
  // 화면 갱신만을 위한 대기다. 측정값은 시뮬레이션 시간이므로 이 대기와 무관하다.
  const pause = repeats <= 60 ? 120 : 0;
  const model = state.model;
  const done = [];
  try {
    const onProgress = async (trial, k, total) => {
        appendRow(trial);
        el.shProgressBar.style.width = `${(100 * k / total).toFixed(1)}%`;
        el.shProgressText.textContent = `${k} / ${total} 회차 · 시드 ${trial.seed} · ${trial.success ? `회복 ${trial.recovery_s.toFixed(3)} s` : '실패'}`;
        done.push(trial);
        summaryRow(core.summarize(done, model.config));
        showTrialIn3d(trial);
        el.shRows.lastElementChild?.scrollIntoView({ block: 'nearest' });
        await new Promise(resolve => (pause ? setTimeout(resolve, pause) : (k % 20 === 0 ? setTimeout(resolve, 0) : resolve())));
    };
    let trials, summary;
    if (usesNs3(model.config)) {
      // ns-3가 전 회차를 계산한 뒤 결과를 회차 순서대로 화면에 올린다.
      trials = await runNs3InWorker(model.config, repeats, startSeed);
      for (let k = 0; k < trials.length; k += 1) await onProgress(trials[k], k + 1, trials.length);
      summary = core.summarize(trials, model.config);
    } else {
      ({ trials, summary } = await core.runCampaign(model, { repeats, startSeed, onProgress }));
    }
    const meta = {
      layoutName: state.layoutName, layoutHash: state.layoutHash, configName: state.configName, configHash: state.configHash,
      obstacleHash: state.obstacleHash, counts: core.countRoles(state.layout), startSeed, pairCondition: core.pairConditionText(state.config),
      engine: usesNs3(state.config) ? NS3_ENGINE_TEXT : '', mode: state.config.traffic.mode ? `${state.config.traffic.mode}(데이터 ${state.config.lora.payload_bytes}바이트)` : ''
    };
    const body = core.buildCsvBody({ trials, summary, meta });
    const bodyHash = await core.sha256Hex(body);
    const runAt = localIso(new Date());
    state.result = { trials, summary, csv: core.buildCsv(body, bodyHash, runAt, window.gopherProgram?.csvLines || []), bodyHash, runAt };
    summaryRow(summary);
    el.shVerdict.className = `sh-verdict ${summary.verdict === '합격' ? 'pass' : 'fail'}`;
    el.shVerdict.textContent = summary.verdict;
    el.shResultHash.textContent = bodyHash;
    el.shRunAt.textContent = runAt;
    el.shProgressText.textContent = `완료 · ${summary.runs} / ${summary.runs} 회차`;
    el.shCsv.disabled = false;
    setGate(summary);
    el.shVerdict.closest('article').scrollIntoView({ block: 'start', behavior: 'smooth' });
  } catch (error) {
    showError(`시험 중 오류: ${error.message}`);
    el.shVerdict.className = 'sh-verdict idle'; el.shVerdict.textContent = '오류';
    console.error(error);
  } finally {
    state.running = false;
    for (const control of [el.shRun, el.shRepeats, el.shSeed, el.shAutoSeed, el.shLayoutFile, el.shConfigFile]) control.disabled = false;
    el.shRun.disabled = !state.model;
  }
}

function runNs3InWorker(config, repeats, startSeed) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./selfheal-ns3-worker.js', import.meta.url), { type: 'module' });
    const finish = (fn, value) => { worker.terminate(); fn(value); };
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') {
        el.shProgressText.textContent = `ns-3 계산 중 · ${data.done} / ${data.total} 회차`;
        el.shProgressBar.style.width = `${(100 * data.done / data.total).toFixed(1)}%`;
      } else if (data.type === 'done') finish(resolve, data.trials);
      else finish(reject, new Error(data.message));
    };
    worker.onerror = event => finish(reject, new Error(event.message || 'ns-3 워커를 시작하지 못했습니다.'));
    el.shProgressText.textContent = 'ns-3 시뮬레이터 불러오는 중';
    worker.postMessage({ layout: state.layout, config, obstacleBytes: state.obstacleBytes, startSeed, repeats });
  });
}

async function fetchText(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${url} 을(를) 불러오지 못했습니다 (${response.status}).`);
  return response.text();
}

async function init() {
  el.shRun.disabled = true;
  try {
    const [layoutText, configText, obstacleText] = await Promise.all([
      fetchText('./layout_101.json'), fetchText('./selfheal_config.json'), fetchText(OBSTACLE_URL)
    ]);
    state.basisLayout = JSON.parse(layoutText);
    state.obstacles = core.parseObstacleCsv(obstacleText);
    state.obstacleHash = await core.sha256Hex(obstacleText);
    state.obstacleBytes = new TextEncoder().encode(obstacleText);
    await applyLayout(layoutText, 'layout_101.json');
    await applyConfig(configText, 'selfheal_config.json');
    renderInputs(); rebuildModel();
  } catch (error) {
    showError(error.message);
    console.error(error);
  }
}

el.openSelfheal.addEventListener('click', () => { el.resultsDrawer.hidden = true; el.selfhealDrawer.hidden = false; });
el.closeSelfheal.addEventListener('click', () => { el.selfhealDrawer.hidden = true; });
el.shLayoutFile.addEventListener('change', () => loadFile(el.shLayoutFile, applyLayout));
el.shConfigFile.addEventListener('change', () => loadFile(el.shConfigFile, applyConfig));
el.shLayoutExport.addEventListener('click', () => state.layoutText && download('layout_101.json', state.layoutText, 'application/json'));
el.shConfigExport.addEventListener('click', () => state.configText && download('selfheal_config.json', state.configText, 'application/json'));
el.shRun.addEventListener('click', run);
const syncSeedMode = () => { el.shSeed.readOnly = el.shAutoSeed.checked; el.shSeed.classList.toggle('sh-auto', el.shAutoSeed.checked); };
el.shAutoSeed.addEventListener('change', syncSeedMode);
syncSeedMode();
el.shCsv.addEventListener('click', () => state.result && download('selfheal_result.csv', state.result.csv, 'text/csv;charset=utf-8'));
el.shRows.addEventListener('click', event => {
  const row = event.target.closest('tr[data-round]');
  if (!row || !state.result || state.running) return;
  const trial = state.result.trials.find(t => String(t.round) === row.dataset.round);
  if (!trial) return;
  showTrialIn3d(trial);
  // 단일 시험 앱(body.ktl)은 3D와 시험 패널을 나란히 두므로 닫지 않는다.
  if (!document.body.classList.contains('ktl')) el.selfhealDrawer.hidden = true;
});

// 자동 점검·시연용: 주소에 ?selfheal=1 을 붙이면 시험 메뉴를 바로 연다(실행은 누르지 않는다).
if (new URLSearchParams(location.search).get('selfheal') === '1') el.selfhealDrawer.hidden = false;
window.gopherSelfheal = { state, core };
init();
