// LoRa 재난통신 디지털 트윈 V17 — 자가회복 시험을 ns-3(WebAssembly)로 실행하는 연결부.
// 브라우저 워커와 Node 도구가 같이 쓴다. 시뮬레이터 소스: ns3-wasm/src/gopher-building-sim-v17.cc
export const NS3_ENGINE = 'ns3-wasm';
export const NS3_ENGINE_TEXT = 'ns-3.48 + LoRaWAN 모듈(signetlabdei/lorawan)을 WebAssembly로 빌드해 시험용 PC의 브라우저 안에서 실행';

export const usesNs3 = config => config?.simulation?.engine === NS3_ENGINE;

const csvCell = value => {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// 시뮬레이터가 읽는 배치 CSV(주소, 역할, 층, 좌표)를 layout JSON에서 만든다.
export function placementCsv(layout) {
  const lines = ['address,label,role,floor,floor_number,x_m,y_m,z_m,capabilities'];
  for (const n of layout.nodes) {
    lines.push([n.address, n.label, n.role, n.floor, n.floor_number, n.position_m.x, n.position_m.y, n.position_m.z, ''].map(csvCell).join(','));
  }
  return lines.join('\n') + '\n';
}

// ns-3 시뮬레이터에 고정돼 있어 설정 파일로 바꿀 수 없는 값
const FIXED = [
  ['lora.frequency_mhz', 922.1], ['lora.bandwidth_khz', 125], ['lora.coding_rate', '4/6'], ['lora.preamble_symbols', 8],
  ['lora.explicit_header', true], ['lora.crc_enabled', false], ['lora.low_data_rate_optimize', false], ['lora.header_bytes', 16],
  ['propagation.reference_loss_db_at_1m', 31.7], ['propagation.concrete_epsilon_real', 5.24],
  ['propagation.concrete_conductivity_c', 0.0462], ['propagation.concrete_conductivity_d', 0.7822],
  ['mesh.terminal_relays', false], ['mesh.access_edge_min_mean_rssi_dbm', -110],
  ['mesh.forward_backoff_ms.base', 45], ['mesh.forward_backoff_ms.span', 160], ['traffic.start_time_s', 1],
  ['recovery.route_error_notify', true], ['recovery.failover_selection', 'link-margin'], ['recovery.distinguish_weak_links', true]
];
const pick = (object, path) => path.split('.').reduce((o, key) => (o === undefined || o === null ? undefined : o[key]), object);

// 설정 파일 → 시뮬레이터 명령행 인자. ns-3 쪽에서 표현할 수 없는 설정이면 오류를 낸다.
export function ns3Arguments(config, { startSeed, repeats }) {
  const wrong = FIXED.filter(([path, value]) => pick(config, path) !== value).map(([path, value]) => `${path}=${JSON.stringify(pick(config, path))} (ns-3 시뮬레이터 고정값 ${JSON.stringify(value)})`);
  if (wrong.length) throw new Error(`ns-3 시뮬레이터에서 바꿀 수 없는 값이 다릅니다: ${wrong.join(', ')}`);
  const c = config, m = c.mesh, r = c.recovery;
  return [
    '--mode=selfheal', `--startSeed=${startSeed}`, `--repeats=${repeats}`,
    `--payloadBytes=${c.lora.payload_bytes}`, `--sf=${c.lora.spreading_factor}`, `--txPowerDbm=${c.lora.tx_power_dbm}`,
    `--pathLossExponent=${c.propagation.path_loss_exponent}`, `--shadowSigmaDb=${c.propagation.shadow_sigma_db}`,
    `--receiverSensitivityDbm=${c.propagation.receiver_sensitivity_dbm}`, '--wallLossDb=0', '--slabLossDb=0',
    `--ttl=${m.ttl}`, '--terminalRelays=0',
    `--directMaxDistanceM=${m.direct_max_distance_m}`, `--directMinMeanRssiDbm=${m.direct_min_mean_rssi_dbm}`,
    `--directMaxFloorGap=${m.direct_max_floor_gap}`, `--directMaxWalls=${m.direct_max_walls}`, `--directMaxSlabs=${m.direct_max_slabs}`,
    `--twoHopMaxSourceToDestEdgeM=${m.two_hop_max_source_to_dest_edge_m}`, `--twoHopMinSourceToDestEdgeRssiDbm=${m.two_hop_min_source_to_dest_edge_rssi_dbm}`,
    `--farDistanceM=${m.far_distance_m}`, `--farFloorGap=${m.far_floor_gap}`,
    `--interval=${c.traffic.packet_interval_s}`, `--warmupPackets=${c.traffic.warmup_packets}`,
    `--recoveryLimitS=${r.recovery_limit_s}`, `--sameHopRetries=${r.same_hop_retries}`, `--maxFailoverPerHop=${r.max_failover_per_hop}`,
    `--ackPayloadBytes=${r.ack_payload_bytes}`, `--ackGuardSymbols=${r.ack_guard_symbols}`,
    `--failoverMinMarginSigma=${r.failover_min_margin_sigma ?? 2}`, `--skipHopelessLinks=${r.skip_hopeless_links ? 1 : 0}`,
    `--maxPairDraws=${c.test.max_pair_draws}`, `--requireBypassPath=${c.test.require_bypass_path ? 1 : 0}`
  ];
}

const REASONS = {
  no_plan: '계획 경로 없음',
  direct_pair: '직접 전달 쌍(중계 엣지 없음)',
  no_baseline_delivery: '정상 상태에서 목적지 수신 없음',
  no_relay_on_pre_path: '장애 전 경로에 중계 엣지 없음',
  no_bypass: '장애 노드를 빼면 우회 가능한 경로 없음'
};

// 시뮬레이터 결과 JSON의 회차 → 화면·CSV가 쓰는 회차 형식(selfheal-core.js의 runTrial과 같은 키)
export function toTrial(t, config) {
  const path = nodes => nodes.join(' → ');
  return {
    round: t.round, seed: t.seed, source: t.source, target: t.target,
    failed_node: t.failed_node, failed_node_role: t.failed_node_role, failed_on_pre_path: t.failed_on_pre_path,
    pre_path: path(t.pre_path), post_path: path(t.post_path),
    recovery_s: t.success ? t.recovery_s : null, success: t.success,
    failure_at_s: t.failure_at_s, recovered_at_s: t.success ? t.recovered_at_s : null,
    recovery_packet: t.success ? (t.recovery_packet === 'after-failure' ? '장애 후 송신' : '전송 중 우회') : '',
    pair_draws: t.pair_draws,
    rejected_draws: Object.entries(t.rejected).map(([key, count]) => `${REASONS[key] || key}×${count}`).join('; '),
    transmissions: t.transmissions, ack_timeouts: t.ack_timeouts,
    note: t.note === 'no_testable_pair' ? '시험 가능한 쌍을 찾지 못함' : (t.success ? '' : `제한 ${config.recovery.recovery_limit_s}s 안에 우회 수신 없음`)
  };
}

// Emscripten 모듈을 만들어 한 번 실행한다. onLine: 시뮬레이터가 회차마다 찍는 진행 줄.
export async function runNs3(createModule, { layout, config, obstacleBytes, startSeed, repeats, onLine }) {
  const args = ns3Arguments(config, { startSeed, repeats });
  const log = [];
  const mod = await createModule({ print: line => { log.push(line); if (onLine) onLine(line); }, printErr: line => log.push(line) });
  mod.FS.mkdir('/in'); mod.FS.mkdir('/out');
  mod.FS.writeFile('/in/placement.csv', placementCsv(layout));
  mod.FS.writeFile('/in/obstacles.csv', obstacleBytes);
  let code;
  try {
    code = mod.callMain(['--placement=/in/placement.csv', '--obstacles=/in/obstacles.csv', '--output=/out/result.json', ...args]);
  } catch (error) {
    throw new Error(`ns-3 시뮬레이터가 중단됐습니다: ${error.message || error}. ${log.slice(-3).join(' / ')}`);
  }
  if (code !== 0) throw new Error(`ns-3 시뮬레이터 종료 코드 ${code}. ${log.slice(-3).join(' / ')}`);
  const result = JSON.parse(mod.FS.readFile('/out/result.json', { encoding: 'utf8' }));
  return { result, trials: result.trials.map(t => toTrial(t, config)) };
}
