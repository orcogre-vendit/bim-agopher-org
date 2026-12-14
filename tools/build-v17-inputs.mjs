// v17 기본 입력 파일 생성: layout_101.json, selfheal_config.json
// 사용: node tools/build-v17-inputs.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { canonicalJson, LAYOUT_SCHEMA, CONFIG_SCHEMA, PRODUCT_NAME } from '../v17/selfheal-core.js';

const root = new URL('../v17/', import.meta.url);
const readMaybeGzip = path => { const b = readFileSync(new URL(path, root)); return b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b; };
const placement = JSON.parse(readFileSync(new URL('assets/initial-placement.json', root), 'utf8'));
const obstacleFile = 'assets/simulation/101-link-obstacles-thickness-v16.csv';
const obstacleHash = createHash('sha256').update(readMaybeGzip(obstacleFile)).digest('hex');

const layout = {
  schema: LAYOUT_SCHEMA,
  product: PRODUCT_NAME,
  building: '신곡동 이편한세상 101동',
  source: 'V16 배치(assets/initial-placement.json)에서 내보냄',
  coordinate_system: placement.coordinate_system,
  obstacle_matrix: { file: obstacleFile, sha256: obstacleHash, note: 'BIM ray-cast 벽·바닥 통과두께 행렬. 이 배치 좌표 기준으로 계산됨' },
  counts: {
    total: placement.nodes.length,
    terminals: placement.nodes.filter(n => n.role === 'terminal').length,
    edge_routers: placement.nodes.filter(n => n.role === 'edge_router').length
  },
  nodes: placement.nodes.map(n => ({
    address: n.address, label: n.label, role: n.role, floor: n.floor, floor_number: n.floor_number,
    position_m: { x: n.position_m.x, y: n.position_m.y, z: n.position_m.z }
  }))
};

const config = {
  schema: CONFIG_SCHEMA,
  product: PRODUCT_NAME,
  lora: {
    frequency_mhz: 922.1, spreading_factor: 9, bandwidth_khz: 125, coding_rate: '4/6', preamble_symbols: 8,
    explicit_header: true, crc_enabled: false, low_data_rate_optimize: false, tx_power_dbm: 14,
    payload_bytes: 32, header_bytes: 16,
    basis: '무선 설정은 V16 ns-3 실험 조건과 동일(config/scenarios/101-building-obstacle-sweep.json, 시뮬레이터 m_txParams). 데이터 크기만 비상통신 모드의 32바이트(V16 통신성능 실험은 60바이트)'
  },
  propagation: {
    reference_loss_db_at_1m: 31.7, path_loss_exponent: 2.35, shadow_sigma_db: 8, receiver_sensitivity_dbm: -129,
    concrete_epsilon_real: 5.24, concrete_conductivity_c: 0.0462, concrete_conductivity_d: 0.7822,
    basis: 'V16과 동일. 평균 RSSI = Tx − [L1m + 10·n·log10(d) + A_concrete·(벽+바닥 통과두께)], A_concrete = 1636·σ/√ε′, σ = c·f_GHz^d (ITU-R P.2040-4). 수신마다 N(0, σ_shadow) 음영을 더해 수신 감도와 비교'
  },
  mesh: {
    ttl: 3, terminal_relays: false,
    direct_max_distance_m: 15, direct_min_mean_rssi_dbm: -80, direct_max_floor_gap: 0, direct_max_walls: 1, direct_max_slabs: 0,
    two_hop_max_source_to_dest_edge_m: 45, two_hop_min_source_to_dest_edge_rssi_dbm: -95,
    far_distance_m: 45, far_floor_gap: 2, access_edge_min_mean_rssi_dbm: -110,
    forward_backoff_ms: { base: 45, span: 160 },
    basis: 'V16 ns-3 시뮬레이터의 목적지 지향 경로 규칙(PlanRouteTo)과 중계 backoff 식 45 + (노드번호·37 + 패킷번호·17) mod 160 ms를 그대로 사용'
  },
  traffic: {
    mode: '비상통신 모드', mode_note: '재난 시 짧은 비상 메시지만 보내는 모드. 데이터 32바이트 + 헤더 16바이트 = 48바이트 프레임, 전송 시간 353.28 ms',
    packet_interval_s: 2.0, warmup_packets: 3, start_time_s: 1.0,
    basis: '송신 주기는 V16 ns-3 규칙과 동일: max(2.0 s, 3 × ToA × 1.3 = 1.378 s) = 2.0 s. 3-hop 한 건이 채널을 쓰는 시간은 3 × (데이터 353 ms + ACK 181 ms) + 중계 backoff 2회(각 45~204 ms) = 1.69~2.01 s로 주기 안에 들어옴. 장애 전 정상 상태 확인용으로 3패킷을 먼저 보냄'
  },
  recovery: {
    rule: 'hop별 ACK 타임아웃 → 경로 오류 통지 → 신호 세기 우선으로 다음 hop을 다시 골라 재전송',
    ack_payload_bytes: 0, ack_guard_symbols: 12.25, same_hop_retries: 0, max_failover_per_hop: 2,
    route_error_notify: true, failover_selection: 'link-margin', failover_min_margin_sigma: 2, distinguish_weak_links: true, skip_hopeless_links: true,
    recovery_limit_s: 6.0,
    basis: 'ACK는 헤더(16바이트)만 담은 프레임. ACK 타임아웃 = ACK 전송 시간 + 여유(프리앰블 1개 길이 = 12.25 심볼). 타임아웃이 나면 같은 이웃에 다시 보내지 않고(same_hop_retries=0) 응답 없는 이웃을 빼고 다음 hop을 다시 고름. hop당 우회는 최대 2번. 타임아웃을 낸 노드는 헤더만 담은 통지 프레임(ACK와 같은 길이)을 지나온 경로를 거슬러 출발 단말까지 보내고 이어서 우회 재전송함(route_error_notify). 장애를 아는 노드는 모든 링크의 평균 RSSI가 수신 감도 + 2σ 이상인 경로 중 hop이 가장 적은 것을 고름(failover_selection=link-margin). 평균 RSSI가 수신 감도 + 2σ 이상인 링크에서 응답이 없으면 노드 장애로, 그보다 약한 링크에서 응답이 없으면 그 링크만 불량으로 기록함(distinguish_weak_links). 가장 약한 링크의 평균 RSSI가 수신 감도보다 약한 경로(링크당 성공 확률 50% 미만)로는 우회하지 않고 통지만 보냄(skip_hopeless_links, ns-3 시험에서만 적용). 회복 제한 시간은 송신 주기 3번(6.0 s). 모든 시간 값은 SF·대역폭에서 계산한 전송 시간에서 나오며 3초 기준에 맞춰 조정한 값이 아님'
  },
  simulation: {
    engine: 'ns3-wasm',
    basis: 'ns-3.48 + LoRaWAN 모듈(signetlabdei/lorawan)을 WebAssembly로 빌드해 브라우저 안에서 실행. 데이터·ACK·경로 오류 통지 프레임이 모두 ns-3 LoRa PHY(SimpleGatewayLoraPhy)와 채널(LoraChannel)을 거치고, 채널은 한 번에 한 프레임만 씀(V16의 CAD 규칙). ns-3 PHY의 SF9 수신 감도는 -135 dBm이므로 설정한 수신 감도보다 약한 수신은 시뮬레이터에서 버림. 쌍·장애 시각·장애 노드는 시드 난수(sfc32)로, 수신마다의 음영 손실은 ns-3 난수(run = 시드 × 1000 + 추첨 번호)로 정함. 이 항목을 빼면 브라우저 내 JS 시뮬레이션으로 계산함'
  },
  test: { default_repeats: 30, pass_mean_recovery_s: 3.0, max_pair_draws: 200, require_bypass_path: true,
    pair_condition: '중계 엣지를 거치는 쌍이고, 정상 상태에서 목적지 수신이 확인되며, 고른 장애 노드를 빼고도 모든 링크의 평균 RSSI가 수신 감도 + 2σ 이상인 TTL 이내 경로가 있는 쌍만 시험한다. 조건에 맞지 않는 쌍은 같은 시드 안에서 다시 추첨하고 횟수와 사유를 결과에 남긴다', seed_rule: '회차 k의 시드 = 시작 시드 N + k' }
};

writeFileSync(new URL('layout_101.json', root), canonicalJson(layout));
writeFileSync(new URL('selfheal_config.json', root), canonicalJson(config));
for (const f of ['layout_101.json', 'selfheal_config.json']) console.log(createHash('sha256').update(readFileSync(new URL(f, root))).digest('hex'), f);
