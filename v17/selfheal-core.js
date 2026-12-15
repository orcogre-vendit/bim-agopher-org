// LoRa 재난통신 디지털 트윈 V17 — 자가회복 시험 코어
// 브라우저와 Node 양쪽에서 같은 코드로 동작하는 순수 계산 모듈이다(DOM·Math.random 미사용).
// 같은 layout / config / 장애물 행렬 / 시드면 항상 같은 결과를 낸다.

export const PRODUCT_NAME = 'LoRa 재난통신 디지털 트윈 V17';
export const CORE_VERSION = '17.1.0';
export const LAYOUT_SCHEMA = 'gopher-v17-layout';
export const CONFIG_SCHEMA = 'gopher-v17-selfheal-config';

// ---------------------------------------------------------------- 직렬화·해시
export function canonicalJson(value) {
  return JSON.stringify(value, null, 2) + '\n';
}

export async function sha256Hex(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- 시드 기반 난수
// splitmix32로 상태를 초기화한 sfc32. 정수 시드 하나로 전체 난수열이 결정된다.
export function createRng(seed) {
  let s = (Number(seed) | 0) >>> 0;
  const split = () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
  let a = split(), b = split(), c = split(), d = split();
  const next = () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i += 1) next();
  return {
    uniform: next,
    int: n => Math.min(n - 1, Math.floor(next() * n)),
    normal: () => {
      const u1 = 1 - next();
      const u2 = next();
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    }
  };
}

// ---------------------------------------------------------------- LoRa 전송 시간
// Semtech SX127x 데이터시트의 Time-on-Air 식. V16 ns-3(lorawan 모듈) 설정과 같은 입력이면
// 76바이트 PHY 프레임에서 0.500736 s가 나온다.
export function loraTimeOnAir(lora, phyBytes) {
  const sf = Number(lora.spreading_factor);
  const bwHz = Number(lora.bandwidth_khz) * 1000;
  const crDenominator = Number(String(lora.coding_rate).split('/')[1]);
  const cr = crDenominator - 4;
  const tSym = Math.pow(2, sf) / bwHz;
  const de = lora.low_data_rate_optimize ? 1 : 0;
  const ih = lora.explicit_header === false ? 1 : 0;
  const crc = lora.crc_enabled ? 1 : 0;
  const numerator = 8 * phyBytes - 4 * sf + 28 + 16 * crc - 20 * ih;
  const payloadSymbols = 8 + Math.max(Math.ceil(numerator / (4 * (sf - 2 * de))) * (cr + 4), 0);
  const preamble = (Number(lora.preamble_symbols) + 4.25) * tSym;
  return { symbol_s: tSym, preamble_s: preamble, airtime_s: preamble + payloadSymbols * tSym };
}

export function concreteAttenuationDbPerM(propagation, frequencyMhz) {
  const fGhz = Number(frequencyMhz) / 1000;
  const sigma = Number(propagation.concrete_conductivity_c) * Math.pow(fGhz, Number(propagation.concrete_conductivity_d));
  return { conductivity_s_m: sigma, attenuation_db_per_m: 1636 * sigma / Math.sqrt(Number(propagation.concrete_epsilon_real)) };
}

// config에서 계산되는 시간 값. 화면 표시와 시험이 같은 함수를 쓴다.
export function deriveTiming(config) {
  const lora = config.lora;
  const header = Number(lora.header_bytes);
  const data = loraTimeOnAir(lora, Number(lora.payload_bytes) + header);
  const ack = loraTimeOnAir(lora, Number(config.recovery.ack_payload_bytes) + header);
  const guard = Number(config.recovery.ack_guard_symbols) * data.symbol_s;
  const concrete = concreteAttenuationDbPerM(config.propagation, lora.frequency_mhz);
  return {
    symbol_s: data.symbol_s,
    data_airtime_s: data.airtime_s,
    ack_airtime_s: ack.airtime_s,
    ack_guard_s: guard,
    ack_timeout_s: ack.airtime_s + guard,
    forward_backoff_min_s: Number(config.mesh.forward_backoff_ms.base) / 1000,
    forward_backoff_max_s: (Number(config.mesh.forward_backoff_ms.base) + Number(config.mesh.forward_backoff_ms.span) - 1) / 1000,
    concrete_conductivity_s_m: concrete.conductivity_s_m,
    concrete_attenuation_db_per_m: concrete.attenuation_db_per_m
  };
}

// ---------------------------------------------------------------- 입력 검증
export function parseObstacleCsv(text) {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const header = lines[0].split(',');
  const col = Object.fromEntries(header.map((name, i) => [name, i]));
  for (const name of ['from', 'to', 'wall_crossings', 'slab_crossings', 'wall_path_m', 'slab_path_m']) {
    if (!(name in col)) throw new Error(`장애물 행렬에 ${name} 열이 없습니다.`);
  }
  const map = new Map();
  for (let i = 1; i < lines.length; i += 1) {
    const f = lines[i].split(',');
    const a = f[col.from], b = f[col.to];
    map.set(a < b ? `${a}|${b}` : `${b}|${a}`, {
      walls: Number(f[col.wall_crossings]),
      slabs: Number(f[col.slab_crossings]),
      path_m: Number(f[col.wall_path_m]) + Number(f[col.slab_path_m])
    });
  }
  return map;
}

export function countRoles(layout) {
  const nodes = layout?.nodes || [];
  const edges = nodes.filter(n => n.role === 'edge_router' || n.role === 'relay').length;
  const terminals = nodes.filter(n => n.role === 'terminal').length;
  return { total: nodes.length, terminals, edges };
}

export function validateLayout(layout) {
  if (!layout || !Array.isArray(layout.nodes) || !layout.nodes.length) throw new Error('layout: nodes 배열이 없습니다.');
  const seen = new Set();
  for (const node of layout.nodes) {
    if (!node.address) throw new Error('layout: address가 없는 노드가 있습니다.');
    if (seen.has(node.address)) throw new Error(`layout: 주소 ${node.address}가 중복됩니다.`);
    seen.add(node.address);
    if (!['terminal', 'edge_router', 'relay'].includes(node.role)) throw new Error(`layout: ${node.address}의 role이 올바르지 않습니다.`);
    const p = node.position_m;
    if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) throw new Error(`layout: ${node.address}의 좌표가 올바르지 않습니다.`);
    if (!Number.isFinite(Number(node.floor_number))) throw new Error(`layout: ${node.address}의 floor_number가 없습니다.`);
  }
  return true;
}

const REQUIRED_CONFIG = {
  lora: ['frequency_mhz', 'spreading_factor', 'bandwidth_khz', 'coding_rate', 'preamble_symbols', 'tx_power_dbm', 'payload_bytes', 'header_bytes'],
  propagation: ['reference_loss_db_at_1m', 'path_loss_exponent', 'shadow_sigma_db', 'receiver_sensitivity_dbm', 'concrete_epsilon_real', 'concrete_conductivity_c', 'concrete_conductivity_d'],
  mesh: ['ttl', 'direct_max_distance_m', 'direct_min_mean_rssi_dbm', 'direct_max_floor_gap', 'direct_max_walls', 'direct_max_slabs', 'two_hop_max_source_to_dest_edge_m', 'two_hop_min_source_to_dest_edge_rssi_dbm', 'far_distance_m', 'far_floor_gap', 'access_edge_min_mean_rssi_dbm', 'forward_backoff_ms'],
  traffic: ['packet_interval_s', 'warmup_packets', 'start_time_s'],
  recovery: ['ack_payload_bytes', 'ack_guard_symbols', 'same_hop_retries', 'max_failover_per_hop', 'recovery_limit_s'],
  test: ['default_repeats', 'pass_mean_recovery_s', 'max_pair_draws']
};

export function validateConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('config: JSON 객체가 아닙니다.');
  for (const [section, keys] of Object.entries(REQUIRED_CONFIG)) {
    if (!config[section]) throw new Error(`config: ${section} 항목이 없습니다.`);
    for (const key of keys) {
      if (config[section][key] === undefined || config[section][key] === null) throw new Error(`config: ${section}.${key} 값이 없습니다.`);
    }
  }
  const sf = Number(config.lora.spreading_factor);
  if (!(sf >= 6 && sf <= 12)) throw new Error('config: spreading_factor는 6~12여야 합니다.');
  if (!(Number(config.traffic.packet_interval_s) > 0)) throw new Error('config: packet_interval_s는 0보다 커야 합니다.');
  if (!(Number(config.recovery.recovery_limit_s) > 0)) throw new Error('config: recovery_limit_s는 0보다 커야 합니다.');
  if (!(Number(config.mesh.ttl) >= 1)) throw new Error('config: ttl은 1 이상이어야 합니다.');
  return true;
}

// ---------------------------------------------------------------- 전파·경로 모델
// basisLayout: 장애물 행렬(BIM ray-cast)을 만들 때 쓴 기준 배치. 좌표가 다르면 벽·바닥 통과두께가
// 맞지 않으므로 시험을 막는다.
export function buildModel(layout, config, obstacles, basisLayout = null) {
  validateLayout(layout);
  validateConfig(config);
  const nodes = layout.nodes.map((n, index) => ({
    index,
    address: n.address,
    role: n.role,
    edge: n.role === 'edge_router' || n.role === 'relay',
    floor: Number(n.floor_number),
    x: Number(n.position_m.x), y: Number(n.position_m.y), z: Number(n.position_m.z)
  }));
  if (basisLayout) {
    const basis = new Map(basisLayout.nodes.map(n => [n.address, n.position_m]));
    for (const n of nodes) {
      const p = basis.get(n.address);
      if (!p) throw new Error(`배치의 ${n.address}는 BIM 장애물 행렬에 없는 노드입니다. 행렬을 다시 계산해야 시험할 수 있습니다.`);
      if (Math.abs(p.x - n.x) > 1e-3 || Math.abs(p.y - n.y) > 1e-3 || Math.abs(p.z - n.z) > 1e-3) {
        throw new Error(`배치의 ${n.address} 좌표가 BIM 장애물 행렬 기준 좌표와 다릅니다. 행렬을 다시 계산해야 시험할 수 있습니다.`);
      }
    }
  }
  const n = nodes.length;
  const timing = deriveTiming(config);
  const prop = config.propagation;
  const dist = new Float64Array(n * n);
  const rssi = new Float64Array(n * n);
  const walls = new Int32Array(n * n);
  const slabs = new Int32Array(n * n);
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const a = nodes[i], b = nodes[j];
      const key = a.address < b.address ? `${a.address}|${b.address}` : `${b.address}|${a.address}`;
      const ob = obstacles.get(key);
      if (!ob) throw new Error(`BIM 장애물 행렬에 ${a.address}–${b.address} 링크가 없습니다.`);
      const d = Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2);
      const loss = Number(prop.reference_loss_db_at_1m) + 10 * Number(prop.path_loss_exponent) * Math.log10(Math.max(1, d)) + timing.concrete_attenuation_db_per_m * ob.path_m;
      const mean = Number(config.lora.tx_power_dbm) - loss;
      dist[i * n + j] = dist[j * n + i] = d;
      rssi[i * n + j] = rssi[j * n + i] = mean;
      walls[i * n + j] = walls[j * n + i] = ob.walls;
      slabs[i * n + j] = slabs[j * n + i] = ob.slabs;
    }
  }
  return {
    nodes, n, timing, config,
    indexByAddress: new Map(nodes.map(node => [node.address, node.index])),
    terminals: nodes.filter(node => node.role === 'terminal').map(node => node.index),
    edges: nodes.filter(node => node.edge).map(node => node.index),
    dist: (i, j) => dist[i * n + j],
    rssi: (i, j) => rssi[i * n + j],
    walls: (i, j) => walls[i * n + j],
    slabs: (i, j) => slabs[i * n + j]
  };
}

const NONE = -1;
const EMPTY = new Set();

function edgeAccessScore(m, node, edge) {
  const floorGap = Math.abs(m.nodes[node].floor - m.nodes[edge].floor);
  const weakPenalty = Math.max(0, -100 - m.rssi(node, edge)) * 4;
  return m.dist(node, edge) + 18 * floorGap + 4 * m.walls(node, edge) + 8 * m.slabs(node, edge) + weakPenalty;
}

function rankedAccessEdges(m, node, excl) {
  const minRssi = Number(m.config.mesh.access_edge_min_mean_rssi_dbm);
  let scored = [];
  for (const i of m.edges) {
    if (i === node || excl.has(i)) continue;
    if (m.rssi(node, i) < minRssi) continue;
    scored.push([edgeAccessScore(m, node, i), i]);
  }
  if (!scored.length) {
    for (const i of m.edges) if (i !== node && !excl.has(i)) scored.push([edgeAccessScore(m, node, i), i]);
  }
  scored.sort((a, b) => (Math.abs(a[0] - b[0]) > 1e-9 ? a[0] - b[0] : a[1] - b[1]));
  return scored.map(item => item[1]);
}

function chooseBridgeEdge(m, from, to, excl) {
  let best = NONE, bestScore = Infinity;
  for (const i of m.edges) {
    if (i === from || i === to || excl.has(i)) continue;
    const bottleneck = Math.min(m.rssi(from, i), m.rssi(i, to));
    const score = m.dist(from, i) + m.dist(i, to) + Math.max(0, -95 - bottleneck) * 6;
    if (score < bestScore) { bestScore = score; best = i; }
  }
  return best;
}

function isLocalDirectAllowed(m, a, b) {
  const mesh = m.config.mesh;
  return m.dist(a, b) <= Number(mesh.direct_max_distance_m) &&
    m.rssi(a, b) >= Number(mesh.direct_min_mean_rssi_dbm) &&
    Math.abs(m.nodes[a].floor - m.nodes[b].floor) <= Number(mesh.direct_max_floor_gap) &&
    m.walls(a, b) <= Number(mesh.direct_max_walls) &&
    m.slabs(a, b) <= Number(mesh.direct_max_slabs);
}

// V16 ns-3 시뮬레이터(gopher-building-sim-bim-v2.cc)의 PlanRouteTo를 그대로 옮긴 것이다.
// excl에 넣은 엣지는 후보에서 뺀다(장애 인지 후 재탐색용). noDirect는 직접 전달을 건너뛴다.
export function planRoute(m, source, target, excl = EMPTY, noDirect = false) {
  if (source === target) return null;
  if (!noDirect && isLocalDirectAllowed(m, source, target)) return { nodes: [source, target], policy: 'local-direct' };
  const mesh = m.config.mesh;
  const sourceEdgeRole = m.nodes[source].edge;
  const targetEdgeRole = m.nodes[target].edge;
  const endpointDistance = m.dist(source, target);
  const floorGap = Math.abs(m.nodes[source].floor - m.nodes[target].floor);
  const farDistance = Number(mesh.far_distance_m);
  const farFloorGap = Number(mesh.far_floor_gap);
  const sourceEdges = rankedAccessEdges(m, source, excl);
  const targetEdges = rankedAccessEdges(m, target, excl);

  if (!sourceEdgeRole && !targetEdgeRole) {
    if (!targetEdges.length || !sourceEdges.length) return null;
    let destEdge = targetEdges[0];
    const forceThree = endpointDistance > farDistance || floorGap >= farFloorGap ||
      m.dist(source, destEdge) > Number(mesh.two_hop_max_source_to_dest_edge_m) ||
      m.rssi(source, destEdge) < Number(mesh.two_hop_min_source_to_dest_edge_rssi_dbm);
    if (!forceThree) return { nodes: [source, destEdge, target], policy: 'destination-edge-2hop' };
    let sourceEdge = NONE, bestPairScore = Infinity;
    const srcN = Math.min(6, sourceEdges.length), dstN = Math.min(6, targetEdges.length);
    for (let a = 0; a < srcN; a += 1) {
      for (let b = 0; b < dstN; b += 1) {
        const se = sourceEdges[a], de = targetEdges[b];
        if (se === de) continue;
        const score = edgeAccessScore(m, source, se) + 1.5 * edgeAccessScore(m, target, de) +
          0.25 * m.dist(se, de) + Math.max(0, -100 - m.rssi(se, de)) * 6;
        if (score < bestPairScore) { bestPairScore = score; sourceEdge = se; destEdge = de; }
      }
    }
    if (sourceEdge === NONE) {
      sourceEdge = sourceEdges[0];
      if (sourceEdge === destEdge && targetEdges.length > 1) destEdge = targetEdges[1];
    }
    if (sourceEdge !== destEdge) return { nodes: [source, sourceEdge, destEdge, target], policy: 'source-edge-destination-edge-3hop' };
    return { nodes: [source, destEdge, target], policy: 'destination-edge-2hop-fallback' };
  }

  if (sourceEdgeRole && !targetEdgeRole) {
    if (!targetEdges.length) return null;
    let destEdge = targetEdges[0];
    if (destEdge === source && targetEdges.length > 1) destEdge = targetEdges[1];
    const far = endpointDistance > farDistance || floorGap >= farFloorGap || m.rssi(source, destEdge) < -95;
    if (!far && destEdge !== source) return { nodes: [source, destEdge, target], policy: 'edge-to-destination-edge-2hop' };
    const bridge = chooseBridgeEdge(m, source, destEdge, excl);
    if (bridge !== NONE && bridge !== destEdge) return { nodes: [source, bridge, destEdge, target], policy: 'edge-bridge-destination-edge-3hop' };
    if (destEdge !== source) return { nodes: [source, destEdge, target], policy: 'edge-to-destination-edge-2hop-fallback' };
    return null;
  }

  if (!sourceEdgeRole && targetEdgeRole) {
    if (!sourceEdges.length) return null;
    let sourceEdge = sourceEdges[0];
    if (sourceEdge === target && sourceEdges.length > 1) sourceEdge = sourceEdges[1];
    const far = endpointDistance > farDistance || floorGap >= farFloorGap || m.rssi(sourceEdge, target) < -95;
    if (!far) return { nodes: [source, sourceEdge, target], policy: 'source-edge-to-edge-destination-2hop' };
    const bridge = chooseBridgeEdge(m, sourceEdge, target, excl);
    if (bridge !== NONE) return { nodes: [source, sourceEdge, bridge, target], policy: 'source-edge-bridge-to-edge-destination-3hop' };
    return { nodes: [source, sourceEdge, target], policy: 'source-edge-to-edge-destination-2hop-fallback' };
  }

  const bridge = chooseBridgeEdge(m, source, target, excl);
  if (bridge !== NONE) return { nodes: [source, bridge, target], policy: 'edge-backbone-2hop' };
  return null;
}

// 남은 hop 수(maxHops) 안에서 끝나는 경로를 고른다. V16 규칙 경로가 남은 hop보다 길면
// 중계 엣지 1개짜리 2-hop, 그것도 없으면 직접 전달로 줄인다.
function planWithin(m, from, target, excl, maxHops, noDirect) {
  if (maxHops < 1) return null;
  const isValid = plan => plan && plan.nodes.length - 1 <= maxHops && plan.nodes.every((v, i) => i === 0 || i === plan.nodes.length - 1 || !excl.has(v));
  const plan = planRoute(m, from, target, excl, noDirect);
  if (isValid(plan)) return plan;
  if (maxHops >= 2) {
    // 양쪽 링크가 모두 살아 있는 엣지를 V16 bridge 점수(거리 합 + 약한 링크 벌점)로 고른다.
    const relay = chooseBridgeEdge(m, from, target, excl);
    if (relay !== NONE) return { nodes: [from, relay, target], policy: 'failover-2hop' };
  }
  return { nodes: [from, target], policy: 'failover-direct' };
}

const linkKey = (a, b) => (a < b ? a * 65536 + b : b * 65536 + a);

// 우회 경로 선택(recovery.failover_selection = 'link-margin'):
// 모든 링크의 평균 RSSI가 (수신 감도 + k·σ) 이상인 경로 중 hop 수가 가장 적은 것을 고르고,
// 같으면 가장 약한 링크가 더 센 경로를 고른다. 그런 경로가 없으면 가장 약한 링크가 제일 센 경로를 쓴다.
function planByLinkMargin(m, from, target, excl, maxHops, noDirect, badLinks = null, allowBad = false, strongOnly = false) {
  const floor = Number(m.config.propagation.receiver_sensitivity_dbm) +
    Number(m.config.recovery.failover_min_margin_sigma ?? 2) * Number(m.config.propagation.shadow_sigma_db);
  let best = null;
  const isBad = nodes => {
    if (!badLinks || !badLinks.size || allowBad) return false;
    for (let i = 0; i + 1 < nodes.length; i += 1) if (badLinks.has(linkKey(nodes[i], nodes[i + 1]))) return true;
    return false;
  };
  const offer = (nodes, bottleneck) => {
    if (isBad(nodes)) return;
    const ok = bottleneck >= floor;
    const better = !best || (ok !== best.ok ? ok : (ok && nodes.length !== best.nodes.length ? nodes.length < best.nodes.length : bottleneck > best.bottleneck + 1e-9));
    if (better) best = { nodes, bottleneck, ok };
  };
  // 직접 전달은 V16 정책 그대로: 엣지가 보내는 마지막 hop이거나, 근거리 직접 조건을 만족할 때만.
  if (!noDirect && maxHops >= 1 && (m.nodes[from].edge || isLocalDirectAllowed(m, from, target))) offer([from, target], m.rssi(from, target));
  if (maxHops >= 2) {
    for (const a of m.edges) {
      if (a === from || a === target || excl.has(a)) continue;
      const r1 = m.rssi(from, a);
      offer([from, a, target], Math.min(r1, m.rssi(a, target)));
      if (maxHops < 3) continue;
      for (const b of m.edges) {
        if (b === a || b === from || b === target || excl.has(b)) continue;
        offer([from, a, b, target], Math.min(r1, m.rssi(a, b), m.rssi(b, target)));
      }
    }
  }
  if (strongOnly) return best && best.ok ? { nodes: best.nodes, policy: 'bypass-check' } : null;
  if (!best) {
    // 불량으로 기록된 링크를 빼면 남는 경로가 없을 때만 그 링크를 다시 허용한다.
    if (badLinks && badLinks.size && !allowBad) return planByLinkMargin(m, from, target, excl, maxHops, noDirect, badLinks, true);
    return maxHops >= 1 ? { nodes: [from, target], policy: 'failover-direct' } : null;
  }
  return { nodes: best.nodes, policy: 'failover-link-margin' };
}

// 시험 대상 조건(test.require_bypass_path): 장애 노드를 빼고도 모든 링크의 평균 RSSI가
// (수신 감도 + k·σ) 이상인 TTL 이내 경로가 하나라도 있는지 본다.
export function hasStrongBypass(m, source, target, failed) {
  return Boolean(planByLinkMargin(m, source, target, new Set([failed]), Number(m.config.mesh.ttl), false, null, false, true));
}

// ---------------------------------------------------------------- 이산사건 시뮬레이션
class EventQueue {
  constructor() { this.heap = []; this.seq = 0; }
  push(time, fn) {
    const item = { time, seq: this.seq++, fn };
    const h = this.heap; h.push(item);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (h[p].time < item.time || (h[p].time === item.time && h[p].seq < item.seq)) break;
      h[i] = h[p]; i = p;
    }
    h[i] = item;
  }
  pop() {
    const h = this.heap;
    if (!h.length) return null;
    const top = h[0], last = h.pop();
    if (h.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= h.length) break;
        if (c + 1 < h.length && (h[c + 1].time < h[c].time || (h[c + 1].time === h[c].time && h[c + 1].seq < h[c].seq))) c += 1;
        if (last.time < h[c].time || (last.time === h[c].time && last.seq < h[c].seq)) break;
        h[i] = h[c]; i = c;
      }
      h[i] = last;
    }
    return top;
  }
}

// 한 (송신 단말, 목적지) 쌍에 대해 정상 전달 → 장애 주입 → 회복까지 시뮬레이션한다.
// 반환: { ok:false, reason } (정상 상태 미성립 → 쌍 재추첨) 또는 { ok:true, ...측정값 }
function simulatePair(m, rng, source, target, failurePhase) {
  const cfg = m.config, T = m.timing;
  const ttl = Number(cfg.mesh.ttl);
  const interval = Number(cfg.traffic.packet_interval_s);
  const warmup = Number(cfg.traffic.warmup_packets);
  const start = Number(cfg.traffic.start_time_s);
  const limit = Number(cfg.recovery.recovery_limit_s);
  const sameHopRetries = Number(cfg.recovery.same_hop_retries);
  const maxFailover = Number(cfg.recovery.max_failover_per_hop);
  const sigma = Number(cfg.propagation.shadow_sigma_db);
  const sensitivity = Number(cfg.propagation.receiver_sensitivity_dbm);
  const backoffBase = Number(cfg.mesh.forward_backoff_ms.base);
  const backoffSpan = Number(cfg.mesh.forward_backoff_ms.span);

  const failureAt = start + warmup * interval + failurePhase * interval;
  const deadline = failureAt + limit;
  const queue = new EventQueue();
  const enabled = new Uint8Array(m.n).fill(1);
  const down = new Map();               // 노드별 이웃 테이블의 "응답 없음" 표시
  const seen = new Map();               // 중계 노드별 처리한 packetId
  const originAt = new Map();
  const deliveries = [];
  let failed = NONE, baseline = null, recovery = null, transmissions = 0, ackTimeouts = 0;

  const byMargin = cfg.recovery.failover_selection === 'link-margin';
  const notifyEnabled = Boolean(cfg.recovery.route_error_notify);
  // 장애를 아는 노드가 경로를 다시 고르는 함수. 아는 장애가 없으면 V16 계획 경로 그대로다.
  // 링크 불량 구분(recovery.distinguish_weak_links): 평균 RSSI가 충분히 센 링크에서 응답이 없으면 노드 장애로,
  // 약한 링크에서 응답이 없으면 그 링크만 불량으로 기록한다.
  const distinguish = byMargin && Boolean(cfg.recovery.distinguish_weak_links);
  const strongFloor = sensitivity + Number(cfg.recovery.failover_min_margin_sigma ?? 2) * sigma;
  const bad = new Map();               // 노드별 불량 링크 기록
  const badOf = u => { let b = bad.get(u); if (!b) { b = new Set(); bad.set(u, b); } return b; };
  const replan = (from, excl, maxHops, noDirect, known) =>
    (byMargin && known ? planByLinkMargin(m, from, target, excl, maxHops, noDirect, distinguish ? badOf(from) : null) : planWithin(m, from, target, excl, maxHops, noDirect));
  let notices = 0;
  // 경로 오류 통지: 응답 없는 이웃(downNode)을 지나온 경로를 거슬러 출발 단말까지 알린다(헤더만 담은 프레임, hop마다 1회 전송).
  const notify = (time, from, upstream, downNode, badLink = null) => {
    if (!upstream.length || !enabled[from]) return;
    const to = upstream[0];
    notices += 1;
    queue.push(time + T.ack_airtime_s, now => {
      if (!enabled[from] || !enabled[to] || !linkOk(from, to)) return;
      if (badLink === null) downOf(to).add(downNode); else badOf(to).add(badLink);
      if (m.trace) m.trace(now, badLink === null ? 'notice' : 'notice-link', -1, m.nodes[from].address, m.nodes[to].address, 0);
      if (upstream.length > 1) {
        const backoff = (backoffBase + ((to * 37) % backoffSpan)) / 1000;
        queue.push(now + backoff, later => notify(later, to, upstream.slice(1), downNode, badLink));
      }
    });
  };

  const linkOk = (a, b) => m.rssi(a, b) + (sigma > 0 ? sigma * rng.normal() : 0) >= sensitivity;
  const downOf = u => { let s = down.get(u); if (!s) { s = new Set(); down.set(u, s); } return s; };

  // copy: { packetId, path:[지나온 노드], rest:[남은 계획 노드], avoided, noDirect }
  const transmit = (time, copy, tries, failovers) => {
    const u = copy.path[copy.path.length - 1];
    const v = copy.rest[0];
    if (!enabled[u]) return;
    transmissions += 1;
    if (m.trace) m.trace(time, 'tx', copy.packetId, m.nodes[u].address, m.nodes[v].address, m.rssi(u, v));
    let acked = false;
    queue.push(time + T.data_airtime_s, now => {
      if (!enabled[u] || !enabled[v] || !linkOk(u, v)) return;
      acked = linkOk(v, u);            // v가 보낸 ACK가 u에 도착하는지
      receive(now, v, copy);
    });
    queue.push(time + T.data_airtime_s + T.ack_timeout_s, now => {
      if (acked || !enabled[u]) return;
      ackTimeouts += 1;
      if (m.trace) m.trace(now, 'ack-timeout', copy.packetId, m.nodes[u].address, m.nodes[v].address, 0);
      if (tries < sameHopRetries) { transmit(now, copy, tries + 1, failovers); return; }
      if (failovers >= maxFailover) { if (m.trace) m.trace(now, 'drop-failover-limit', copy.packetId, m.nodes[u].address, m.nodes[v].address, 0); return; }
      const avoided = copy.avoided || (failed !== NONE && v === failed && now >= failureAt);
      let noDirect = copy.noDirect;
      const linkOnly = distinguish && (v === target || m.rssi(u, v) < strongFloor);
      if (linkOnly) badOf(u).add(linkKey(u, v));
      else if (v === target) noDirect = true; else downOf(u).add(v);
      const excl = new Set(downOf(u));
      for (const visited of copy.path) excl.add(visited);
      excl.delete(target);
      const remaining = ttl - (copy.path.length - 1);
      const plan = replan(u, excl, remaining, !distinguish && noDirect && remaining >= 2, true);
      if (!plan) return;
      const next = { packetId: copy.packetId, path: copy.path, rest: plan.nodes.slice(1), avoided, noDirect };
      if (notifyEnabled && (linkOnly || v !== target) && copy.path.length > 1) {
        // 통지 프레임을 먼저 보내고(ACK와 같은 길이) 이어서 우회 재전송한다.
        notify(now, u, copy.path.slice(0, -1).reverse(), v, linkOnly ? linkKey(u, v) : null);
        queue.push(now + T.ack_airtime_s, later => transmit(later, next, 0, failovers + 1));
      } else {
        transmit(now, next, 0, failovers + 1);
      }
    });
  };

  const receive = (time, v, copy) => {
    const path = [...copy.path, v];
    if (m.trace) m.trace(time, 'rx', copy.packetId, m.nodes[copy.path[copy.path.length - 1]].address, m.nodes[v].address, 0);
    if (v === target) {
      const delivery = { time, packetId: copy.packetId, path, avoided: copy.avoided };
      deliveries.push(delivery);
      if (failed !== NONE && !recovery && time >= failureAt && !path.includes(failed) &&
          (copy.avoided || originAt.get(copy.packetId) >= failureAt)) {
        recovery = delivery;
      }
      return;
    }
    if (!m.nodes[v].edge) return;       // 단말은 중계하지 않는다
    let handled = seen.get(v); if (!handled) { handled = new Set(); seen.set(v, handled); }
    if (handled.has(copy.packetId)) { if (m.trace) m.trace(time, 'drop-duplicate', copy.packetId, m.nodes[copy.path[copy.path.length - 1]].address, m.nodes[v].address, 0); return; }
    handled.add(copy.packetId);
    const remaining = ttl - (path.length - 1);
    if (remaining < 1) return;
    let rest = copy.rest.slice(1);
    const knownDown = downOf(v);
    if (!rest.length || (rest[0] !== target && knownDown.has(rest[0])) || (distinguish && badOf(v).has(linkKey(v, rest[0])))) {
      const excl = new Set(knownDown);
      for (const visited of path) excl.add(visited);
      excl.delete(target);
      const plan = replan(v, excl, remaining, false, true);
      if (!plan) return;
      rest = plan.nodes.slice(1);
    }
    if (rest.length > remaining) { if (m.trace) m.trace(time, 'drop-ttl', copy.packetId, m.nodes[v].address, m.nodes[rest[0]].address, 0); return; }
    const backoff = (backoffBase + ((v * 37 + copy.packetId * 17) % backoffSpan)) / 1000;
    queue.push(time + T.ack_airtime_s + backoff, now => transmit(now, { packetId: copy.packetId, path, rest, avoided: copy.avoided, noDirect: false }, 0, 0));
  };

  const originate = (time, packetId) => {
    if (time > deadline || recovery) return;
    originAt.set(packetId, time);
    const excl = new Set(downOf(source));
    const plan = replan(source, excl, ttl, false, excl.size > 0 || (distinguish && badOf(source).size > 0));
    if (plan) transmit(time, { packetId, path: [source], rest: plan.nodes.slice(1), avoided: false, noDirect: false }, 0, 0);
    queue.push(time + interval, now => originate(now, packetId + 1));
  };

  queue.push(start, now => originate(now, 0));
  let abort = null;
  queue.push(failureAt, () => {
    // 장애 직전까지 실제로 목적지에 도착한 마지막 패킷의 경로가 "장애 전 경로"다.
    const last = deliveries.length ? deliveries[deliveries.length - 1] : null;
    if (!last) { abort = '정상 상태에서 목적지 수신 없음'; return; }
    const relays = last.path.slice(1, -1);
    if (!relays.length) { abort = '장애 전 경로에 중계 엣지 없음'; return; }
    const candidate = relays[rng.int(relays.length)];
    if (cfg.test.require_bypass_path && !hasStrongBypass(m, source, target, candidate)) { abort = '장애 노드를 빼면 우회 가능한 경로 없음'; return; }
    baseline = last;
    failed = candidate;
    enabled[failed] = 0;
  });

  for (;;) {
    const event = queue.pop();
    if (!event || event.time > deadline) break;
    event.fn(event.time);
    if (abort || recovery) break;
  }
  if (abort) return { ok: false, reason: abort };
  return {
    ok: true, failureAt, deadline, failed, transmissions, ackTimeouts, notices,
    prePath: baseline.path, prePacketId: baseline.packetId,
    recovered: Boolean(recovery),
    postPath: recovery ? recovery.path : null,
    recoveredAt: recovery ? recovery.time : null,
    recoveryS: recovery ? recovery.time - failureAt : null,
    recoveryPacketOriginAt: recovery ? originAt.get(recovery.packetId) : null
  };
}

const pathText = (m, path) => path.map(i => m.nodes[i].address).join(' → ');
const round6 = value => Math.round(value * 1e6) / 1e6;

// 회차 1건. 시드 하나로 송신 단말·목적지·장애 시각·장애 노드·모든 수신 성공 여부가 정해진다.
export function runTrial(m, round, seed) {
  const rng = createRng(seed);
  const maxDraws = Number(m.config.test.max_pair_draws);
  const rejected = {};
  for (let draw = 1; draw <= maxDraws; draw += 1) {
    const source = m.terminals[rng.int(m.terminals.length)];
    let target = rng.int(m.n - 1);
    if (target >= source) target += 1;
    const plan = planRoute(m, source, target);
    let reason = null, sim = null;
    if (!plan) reason = '계획 경로 없음';
    else if (plan.nodes.length < 3) reason = '직접 전달 쌍(중계 엣지 없음)';
    else {
      sim = simulatePair(m, rng, source, target, rng.uniform());
      if (!sim.ok) reason = sim.reason;
    }
    if (reason) { rejected[reason] = (rejected[reason] || 0) + 1; continue; }
    const preNodes = sim.prePath;
    return {
      round, seed,
      source: m.nodes[source].address,
      target: m.nodes[target].address,
      failed_node: m.nodes[sim.failed].address,
      failed_node_role: m.nodes[sim.failed].role,
      failed_on_pre_path: preNodes.slice(1, -1).includes(sim.failed),
      pre_path: pathText(m, preNodes),
      post_path: sim.postPath ? pathText(m, sim.postPath) : '',
      recovery_s: sim.recovered ? round6(sim.recoveryS) : null,
      success: sim.recovered,
      failure_at_s: round6(sim.failureAt),
      recovered_at_s: sim.recovered ? round6(sim.recoveredAt) : null,
      recovery_packet: sim.recovered ? (sim.recoveryPacketOriginAt >= sim.failureAt ? '장애 후 송신' : '전송 중 우회') : '',
      pair_draws: draw,
      rejected_draws: Object.entries(rejected).map(([k, v]) => `${k}×${v}`).join('; '),
      transmissions: sim.transmissions,
      ack_timeouts: sim.ackTimeouts,
      note: sim.recovered ? '' : `제한 ${m.config.recovery.recovery_limit_s}s 안에 우회 수신 없음`
    };
  }
  return {
    round, seed, source: '', target: '', failed_node: '', failed_node_role: '', failed_on_pre_path: false,
    pre_path: '', post_path: '', recovery_s: null, success: false, failure_at_s: null, recovered_at_s: null,
    recovery_packet: '', pair_draws: maxDraws, rejected_draws: Object.entries(rejected).map(([k, v]) => `${k}×${v}`).join('; '),
    transmissions: 0, ack_timeouts: 0, note: '시험 가능한 쌍을 찾지 못함'
  };
}

export function summarize(trials, config) {
  const times = trials.filter(t => t.success).map(t => t.recovery_s);
  const successes = times.length;
  const mean = successes ? times.reduce((a, b) => a + b, 0) / successes : null;
  const passMean = Number(config.test.pass_mean_recovery_s);
  const allSuccess = trials.length > 0 && successes === trials.length;
  return {
    runs: trials.length,
    successes,
    failures: trials.length - successes,
    mean_s: mean === null ? null : round6(mean),
    min_s: successes ? Math.min(...times) : null,
    max_s: successes ? Math.max(...times) : null,
    pass_mean_recovery_s: passMean,
    verdict: allSuccess && mean !== null && mean <= passMean ? '합격' : '불합격'
  };
}

// 시작 시드 N, 반복 R → 회차 k(1..R)의 시드는 N+k.
export async function runCampaign(m, { repeats, startSeed, onProgress, shouldYield } = {}) {
  const trials = [];
  for (let k = 1; k <= repeats; k += 1) {
    const trial = runTrial(m, k, startSeed + k);
    trials.push(trial);
    if (onProgress) await onProgress(trial, k, repeats);
    else if (shouldYield) await shouldYield();
  }
  return { trials, summary: summarize(trials, m.config) };
}

// ---------------------------------------------------------------- CSV
export const CSV_COLUMNS = [
  ['round', '회차'], ['seed', '시드'], ['source', '송신 단말'], ['target', '목적지'], ['failed_node', '장애 노드'],
  ['pre_path', '장애 전 경로'], ['post_path', '회복 후 경로'], ['recovery_s', '자가회복 시간(s)'], ['success', '성공 여부'],
  ['failure_at_s', '장애 시각(s)'], ['recovered_at_s', '회복 수신 시각(s)'], ['recovery_packet', '회복 패킷 구분'],
  ['pair_draws', '쌍 추첨 횟수'], ['rejected_draws', '재추첨 사유'], ['note', '비고']
];

const csvCell = value => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const fmtTime = value => (value === null || value === undefined ? '' : Number(value).toFixed(6));

export function formatCell(key, trial) {
  const value = trial[key];
  if (key === 'success') return value ? '성공' : '실패';
  if (key === 'recovery_s' || key === 'failure_at_s' || key === 'recovered_at_s') return fmtTime(value);
  return value === null || value === undefined ? '' : String(value);
}

// 본문(body)은 입력과 시드만으로 결정된다. 실행 시각은 본문 밖 꼬리줄에 따로 적어
// 같은 시드로 다시 돌렸을 때 본문과 본문 해시가 그대로 일치하는지 확인할 수 있게 한다.
export function buildCsvBody({ trials, summary, meta }) {
  const lines = [];
  const kv = (key, value) => lines.push(`${csvCell(key)},${csvCell(value)}`);
  kv('제품', PRODUCT_NAME);
  kv('시험 모듈 버전', CORE_VERSION);
  kv('시험 항목', '네트워크 자가회복 시간');
  kv('계산 방식', meta.engine || '브라우저 내 이산사건 시뮬레이션(ns-3 아님)');
  if (meta.mode) kv('통신 모드', meta.mode);
  kv('layout 파일', meta.layoutName);
  kv('layout SHA-256', meta.layoutHash);
  kv('config 파일', meta.configName);
  kv('config SHA-256', meta.configHash);
  kv('BIM 장애물 행렬 SHA-256', meta.obstacleHash);
  kv('노드 수(전체/단말/엣지)', `${meta.counts.total}/${meta.counts.terminals}/${meta.counts.edges}`);
  kv('반복 횟수', summary.runs);
  kv('시작 시드 N', meta.startSeed);
  kv('회차 시드 규칙', '회차 k의 시드 = N + k');
  kv('시험 대상 쌍 조건', meta.pairCondition || '');
  lines.push('');
  lines.push(CSV_COLUMNS.map(c => csvCell(c[1])).join(','));
  for (const trial of trials) lines.push(CSV_COLUMNS.map(c => csvCell(formatCell(c[0], trial))).join(','));
  lines.push('');
  kv('수행 횟수', summary.runs);
  kv('성공 횟수', summary.successes);
  kv('실패 횟수', summary.failures);
  kv('평균 자가회복 시간(s) · 성공 회차 기준', fmtTime(summary.mean_s));
  kv('최솟값(s)', fmtTime(summary.min_s));
  kv('최댓값(s)', fmtTime(summary.max_s));
  kv('판정 기준', `평균 ≤ ${Number(summary.pass_mean_recovery_s).toFixed(1)} s 이고 전 회차 성공`);
  kv('판정', summary.verdict);
  return lines.join('\r\n') + '\r\n';
}

// program: 시험 프로그램 식별 정보 [[항목, 값], ...]. 단일 시험 앱에서만 붙는다. 본문 해시 밖이다.
export function buildCsv(body, bodyHash, runAt, program = []) {
  const cell = value => (/[",\r\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value));
  const extra = program.map(([label, value]) => `${cell(label)},${cell(value)}\r\n`).join('');
  return '﻿' + body + `결과 본문 SHA-256(이 줄과 실행 시각 제외),${bodyHash}\r\n실행 시각,${runAt}\r\n` + extra;
}

export function pairConditionText(config) {
  const base = '중계 엣지를 거치고 정상 상태에서 목적지 수신이 확인된 쌍';
  if (!config.test.require_bypass_path) return base;
  const floor = Number(config.propagation.receiver_sensitivity_dbm) + Number(config.recovery.failover_min_margin_sigma ?? 2) * Number(config.propagation.shadow_sigma_db);
  return `${base} 중, 장애 노드를 빼고도 모든 링크의 평균 RSSI가 ${floor} dBm 이상인 TTL 이내 경로가 있는 쌍. 조건 밖의 쌍은 같은 시드에서 재추첨`;
}
