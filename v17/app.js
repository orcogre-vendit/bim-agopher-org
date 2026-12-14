import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const FLOOR_DATA = [
  { number: -3, label: '지하 3층', elevation: -11.49, top: -8.25, centerX: 2.4, centerZ: 49.0 },
  { number: -2, label: '지하 2층', elevation: -8.2, top: -4.95, centerX: 0.6, centerZ: 49.3 },
  { number: -1, label: '지하 1층', elevation: -4.9, top: -1.15, centerX: 2.4, centerZ: 49.5 },
  { number: 1, label: '1층', elevation: 0.9, top: 4.0, centerX: 7.7, centerZ: 14.9 },
  { number: 2, label: '2층', elevation: 4.0, top: 6.8, centerX: 7.7, centerZ: 14.9 },
  { number: 3, label: '3층', elevation: 6.8, top: 9.6, centerX: 7.7, centerZ: 14.9 },
  { number: 4, label: '4층', elevation: 9.6, top: 12.4, centerX: 7.7, centerZ: 14.9 },
  { number: 5, label: '5층', elevation: 12.4, top: 15.2, centerX: 7.7, centerZ: 14.9 },
  { number: 6, label: '6층', elevation: 15.2, top: 18.0, centerX: 7.7, centerZ: 14.9 },
  { number: 7, label: '7층', elevation: 18.0, top: 20.8, centerX: 7.7, centerZ: 14.9 },
  { number: 8, label: '8층', elevation: 20.8, top: 23.6, centerX: 7.7, centerZ: 14.9 },
  { number: 9, label: '9층', elevation: 23.6, top: 26.4, centerX: 7.7, centerZ: 14.9 },
  { number: 10, label: '10층', elevation: 26.4, top: 29.2, centerX: 7.7, centerZ: 14.9 }
];

const ROLE_META = {
  terminal: { label: '단말', editLabel: '단말', prefix: 'T', start: 0x00, height: 1.2, color: 0x18bfff },
  relay: { label: '릴레이', editLabel: '릴레이', prefix: 'R', start: 0x00, height: 1.8, color: 0xffad32 },
  edge_router: { label: '엣지 라우터', editLabel: '엣지 라우터', prefix: 'P', start: 0x10, height: 1.8, color: 0xf23851 }
};

function isRelayCapable(node) {
  return node.role === 'relay' || node.role === 'edge_router' || node.capabilities?.includes('relay');
}

function capabilitiesForRole(role) {
  if (role === 'edge_router') return ['relay', 'gateway'];
  if (role === 'relay') return ['relay'];
  return ['source'];
}

function zoneForNode(node){
  return Number(node?.floor_number)<0 && Number(node?.position_m?.y)<ZONE_BOUNDARY_IFC_Y_M ? 'parking' : 'main';
}
function zoneIncludesNode(node,zone=activeZone){ return zone==='full' || zoneForNode(node)===zone; }
function zoneLabel(zone=activeZone){ return zone==='main'?'본 건물':zone==='parking'?'지하주차장':'전체 통합망'; }
function zoneClippingPlanes(){
  // IFC Y -> GLB Z=-Y. Boundary IFC Y=-31 m therefore GLB Z=31 m.
  if(activeZone==='main') return [new THREE.Plane(new THREE.Vector3(0,0,-1),31.0)];
  if(activeZone==='parking') return [new THREE.Plane(new THREE.Vector3(0,0,1),-31.0),new THREE.Plane(new THREE.Vector3(0,-1,0),0.8)];
  return [];
}

const ui = Object.fromEntries([
  'modelStatus','floorBadge','floorSelect','renderMode','fitView','zoneMain','zoneParking','zoneStatus','zoneComparisonRows','modeNetwork','modeHeatmap','modeProbability','modeRoute',
  'heatLegend','heatFloorLabel','heatSampleCount','playbackPanel','packetLabel','playButton','speedSelect','packetSlider',
  'progressSlider','timeLabel','routeDataset','routeViewSingle','routeViewAll','singleRouteControls','routeStats','reachTargetSelect','reachCount','reachHop1','reachHop2','reachHop3','reachNone','reachMeanPdr',
  'viewport','loading','viewerModeLabel','routeToast','metricNodes','metricNodesSub','metricPdr','metricLatency','metricRecovery',
  'radioFreq','radioSf','radioBw','radioPower','trafficTtl','propagationType','nodeEmpty','nodeDetail','selectedRole',
  'selectedAddress','selectedLabel','selectedSwatch','selectedFloor','selectedPosition','selectedGateway','selectedRssi','selectedMargin',
  'scenarioMode','scenarioSource','scenarioTarget','scenarioDescription',
  'openResults','openResultsInline','closeResults','resultsDrawer','summaryKpis','pdrGaugeBar','pdrGaugeValue','pdrDefinition',
  'provisionalGates','modelWarning','baselineMetricTable','coverageSummary','floorCoverageRows','gatewayRows','spatialPdrNote',
  'routeTableCount','routeSearch','routeTableDataset','packetRouteRows','routePrev','routeNext','routePage','pathFrequency','autoplayStatus',
  'recoverySummary','recoveryBars','recoveryRows','metricLoss','metricDelivered','metricDeliveredSub','metricTraces','heatLegendMin','heatLegendMax','heatFieldBasis','heatMetricTitle','heatModelBadge','heatGradient','heatLegendBands','heatNote',
  'editStateBadge','terminalCount','relayCount','edgeCount','addMode','placementValidation','downloadJson','downloadCsv','importJson','resetPlacement',
  'editNodeLabel','coordX','coordY','coordZ','applyCoordinates','deleteNode','concreteEpsilon','concreteSigma','concreteAttenuation','selectedWalls','selectedWallThickness','selectedSlabs','selectedSlabThickness','selectedStructureLoss','selectedReach','selectedLinkTable','selectedHopAvg','selectedWeakestRssi','wallLoss','slabLoss','shadowSigma','rxSensitivity','rfModelSummary','heatPathLossValue','heatWallLossValue','heatSlabLossValue','heatSensitivityValue','heatEquation'
].map(id => [id, document.getElementById(id)]));

let placement;
let initialPlacement;
let manifest;
let coverage;
let routeCatalog = {schema:'gopher-route-catalog-v16', raw_ordered_pairs:0, unique_path_count:0, route_class_counts:{}, routes:[]};
let floorMeshSummary = null;
let reachabilityManifest=null;
let reachabilityLoaded=false;
let zoneSummary=null;
let activeZone='full';
const scenarioDataCache=new Map();
const ZONE_BOUNDARY_IFC_Y_M=-31.0;
let reachSourceData=null;
let reachSourceAddress=null;
let reachTargetAddress=null;
const reachabilityCache=new Map();
let performance;
let rfPrecheck;
let rfLinksData;
let rfLinks=[];
let allPairLinks=[];
let allPairLinkMap=new Map();
let meshAdjacency=new Map();
const preferredMeshRouteCache=new Map();
const MESH_POLICY={directMaxDistanceM:15,directMinRssiDbm:-80,directMaxFloorGap:0,relayLinkMinRssiDbm:-110,relayLinkMinReach:0.50,relayLinkMaxDistanceM:60,farDistanceM:45,farFloorGap:2,maxHops:3};
let spatialSweep=null;
let v9RouteCatalogLoaded=false;
let rfLinksByTerminal=new Map();
let rfLinksByEdge=new Map();
let heatMetric='rssi';
let nodes = [];
let routeTablePage = 0;
const ROUTE_PAGE_SIZE = 50;
let mode = 'network';
let selectedAddress = null;
let routePool = [];
let currentRouteIndex = 0;
let routeView = 'all';
let playing = false;
let routeAutoplay = false;
let routePlaylist = [];
let routePlaylistIndex = 0;
const ROUTE_AUTOPLAY_GAP_S = 0.30;
let elapsedSeconds = 0;
let lastTickMs = null;
let pulse = null;
let pulseModels = [];
let routeSegments = [];
let failedHalo = null;
let heatmapMesh = null;
let selectedEditRole = 'terminal';
let addMode = false;
let draggingNode = false;
let dragPointerId = null;
let nodeDragMoved = false;
let placementDirty = false;
const heatmapCache = new Map();

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x344b5b);
scene.fog = null;

const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 1200);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.localClippingEnabled = true;
renderer.shadowMap.enabled = false;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
ui.viewport.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.maxDistance = 330;
controls.minDistance = 6;

scene.add(new THREE.HemisphereLight(0xffffff, 0x7b8791, 2.35));
const sun = new THREE.DirectionalLight(0xfff7e8, 2.15);
sun.position.set(56, 92, 64);
sun.castShadow = false;
sun.target.position.set(0, 10, 42);
scene.add(sun, sun.target);

const buildingGroup = new THREE.Group();
const nodeGroup = new THREE.Group();
const overlayGroup = new THREE.Group();
scene.add(buildingGroup, nodeGroup, overlayGroup);

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(210, 210),
  new THREE.MeshBasicMaterial({ color: 0x263b49, transparent: true, opacity: 0.92 })
);
ground.rotation.x = -Math.PI / 2;
ground.position.y = -11.54;
ground.receiveShadow = false;
scene.add(ground);

const grid = new THREE.GridHelper(200, 40, 0x718a9a, 0x425968);
grid.position.y = -11.52;
grid.material.transparent = true;
grid.material.opacity = 0.28;
scene.add(grid);

const markerByAddress = new Map();
const buildingMeshes = [];
const slabMeshes = [];
const floorFootprintCache = new Map();
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();

function ifcToGlb(position) {
  return new THREE.Vector3(position.x, position.z, -position.y);
}

function roleGeometry(role) {
  if (role === 'edge_router') return new THREE.BoxGeometry(1.15, 1.15, 1.15);
  if (role === 'relay') return new THREE.CylinderGeometry(0.5, 0.5, 1.35, 14);
  return new THREE.SphereGeometry(0.34, 16, 12);
}

function createMarker(node) {
  const meta = ROLE_META[node.role] || ROLE_META.terminal;
  const material = new THREE.MeshStandardMaterial({
    color: meta.color,
    emissive: 0x000000,
    roughness: 0.32,
    metalness: 0.08
  });
  const marker = new THREE.Mesh(roleGeometry(node.role), material);
  marker.position.copy(ifcToGlb(node.position_m));
  marker.userData.address = node.address;
  marker.castShadow = false;
  marker.receiveShadow = false;

  const ring = new THREE.Mesh(
    marker.geometry.clone(),
    new THREE.MeshBasicMaterial({ color: 0x07131f, wireframe: true, transparent: true, opacity: 0.88, depthTest: false })
  );
  ring.scale.setScalar(1.12);
  ring.raycast = () => {};
  marker.add(ring);

  nodeGroup.add(marker);
  markerByAddress.set(node.address, marker);
}

function resetMarkerAppearance() {
  const selected = selectedAddress;
  for (const node of nodes) {
    const marker = markerByAddress.get(node.address);
    if (!marker) continue;
    const meta = ROLE_META[node.role] || ROLE_META.terminal;
    marker.material.color.setHex(meta.color);
    marker.material.emissive.setHex(0x000000);
    marker.material.transparent = false;
    marker.material.opacity = 1;
    marker.scale.setScalar(node.address === selected ? 1.45 : 1);
  }
}

function rssiRgb(rssi) {
  const stops=[{v:-125,c:[190,42,55]},{v:-115,c:[227,60,77]},{v:-100,c:[255,138,50]},{v:-85,c:[240,216,78]},{v:-70,c:[51,202,122]},{v:-55,c:[28,197,232]},{v:-35,c:[31,99,233]}];
  const value=Number.isFinite(rssi)?rssi:-125;if(value<=stops[0].v)return stops[0].c;if(value>=stops.at(-1).v)return stops.at(-1).c;
  for(let i=0;i<stops.length-1;i++){const a=stops[i],b=stops[i+1];if(value>=a.v&&value<=b.v){const t=(value-a.v)/(b.v-a.v);return a.c.map((ch,j)=>Math.round(ch+(b.c[j]-ch)*t));}}return stops.at(-1).c;
}
function probabilityRgb(probability){const p=THREE.MathUtils.clamp(Number(probability)||0,0,1);const stops=[{v:0,c:[190,42,55]},{v:.5,c:[227,60,77]},{v:.8,c:[255,138,50]},{v:.95,c:[240,216,78]},{v:.99,c:[51,202,122]},{v:1,c:[31,99,233]}];for(let i=0;i<stops.length-1;i++){const a=stops[i],b=stops[i+1];if(p>=a.v&&p<=b.v){const t=(p-a.v)/Math.max(1e-9,b.v-a.v);return a.c.map((ch,j)=>Math.round(ch+(b.c[j]-ch)*t));}}return stops.at(-1).c;}
function heatValueRgb(value){return heatMetric==='probability'?probabilityRgb(value):rssiRgb(value);}

function floorFootprint(floorNumber) {
  if (floorFootprintCache.has(floorNumber)) return floorFootprintCache.get(floorNumber);
  const floor = FLOOR_DATA.find(item => item.number === floorNumber);
  if (!floor || !slabMeshes.length) return null;

  buildingGroup.updateMatrixWorld(true);
  const triangles = [];
  const triangleBounds = [];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const targetY = floor.elevation;
  const yTolerance = 0.32;

  for (const mesh of slabMeshes) {
    const geometry = mesh.geometry;
    const position = geometry?.getAttribute?.('position');
    if (!position) continue;
    const index = geometry.index;
    const triangleCount = index ? index.count / 3 : position.count / 3;

    for (let tri = 0; tri < triangleCount; tri++) {
      const ia = index ? index.getX(tri * 3) : tri * 3;
      const ib = index ? index.getX(tri * 3 + 1) : tri * 3 + 1;
      const ic = index ? index.getX(tri * 3 + 2) : tri * 3 + 2;
      a.fromBufferAttribute(position, ia).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(position, ib).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(position, ic).applyMatrix4(mesh.matrixWorld);

      const meanY = (a.y + b.y + c.y) / 3;
      const ySpread = Math.max(a.y, b.y, c.y) - Math.min(a.y, b.y, c.y);
      if (Math.abs(meanY - targetY) > yTolerance || ySpread > 0.08) continue;

      const area2d = Math.abs((b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z)) * 0.5;
      if (area2d < 0.002) continue;

      const points = [
        { x: a.x, z: a.z },
        { x: b.x, z: b.z },
        { x: c.x, z: c.z }
      ];
      triangles.push(points);
      triangleBounds.push({
        minX: Math.min(points[0].x, points[1].x, points[2].x),
        maxX: Math.max(points[0].x, points[1].x, points[2].x),
        minZ: Math.min(points[0].z, points[1].z, points[2].z),
        maxZ: Math.max(points[0].z, points[1].z, points[2].z)
      });
      for (const p of points) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      }
    }
  }

  if (!triangles.length || ![minX,maxX,minZ,maxZ].every(Number.isFinite)) return null;
  const pad = 0.06;
  const result = {
    triangles,
    triangleBounds,
    bounds: { minX: minX-pad, maxX: maxX+pad, minZ: minZ-pad, maxZ: maxZ+pad }
  };
  floorFootprintCache.set(floorNumber, result);
  return result;
}

function buildFootprintMask(footprint, size) {
  const { minX, maxX, minZ, maxZ } = footprint.bounds;
  const width = Math.max(0.001, maxX - minX);
  const depth = Math.max(0.001, maxZ - minZ);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = '#fff';

  for (const tri of footprint.triangles) {
    ctx.beginPath();
    tri.forEach((p, index) => {
      const px = (p.x - minX) / width * (size - 1);
      const py = (maxZ - p.z) / depth * (size - 1);
      if (index === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fill();
  }
  return ctx.getImageData(0, 0, size, size).data;
}


function pointInTriangleXZ(x, z, tri) {
  const [a, b, c] = tri;
  const v0x = c.x - a.x, v0z = c.z - a.z;
  const v1x = b.x - a.x, v1z = b.z - a.z;
  const v2x = x - a.x, v2z = z - a.z;
  const dot00 = v0x * v0x + v0z * v0z;
  const dot01 = v0x * v1x + v0z * v1z;
  const dot02 = v0x * v2x + v0z * v2z;
  const dot11 = v1x * v1x + v1z * v1z;
  const dot12 = v1x * v2x + v1z * v2z;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-12) return false;
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  return u >= -1e-5 && v >= -1e-5 && (u + v) <= 1.00001;
}

function pointInFootprint(x, z, footprint) {
  if (!footprint) return true;
  const triangles = footprint.triangles;
  const bounds = footprint.triangleBounds || [];
  for (let i = 0; i < triangles.length; i++) {
    const tri = triangles[i];
    const box = bounds[i];
    if (box && (x < box.minX - 1e-4 || x > box.maxX + 1e-4 || z < box.minZ - 1e-4 || z > box.maxZ + 1e-4)) continue;
    if (pointInTriangleXZ(x, z, tri)) return true;
  }
  return false;
}

function interpolatedHeatValueAt(x,z,samples){const power=1.6,softening2=4;let weighted=0,weightSum=0;for(const sample of samples){const dx=x-sample.x,dz=z-sample.z,d2=dx*dx+dz*dz,w=1/Math.pow(d2+softening2,power/2);weighted+=sample.value*w;weightSum+=w;}return weighted/Math.max(weightSum,1e-9);}
function pushHeatVertex(positions,colors,x,y,z,samples){positions.push(x,y,z);const value=interpolatedHeatValueAt(x,z,samples);const [r,g,b]=heatValueRgb(value);colors.push(r/255,g/255,b/255);}

function buildFootprintOutline(footprint, floorY) {
  if (!footprint) return null;
  const edgeMap = new Map();
  const q = n => Math.round(n * 1000) / 1000;
  const pointKey = p => `${q(p.x)},${q(p.z)}`;
  for (const tri of footprint.triangles) {
    for (const [a, b] of [[tri[0],tri[1]],[tri[1],tri[2]],[tri[2],tri[0]]]) {
      const ka = pointKey(a), kb = pointKey(b);
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const existing = edgeMap.get(key);
      if (existing) existing.count += 1;
      else edgeMap.set(key, { count: 1, a: {x:a.x,z:a.z}, b: {x:b.x,z:b.z} });
    }
  }
  const points = [];
  for (const edge of edgeMap.values()) {
    if (edge.count !== 1) continue;
    points.push(edge.a.x, floorY + 0.105, edge.a.z, edge.b.x, floorY + 0.105, edge.b.z);
  }
  if (!points.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  const material = new THREE.LineBasicMaterial({ color: 0xe9fbff, transparent: true, opacity: 0.96, depthTest: false });
  const lines = new THREE.LineSegments(geometry, material);
  lines.renderOrder = 18;
  lines.raycast = () => {};
  return lines;
}

function clearOverlay() {
  while (overlayGroup.children.length) {
    const object = overlayGroup.children.pop();
    object.geometry?.dispose?.();
    if (Array.isArray(object.material)) object.material.forEach(material => material?.dispose?.());
    else object.material?.dispose?.();
  }
  pulse = null;
  pulseModels = [];
  routeSegments = [];
  failedHalo = null;
  heatmapMesh = null;
}

function setMode(nextMode) {
  mode = nextMode;
  if (mode !== 'network' && addMode) {
    addMode = false;
    ui.addMode.setAttribute('aria-pressed', 'false');
    ui.addMode.textContent = '노드 추가 모드';
    controls.enabled = true;
    ui.editStateBadge.textContent = placementDirty ? '수정됨' : '보기';
    ui.editStateBadge.classList.toggle('dirty', placementDirty);
    ui.editStateBadge.classList.remove('editing');
  }
  clearOverlay();
  resetMarkerAppearance();
  ui.modeNetwork.classList.toggle('active', mode === 'network');
  ui.modeHeatmap.classList.toggle('active',mode==='heatmap');
  ui.modeProbability.classList.toggle('active',mode==='probability');
  ui.modeRoute.classList.toggle('active',mode==='route');
  ui.heatLegend.hidden=!(mode==='heatmap'||mode==='probability');
  ui.playbackPanel.hidden = mode !== 'route';
  ui.routeToast.hidden = mode !== 'route';

  if (mode === 'network') {
    playing = false;
    ui.viewerModeLabel.textContent = '통신 노드';
    ui.scenarioMode.textContent = '기본 배치';
    ui.scenarioSource.textContent = `${reachabilityManifest?.node_count??nodes.filter(n=>zoneIncludesNode(n)).length} nodes`;
    ui.scenarioTarget.textContent = 'BIM placement';
    ui.scenarioDescription.textContent = `${zoneLabel()}의 단말과 엣지 라우터 배치를 표시합니다. 본 건물/지하주차장 모드는 해당 구역 독립 ns-3 결과와 연결됩니다.`;
    updateMetrics(coverage);
  } else if(mode==='heatmap'||mode==='probability'){
    playing=false;heatMetric=mode==='probability'?'probability':'rssi';populateHeatFieldBasis();ui.renderMode.value='xray';applyRenderMode();ui.viewerModeLabel.textContent=heatMetric==='probability'?'BIM RF 분석 도달확률':'BIM 콘크리트 감쇠 RSSI 분포';applyHeatmap(true);
  } else {
    ui.floorSelect.value = 'all';
    updateFloorVisibility(false);
    ui.renderMode.value = 'xray';
    applyRenderMode();
    ui.viewerModeLabel.textContent = reachabilityLoaded?'TTL=3 목적지 지향형 메쉬':'V16 목적지별 경로 실험 필요';
    elapsedSeconds = 0;
    lastTickMs = null;
    renderRoute();
  }
}

function rebuildRfLinkMaps(){rfLinksByTerminal=new Map();rfLinksByEdge=new Map();for(const link of rfLinks){if(!rfLinksByTerminal.has(link.terminal))rfLinksByTerminal.set(link.terminal,[]);if(!rfLinksByEdge.has(link.edge))rfLinksByEdge.set(link.edge,[]);rfLinksByTerminal.get(link.terminal).push(link);rfLinksByEdge.get(link.edge).push(link);}}
function populateHeatFieldBasis(){
  const floorNumber=Number(ui.floorSelect.value),current=ui.heatFieldBasis.value||'best-all';
  const options=[['best-all','최강 엣지 · 전체 54개 중 best link'],['best-floor','동일 층 최강 엣지 · floor-local best']];
  const edgeNodeMap=new Map(nodes.filter(n=>n.role==='edge_router').map(n=>[n.address,n]));const edges=(rfPrecheck?.edge_routers||[]).filter(e=>(!Number.isFinite(floorNumber)||Number(e.floor_number)===floorNumber)&&zoneIncludesNode(edgeNodeMap.get(e.address)||{floor_number:e.floor_number,position_m:{y:0}})).sort((a,b)=>Number(a.floor_number)-Number(b.floor_number)||a.address.localeCompare(b.address));
  for(const edge of edges) options.push([edge.address,`${edge.address} · ${edge.floor_number>0?edge.floor_number+'F':'B'+Math.abs(edge.floor_number)} · ${edge.label||'Edge Router'}`]);
  ui.heatFieldBasis.innerHTML='';
  for(const [value,label] of options){const o=document.createElement('option');o.value=value;o.textContent=label;ui.heatFieldBasis.appendChild(o);}
  ui.heatFieldBasis.value=options.some(([v])=>v===current)?current:'best-all';
}
function rfSamplesForFloor(floorNumber){const basis=ui.heatFieldBasis.value||'best-all',sourceNodes=initialPlacement?.nodes||nodes;return sourceNodes.filter(n=>n.role==='terminal'&&Number(n.floor_number)===floorNumber&&zoneIncludesNode(n)).map(node=>{const links=rfLinksByTerminal.get(node.address)||[];let candidates=links;if(basis==='best-floor')candidates=links.filter(l=>Number(l.edge_floor)===floorNumber);else if(basis!=='best-all')candidates=links.filter(l=>l.edge===basis);if(!candidates.length)return null;const link=candidates.reduce((best,row)=>!best||row.mean_rssi_dbm>best.mean_rssi_dbm?row:best,null),p=ifcToGlb(node.position_m);return{address:node.address,x:p.x,z:p.z,value:heatMetric==='probability'?Number(link.analytical_reach_probability):Number(link.mean_rssi_dbm),rssi:Number(link.mean_rssi_dbm),probability:Number(link.analytical_reach_probability),edge:link.edge,wall_crossings:Number(link.wall_crossings),slab_crossings:Number(link.slab_crossings),structural_loss_db:Number(link.structural_loss_db),wall_path_m:Number(link.wall_path_m||0),slab_path_m:Number(link.slab_path_m||0),distance_m:Number(link.distance_m)};}).filter(Boolean);}
function heatLegendHtml(){return heatMetric==='probability'?[['매우 낮음','<50%'],['낮음','50–80%'],['주의','80–95%'],['높음','95–99%'],['매우 높음','≥99%']]:[['매우 약함','< −115'],['약함','−115~−100'],['보통','−100~−85'],['양호','−85~−70'],['매우 강함','≥ −70 dBm']];}
function updateHeatLegend(surface){
  const probability=heatMetric==='probability';
  ui.heatMetricTitle.textContent=probability?'RF 도달확률 · 분석값':'RSSI · dBm';
  ui.heatGradient.classList.toggle('prob-gradient',probability);
  ui.heatLegendMin.textContent=probability?'낮은 도달확률':'약한 RSSI';
  ui.heatLegendMax.textContent=probability?'높은 도달확률':'강한 RSSI';
  ui.heatLegendBands.innerHTML=heatLegendHtml().map(([label,range])=>`<div class="heat-band"><b>${label}</b><span>${range}</span></div>`).join('');
  const values=surface.samples.map(s=>s.value).filter(Number.isFinite),min=Math.min(...values),max=Math.max(...values);
  const scope=ui.floorSelect.value==='all'?`전체 ${FLOOR_DATA.length}개 층 · 단말 ${surface.samples.length}개`:`현재 층 단말 ${surface.samples.length}개`;
  ui.heatNote.textContent=probability?`${scope}에서 평균 RSSI와 음영 변동 σ=${rfPrecheck.model.shadow_sigma_db} dB를 이용해 도달확률을 계산합니다. 실제 ns-3 PDR과는 별도 값입니다. 범위 ${(min*100).toFixed(5)}–${(max*100).toFixed(5)}%.`:`${scope}의 링크 RSSI를 바닥면에 보간합니다. BIM ray가 콘크리트 내부를 통과한 실제 길이와 ITU-R P.2040 기반 감쇠율 ${Number(rfPrecheck.model.concrete_attenuation_db_per_m).toFixed(2)} dB/m를 반영합니다. 계산 범위 ${min.toFixed(1)}–${max.toFixed(1)} dBm.`;
}
function buildHeatmapSurface(floorNumber){const basis=ui.heatFieldBasis.value||'best-all',cacheKey=`${floorNumber}|${heatMetric}|${basis}`;if(heatmapCache.has(cacheKey))return heatmapCache.get(cacheKey);const samples=rfSamplesForFloor(floorNumber);if(!samples.length)return null;const footprint=floorFootprint(floorNumber);let bounds;if(footprint)bounds=footprint.bounds;else{const margin=floorNumber<0?8:6;bounds={minX:Math.min(...samples.map(s=>s.x))-margin,maxX:Math.max(...samples.map(s=>s.x))+margin,minZ:Math.min(...samples.map(s=>s.z))-margin,maxZ:Math.max(...samples.map(s=>s.z))+margin};}const{minX,maxX,minZ,maxZ}=bounds,width=Math.max(.001,maxX-minX),depth=Math.max(.001,maxZ-minZ),floor=FLOOR_DATA.find(i=>i.number===floorNumber),floorY=(floor?.elevation??0)+.07,targetCell=.72,nx=THREE.MathUtils.clamp(Math.ceil(width/targetCell),48,190),nz=THREE.MathUtils.clamp(Math.ceil(depth/targetCell),48,190),dx=width/nx,dz=depth/nz,positions=[],colors=[];for(let iz=0;iz<nz;iz++){const z0=minZ+iz*dz,z1=z0+dz,zc=(z0+z1)*.5;for(let ix=0;ix<nx;ix++){const x0=minX+ix*dx,x1=x0+dx,xc=(x0+x1)*.5;if(!pointInFootprint(xc,zc,footprint))continue;const ifcY=-zc;if(activeZone==='parking' && !(floorNumber<0 && ifcY<ZONE_BOUNDARY_IFC_Y_M))continue;if(activeZone==='main' && floorNumber<0 && ifcY<ZONE_BOUNDARY_IFC_Y_M)continue;pushHeatVertex(positions,colors,x0,floorY,z0,samples);pushHeatVertex(positions,colors,x1,floorY,z0,samples);pushHeatVertex(positions,colors,x1,floorY,z1,samples);pushHeatVertex(positions,colors,x0,floorY,z0,samples);pushHeatVertex(positions,colors,x1,floorY,z1,samples);pushHeatVertex(positions,colors,x0,floorY,z1,samples);}}const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));geometry.computeBoundingSphere();const material=new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,opacity:.82,depthWrite:false,depthTest:true,side:THREE.DoubleSide,toneMapped:false,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1}),mesh=new THREE.Mesh(geometry,material);mesh.renderOrder=12;mesh.raycast=()=>{};const outline=buildFootprintOutline(footprint,floor?.elevation??0),result={mesh,outline,samples,bounds:{minX,maxX,minZ,maxZ,width,depth},footprintMatched:Boolean(footprint),grid:{nx,nz,cell_m:Math.max(dx,dz)},basis};heatmapCache.set(cacheKey,result);return result;}
function applyHeatmap(frame=false){
  clearOverlay();
  resetMarkerAppearance();
  populateHeatFieldBasis();
  const showAll=ui.floorSelect.value==='all';
  const floorNumbers=showAll?FLOOR_DATA.map(f=>f.number):[Number(ui.floorSelect.value)].filter(Number.isFinite);
  const surfaces=[];
  for(const floorNumber of floorNumbers){
    const surface=buildHeatmapSurface(floorNumber);
    if(!surface) continue;
    surfaces.push({floorNumber,surface});
    const cloned=new THREE.Mesh(surface.mesh.geometry.clone(),surface.mesh.material.clone());
    cloned.renderOrder=surface.mesh.renderOrder;cloned.raycast=()=>{};overlayGroup.add(cloned);
    if(surface.outline){const outline=new THREE.LineSegments(surface.outline.geometry.clone(),surface.outline.material.clone());outline.material.opacity=showAll?.54:.70;outline.renderOrder=surface.outline.renderOrder;outline.raycast=()=>{};overlayGroup.add(outline);}
  }
  if(!surfaces.length)return;
  const visibleFloors=new Set(floorNumbers);
  for(const node of nodes){
    const marker=markerByAddress.get(node.address);if(!marker||!visibleFloors.has(Number(node.floor_number)))continue;
    if(node.role==='terminal'){marker.scale.setScalar(node.address===selectedAddress?1.25:.58);marker.material.color.setHex(0xf5fbff);marker.material.emissive.setHex(0x21476d);marker.material.emissive.multiplyScalar(.28);}else marker.scale.setScalar(node.address===selectedAddress?1.55:1.02);
  }
  const allSamples=surfaces.flatMap(x=>x.surface.samples);
  const basisLabel=ui.heatFieldBasis.options[ui.heatFieldBasis.selectedIndex]?.textContent||'best link';
  ui.heatFloorLabel.textContent=showAll?`전체 ${surfaces.length}개 층`:(FLOOR_DATA.find(i=>i.number===floorNumbers[0])?.label||`${floorNumbers[0]}F`);
  ui.heatSampleCount.textContent=`${allSamples.length}개 단말 · ${basisLabel}`;
  updateHeatLegend({samples:allSamples});
  ui.scenarioMode.textContent=heatMetric==='probability'?'RF 도달확률':'RSSI 분포';
  ui.scenarioSource.textContent=basisLabel;
  ui.scenarioTarget.textContent=showAll?'전체 건물 · 13개 층':ui.heatFloorLabel.textContent;
  ui.scenarioDescription.textContent='BIM RF 모델은 거리 감쇠와 콘크리트 벽·바닥 통과 감쇠를 합산합니다. 히트맵은 전 층을 동시에 볼 수 있으며 PDR은 ns-3 반복 전송 결과와 구분하여 표시합니다.';
  updateMetrics();
  if(frame){if(showAll)frameView();else frameHeatmap(surfaces[0].surface);}
}
function frameHeatmap(surface = null) {
  const floorNumber = Number(ui.floorSelect.value);
  const floor = FLOOR_DATA.find(item => item.number === floorNumber);
  const data = surface || buildHeatmapSurface(floorNumber);
  if (!floor || !data) return;
  const { minX, maxX, minZ, maxZ } = data.bounds;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const span = Math.max(maxX - minX, maxZ - minZ);
  camera.position.set(cx, floor.elevation + Math.max(48, span * .78), cz + span * .20);
  controls.target.set(cx, floor.elevation, cz);
  controls.update();
}

function currentRoute() {
  return routePool[currentRouteIndex] || null;
}

function pathForRoute(route) {
  if (Array.isArray(route?.path) && route.path.length) return route.path;
  return route?.hops?.length ? [route.hops[0].from, ...route.hops.map(hop => hop.to)] : [];
}

function createLinkCylinder(from, to, radius, color, opacity = 0.72) {
  const delta = to.clone().sub(from);
  const length = delta.length();
  if (length <= 0.001) return null;
  const geometry = new THREE.CylinderGeometry(radius, radius, length, 8, 1, true);
  const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.copy(from).add(to).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
  mesh.renderOrder = 18;
  mesh.raycast = () => {};
  return mesh;
}

function rssiRouteColor(rssi) {
  const v = Number(rssi);
  if (!Number.isFinite(v)) return 0x84a7c2;
  if (v >= -70) return 0x34e6d0;
  if (v >= -85) return 0x65d66d;
  if (v >= -100) return 0xf1d64a;
  if (v >= -115) return 0xff9b3d;
  return 0xff4d5d;
}

function reachStatusColor(pdr) {
  const v = Number(pdr || 0);
  if (v >= 95) return 0x2ddf8a;
  if (v >= 50) return 0xf1d64a;
  if (v > 0) return 0xff9b3d;
  return 0xe54c62;
}

function createNodeLabelSprite(text) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const dpr = 2;
  ctx.font = `700 ${14*dpr}px Arial, sans-serif`;
  const width = Math.ceil(ctx.measureText(text).width + 24*dpr);
  canvas.width = width;
  canvas.height = 34*dpr;
  ctx.font = `700 ${14*dpr}px Arial, sans-serif`;
  ctx.fillStyle = 'rgba(4,20,33,.92)';
  ctx.strokeStyle = 'rgba(62,226,255,.95)';
  ctx.lineWidth = 2*dpr;
  const r=8*dpr, w=canvas.width, h=canvas.height;
  ctx.beginPath();ctx.roundRect?.(1*dpr,1*dpr,w-2*dpr,h-2*dpr,r);ctx.fill();ctx.stroke();
  ctx.fillStyle = '#eaffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 12*dpr, h/2);
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace=THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false,depthWrite:false});
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(Math.max(4.5,width/32),2.0,1);
  sprite.renderOrder=35;
  sprite.userData.disposeTexture=texture;
  return sprite;
}

function addReachSourceLabel() {
  if (!reachSourceData?.source) return;
  const marker=markerByAddress.get(reachSourceData.source.address); if(!marker)return;
  const label=createNodeLabelSprite(`${reachSourceData.source.address} · ${reachSourceData.source.label||''}`);
  label.position.copy(marker.position).add(new THREE.Vector3(0,2.4,0));
  overlayGroup.add(label);
}


function parseSimpleCsv(text) {
  const lines = text.replace(/\r/g, '').trim().split('\n');
  if (!lines.length) return [];
  const parseLine = (line) => {
    const out=[]; let cur=''; let quoted=false;
    for(let i=0;i<line.length;i++){
      const ch=line[i];
      if(ch==='"'){
        if(quoted && line[i+1]==='"'){cur+='"';i++;}
        else quoted=!quoted;
      }else if(ch===','&&!quoted){out.push(cur);cur='';}
      else cur+=ch;
    }
    out.push(cur); return out;
  };
  const headers=parseLine(lines[0]);
  return lines.slice(1).filter(Boolean).map(line=>{
    const cols=parseLine(line); const row={}; headers.forEach((h,i)=>row[h]=cols[i]??''); return row;
  });
}

function pairKey(a,b){return a<b?`${a}|${b}`:`${b}|${a}`;}
function roleOf(address){return nodes.find(n=>n.address===address)?.role||'';}
function floorOf(address){return Number(nodes.find(n=>n.address===address)?.floor_number||0);}

function buildMeshRoutingGraph(rows){
  allPairLinks=rows.map(r=>({
    from:r.from,to:r.to,from_role:r.from_role,to_role:r.to_role,
    from_floor:Number(r.from_floor),to_floor:Number(r.to_floor),distance_m:Number(r.distance_m),
    wall_crossings:Number(r.wall_crossings),slab_crossings:Number(r.slab_crossings),
    structural_loss_db:Number(r.structural_loss_db),mean_rssi_dbm:Number(r.mean_rx_power_dbm_precheck),
    link_margin_db:Number(r.link_margin_db_precheck),analytical_reach_probability:Number(r.analytical_reach_probability_precheck)
  })).filter(r=>r.from&&r.to&&Number.isFinite(r.mean_rssi_dbm));
  allPairLinkMap=new Map(); meshAdjacency=new Map(); preferredMeshRouteCache.clear();
  for(const link of allPairLinks){
    allPairLinkMap.set(pairKey(link.from,link.to),link);
    const usable=link.mean_rssi_dbm>=MESH_POLICY.relayLinkMinRssiDbm && link.analytical_reach_probability>=MESH_POLICY.relayLinkMinReach && link.distance_m<=MESH_POLICY.relayLinkMaxDistanceM;
    if(!usable)continue;
    if(!meshAdjacency.has(link.from))meshAdjacency.set(link.from,[]);
    if(!meshAdjacency.has(link.to))meshAdjacency.set(link.to,[]);
    meshAdjacency.get(link.from).push({to:link.to,link});
    meshAdjacency.get(link.to).push({to:link.from,link});
  }
}

function stateUtility(state){
  const avg=state.links.length?state.sumRssi/state.links.length:-999;
  return state.bottleneckRssi*3.8 + avg*.9 - state.totalLoss*.08 - state.totalDistance*.018 + state.edgeRelays*6.5;
}
function addState(bucket,state,maxPerNode=4){
  const arr=bucket.get(state.node)||[];
  if(arr.some(x=>x.path.join('>')===state.path.join('>')))return;
  arr.push(state); arr.sort((a,b)=>stateUtility(b)-stateUtility(a));
  bucket.set(state.node,arr.slice(0,maxPerNode));
}
function buildPreferredMeshRoutes(sourceAddress){
  if(preferredMeshRouteCache.has(sourceAddress))return preferredMeshRouteCache.get(sourceAddress);
  const levels=[new Map(),new Map(),new Map(),new Map()];
  levels[0].set(sourceAddress,[{node:sourceAddress,path:[sourceAddress],links:[],bottleneckRssi:999,sumRssi:0,totalLoss:0,totalDistance:0,edgeRelays:0}]);
  for(let hop=1;hop<=3;hop++){
    for(const states of levels[hop-1].values())for(const state of states){
      for(const edge of meshAdjacency.get(state.node)||[]){
        if(state.path.includes(edge.to))continue;
        const l=edge.link;
        addState(levels[hop],{
          node:edge.to,path:[...state.path,edge.to],links:[...state.links,l],
          bottleneckRssi:Math.min(state.bottleneckRssi,l.mean_rssi_dbm),sumRssi:state.sumRssi+l.mean_rssi_dbm,
          totalLoss:state.totalLoss+l.structural_loss_db,totalDistance:state.totalDistance+l.distance_m,
          edgeRelays:state.edgeRelays+(roleOf(edge.to)==='edge_router'?1:0)
        });
      }
    }
  }
  const result=new Map();
  for(const targetNode of nodes){
    const target=targetNode.address;if(target===sourceAddress)continue;
    const direct=allPairLinkMap.get(pairKey(sourceAddress,target));
    const floorGap=Math.abs(floorOf(sourceAddress)-floorOf(target));
    const directAllowed=Boolean(direct && direct.distance_m<=MESH_POLICY.directMaxDistanceM && direct.mean_rssi_dbm>=MESH_POLICY.directMinRssiDbm && floorGap<=MESH_POLICY.directMaxFloorGap && direct.structural_loss_db<=30);
    let chosen=null,reason='';
    if(directAllowed){chosen=(levels[1].get(target)||[])[0]||null;reason='근거리·양호 직접 링크';}
    if(!chosen){
      const far=Boolean((direct?.distance_m??999)>MESH_POLICY.farDistanceM || floorGap>=MESH_POLICY.farFloorGap);
      const order=far?[3,2]:[2,3];
      for(const h of order){
        const candidates=levels[h].get(target)||[];
        const withEdge=candidates.filter(st=>st.path.slice(1,-1).some(a=>roleOf(a)==='edge_router'));
        chosen=(withEdge[0]||candidates[0]||null);
        if(chosen){reason=far?'원거리 목적지 · 3-hop 중계 우선':'직접링크 불리 · 중계 경로 우선';break;}
      }
    }
    if(!chosen && direct){chosen=(levels[1].get(target)||[])[0]||null;reason='중계 후보 부족 · 직접 링크 대체';}
    if(!chosen)continue;
    const hops=chosen.links.map((l,i)=>{
      const from=chosen.path[i],to=chosen.path[i+1];
      return {from,to,received_at_s:(i+1)*.22,rssi_dbm:l.mean_rssi_dbm,distance_m:l.distance_m,wall_crossings:l.wall_crossings,slab_crossings:l.slab_crossings,structural_loss_db:l.structural_loss_db,ttl:3-i,relay_hops:i};
    });
    result.set(target,{path:chosen.path,hops,hop_count:hops.length,routing_reason:reason,total_distance_m:chosen.totalDistance,bottleneck_rssi_dbm:chosen.bottleneckRssi,total_structural_loss_db:chosen.totalLoss});
  }
  preferredMeshRouteCache.set(sourceAddress,result);return result;
}

function preparePreferredRoutes(data){ return data; }

function preferredHopCount(target){return Number(target?.planned_hops||target?.min_hops||target?.hops?.length||0);}
function routeForTarget(target){return null;}

function routingPolicyLabel(code){
  const map={
    'local-direct':'근거리 직접통신',
    'destination-edge-2hop':'목적지 인접 엣지 경유',
    'destination-edge-2hop-fallback':'목적지 인접 엣지 경유',
    'source-edge-destination-edge-3hop':'출발지 인접 엣지 → 목적지 인접 엣지',
    'edge-to-destination-edge-2hop':'목적지 인접 엣지 경유',
    'edge-bridge-destination-edge-3hop':'중간 엣지 → 목적지 인접 엣지',
    'source-edge-to-edge-destination-2hop':'출발지 인접 엣지 경유',
    'source-edge-bridge-to-edge-destination-3hop':'출발지 인접 엣지 → 중간 엣지',
    'edge-backbone-2hop':'엣지 백본 중계'
  }; return map[code]||code||'V16 목적지 지향형 경로';
}
function targetToRoute(target) {
  const hops=target.hops||[];
  const planned=target.planned_path||[];
  const path=(target.representative_path&&target.representative_path.length)?target.representative_path:(target.reachable?planned:[]);
  const firstTime=hops.length?Number(hops[0].received_at_s||0):0;
  const lastTime=hops.length?Number(hops[hops.length-1].received_at_s||firstTime):firstTime;
  const visualLatency=Math.max(.30,lastTime-firstTime+.18);
  return {source:reachSourceData?.source?.address,sink:target.address,target_label:target.label,path,hops,hop_count:Number(target.planned_hops||target.min_hops||hops.length||0),pdr_percent:Number(target.pdr_percent||0),count:Number(target.received_packets||0),mean_latency_s:Number(target.mean_latency_s||0),latency_s:visualLatency,delivered_at_s:lastTime,weakest_hop_rssi_dbm:target.weakest_hop_rssi_dbm,routing_reason:routingPolicyLabel(target.route_policy),route_policy:target.route_policy};
}

function buildRouteAutoplayPlaylist() {
  if (!reachSourceData) return [];
  const seen = new Set();
  return [...(reachSourceData.targets || [])]
    .filter(target => target.reachable && targetToRoute(target)?.hops?.length)
    .sort((a, b) =>
      preferredHopCount(a) - preferredHopCount(b) ||
      Number(b.pdr_percent || 0) - Number(a.pdr_percent || 0) ||
      a.address.localeCompare(b.address)
    )
    .filter(target => {
      const route = targetToRoute(target);
      const key = pathForRoute(route).join('→');
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function setAutoplayStatus(message) {
  if (ui.autoplayStatus) ui.autoplayStatus.textContent = message || '';
}

function stopRouteAutoplay({ keepRoute = true } = {}) {
  routeAutoplay = false;
  routePlaylist = [];
  routePlaylistIndex = 0;
  playing = false;
  lastTickMs = null;
  if (!keepRoute) elapsedSeconds = 0;
  if (ui.playButton) ui.playButton.textContent = '연속 재생';
  setAutoplayStatus(reachSourceData ? '목적지를 직접 고르거나 연속 재생을 시작할 수 있습니다.' : '출발 노드를 선택하면 자동으로 연속 재생됩니다.');
}

function updateAutoplayStatus() {
  if (!routeAutoplay || !routePlaylist.length || !reachSourceData) return;
  const target = routePlaylist[routePlaylistIndex];
  if (!target) return;
  setAutoplayStatus(`연속 재생 ${routePlaylistIndex + 1} / ${routePlaylist.length} · ${reachSourceData.source.address} → ${target.address} · ${preferredHopCount(target)} hop · PDR ${Number(target.pdr_percent || 0).toFixed(1)}%`);
  ui.playButton.textContent = playing ? '일시정지' : '계속 재생';
}

function showAutoplayTarget(index, shouldPlay = true) {
  if (!routePlaylist.length) return;
  routePlaylistIndex = THREE.MathUtils.clamp(index, 0, routePlaylist.length - 1);
  const target = routePlaylist[routePlaylistIndex];
  reachTargetAddress = target.address;
  ui.reachTargetSelect.value = target.address;
  renderReachTargetRoute();
  elapsedSeconds = 0;
  lastTickMs = null;
  playing = shouldPlay;
  updatePulse();
  updateAutoplayStatus();
}

function startRouteAutoplay() {
  if (routeView !== 'single' || !reachSourceData) return;
  routePlaylist = buildRouteAutoplayPlaylist();
  if (!routePlaylist.length) {
    routeAutoplay = false;
    playing = false;
    setAutoplayStatus('TTL=3 내에 재생할 수 있는 도달 경로가 없습니다.');
    ui.playButton.textContent = '연속 재생';
    return;
  }
  routeAutoplay = true;
  routePlaylistIndex = 0;
  showAutoplayTarget(0, true);
}

function advanceRouteAutoplay() {
  if (!routeAutoplay || !routePlaylist.length) return false;
  if (routePlaylistIndex + 1 < routePlaylist.length) {
    showAutoplayTarget(routePlaylistIndex + 1, true);
    return true;
  }
  routeAutoplay = false;
  playing = false;
  elapsedSeconds = currentRoute()?.latency_s || 0;
  updatePulse();
  ui.playButton.textContent = '다시 연속재생';
  setAutoplayStatus(`연속 재생 완료 · ${routePlaylist.length}개 고유 목적지 경로를 1회씩 재생했습니다.`);
  ui.packetLabel.textContent = `완료 ${routePlaylist.length}/${routePlaylist.length}`;
  return false;
}

async function loadScenarioBundle(zone){
  if(scenarioDataCache.has(zone)) return scenarioDataCache.get(zone);
  const base=`./assets/simulation/ns3-v16/scenarios/${zone}`;
  try{
    const [mr,rr,fr]=await Promise.all([
      fetch(`${base}/manifest.json`,{cache:'no-store'}),
      fetch(`${base}/route-catalog.json`,{cache:'no-store'}),
      fetch(`${base}/floor-summary.json`,{cache:'no-store'})
    ]);
    if(!mr.ok) throw new Error(`${zone} manifest missing`);
    const bundle={manifest:await mr.json(),routeCatalog:rr.ok?await rr.json():{routes:[],route_class_counts:{}},floorSummary:fr.ok?await fr.json():null};
    scenarioDataCache.set(zone,bundle); return bundle;
  }catch(err){ console.warn('scenario load failed',zone,err); return null; }
}

async function setActiveZone(zone){
  const next=(zone===activeZone && zone!=='full')?'full':zone;
  stopRouteAutoplay({keepRoute:false});
  activeZone=next;
  ui.zoneMain?.setAttribute('aria-pressed',String(activeZone==='main'));
  ui.zoneParking?.setAttribute('aria-pressed',String(activeZone==='parking'));
  if(ui.zoneStatus)ui.zoneStatus.textContent=zoneLabel();
  heatmapCache.clear(); reachabilityCache.clear(); preferredMeshRouteCache.clear(); reachSourceData=null; reachSourceAddress=null; reachTargetAddress=null;
  const bundle=await loadScenarioBundle(activeZone);
  if(bundle){reachabilityManifest=bundle.manifest;routeCatalog=bundle.routeCatalog;floorMeshSummary=bundle.floorSummary;reachabilityLoaded=Boolean(reachabilityManifest?.sources?.length);}
  else{reachabilityManifest=null;routeCatalog={routes:[],route_class_counts:{}};floorMeshSummary=null;reachabilityLoaded=false;}
  if(selectedAddress){const n=nodes.find(x=>x.address===selectedAddress);if(n&&!zoneIncludesNode(n)){selectedAddress=null;ui.nodeEmpty.hidden=false;ui.nodeDetail.hidden=true;resetMarkerAppearance();}}
  populateReachSourceOptions(); buildRouteTableDatasetOptions(); renderRouteTable(); renderPathFrequency(); renderSummaryDashboard(); renderCoverageDashboard(); renderRecoveryDashboard(); updateMetrics();
  updateFloorVisibility(true);
  if(mode==='route')renderRoute();
  ui.modelStatus.textContent=reachabilityLoaded?`ns-3 V16 · ${zoneLabel()} 데이터 연결됨`:`V16 ${zoneLabel()} 실험 필요`;
}

function populateReachSourceOptions() {
  ui.routeDataset.innerHTML='';
  const placeholder=document.createElement('option'); placeholder.value=''; placeholder.textContent=reachabilityLoaded?'3D 노드를 클릭하거나 출발 노드를 선택하세요':'V16 ns-3 재실행 필요'; ui.routeDataset.appendChild(placeholder);
  for(const src of reachabilityManifest?.sources||[]){
    const opt=document.createElement('option'); opt.value=src.source;
    const role=src.role==='edge_router'?'엣지라우터':'단말';
    opt.textContent=`${src.source} · ${src.label||src.source} · ${role} · ${src.reachable_count}/${src.destination_count}`;
    ui.routeDataset.appendChild(opt);
  }
  if(reachSourceAddress) ui.routeDataset.value=reachSourceAddress;
}

async function loadReachabilitySource(address) {
  if(!address) return null;
  if(reachabilityCache.has(address)) return reachabilityCache.get(address);
  const response=await fetch(`./assets/simulation/ns3-v16/scenarios/${activeZone}/reachability/${encodeURIComponent(address)}.json`,{cache:'no-store'});
  if(!response.ok) throw new Error(`${address} reachability result not found`);
  const data=preparePreferredRoutes(await response.json()); reachabilityCache.set(address,data); return data;
}

function populateReachTargets() {
  if(!ui.reachTargetSelect) return;
  ui.reachTargetSelect.innerHTML='';
  const targets=[...(reachSourceData?.targets||[])].sort((a,b)=>{
    if(Boolean(a.reachable)!==Boolean(b.reachable)) return a.reachable?-1:1;
    if(preferredHopCount(a)!==preferredHopCount(b)) return preferredHopCount(b)-preferredHopCount(a);
    return Number(a.pdr_percent)-Number(b.pdr_percent)||a.address.localeCompare(b.address);
  });
  for(const t of targets){
    const o=document.createElement('option'); o.value=t.address;
    const status=t.reachable?`${Number(t.pdr_percent).toFixed(0)}% · ${preferredHopCount(t)} hop`:'미도달';
    o.textContent=`${t.address} · ${t.label||t.address} · ${status}`; ui.reachTargetSelect.appendChild(o);
  }
  if(!reachTargetAddress || !targets.some(t=>t.address===reachTargetAddress)){
    const preferred=targets.find(t=>t.reachable&&preferredHopCount(t)===3) || targets.find(t=>t.reachable&&preferredHopCount(t)===2) || targets.find(t=>t.reachable) || targets[0];
    reachTargetAddress=preferred?.address||null;
  }
  if(reachTargetAddress) ui.reachTargetSelect.value=reachTargetAddress;
}

async function selectReachSource(address) {
  if(mode!=='route' || !reachabilityLoaded || !address) return;
  reachSourceAddress=address; reachTargetAddress=null; routeAutoplay=false; routePlaylist=[]; routePlaylistIndex=0; playing=false; elapsedSeconds=0; lastTickMs=null;
  ui.routeDataset.value=address;
  ui.routeStats.textContent=`${address} 도달성 결과를 불러오는 중...`;
  try{
    reachSourceData=await loadReachabilitySource(address);
    routePool=(reachSourceData.targets||[]).filter(t=>t.reachable).map(targetToRoute);
    populateReachTargets();
    renderRoute();
    if(routeView==='single') startRouteAutoplay();
  }catch(error){
    reachSourceData=null; routePool=[]; ui.routeStats.textContent=`불러오기 실패: ${error.message}`;
  }
}

function updateReachabilityKpis() {
  const s=reachSourceData?.summary;
  if(!s){for(const id of ['reachCount','reachHop1','reachHop2','reachHop3','reachNone','reachMeanPdr'])ui[id].textContent='—';return;}
  const targets=(reachSourceData.targets||[]).filter(t=>t.reachable);
  const hopCounts={1:0,2:0,3:0}; for(const t of targets){const h=preferredHopCount(t);if(hopCounts[h]!=null)hopCounts[h]++;}
  ui.reachCount.textContent=`${s.reachable_count}/${s.destination_count}`;
  ui.reachHop1.textContent=hopCounts[1].toLocaleString();ui.reachHop2.textContent=hopCounts[2].toLocaleString();ui.reachHop3.textContent=hopCounts[3].toLocaleString();
  ui.reachNone.textContent=Number(s.unreachable_count||0).toLocaleString();ui.reachMeanPdr.textContent=`${Number(s.mean_destination_pdr_percent||0).toFixed(1)}%`;
}

function applyReachabilityMarkerStatus() {
  if(!reachSourceData)return;
  const targetByAddress=new Map((reachSourceData.targets||[]).map(t=>[t.address,t]));
  for(const node of nodes){
    const marker=markerByAddress.get(node.address); if(!marker)continue;
    if(node.address===reachSourceData.source.address){
      marker.material.color.setHex(0x37d9ff);marker.material.emissive.setHex(0x37d9ff);marker.material.emissive.multiplyScalar(.30);marker.scale.setScalar(1.65);marker.material.transparent=false;marker.material.opacity=1;continue;
    }
    const t=targetByAddress.get(node.address); if(!t)continue;
    const c=reachStatusColor(t.pdr_percent);marker.material.color.setHex(c);marker.material.emissive.setHex(c);marker.material.emissive.multiplyScalar(t.reachable?.10:.03);marker.material.transparent=true;marker.material.opacity=t.reachable?.96:.72;marker.scale.setScalar(t.reachable?1.08:.86);
  }
}

function renderReachabilityAll() {
  clearOverlay(); resetMarkerAppearance(); updateReachabilityKpis();
  if(!reachSourceData){
    ui.packetLabel.textContent='TTL 3'; ui.routeStats.textContent=reachabilityLoaded?'경로 탭에서 3D 노드를 클릭하세요.':'V16 ns-3 재실행 결과가 없습니다.'; return;
  }
  applyReachabilityMarkerStatus(); addReachSourceLabel();
  const edgeStats=new Map();
  for(const target of reachSourceData.targets||[]){
    if(!target.reachable)continue;
    for(const hop of targetToRoute(target).hops||[]){
      const key=`${hop.from}→${hop.to}`;
      const item=edgeStats.get(key)||{from:hop.from,to:hop.to,uses:0,rssi:0,n:0};
      item.uses+=1;
      if(Number.isFinite(Number(hop.rssi_dbm))){item.rssi+=Number(hop.rssi_dbm);item.n+=1;}
      edgeStats.set(key,item);
    }
  }
  const maxUses=Math.max(1,...[...edgeStats.values()].map(e=>e.uses));
  for(const edge of edgeStats.values()){
    const from=markerByAddress.get(edge.from),to=markerByAddress.get(edge.to);if(!from||!to)continue;
    const strength=Math.sqrt(edge.uses/maxUses), meanRssi=edge.n?edge.rssi/edge.n:NaN;
    const line=createLinkCylinder(from.position,to.position,.075+.18*strength,rssiRouteColor(meanRssi),.55+.43*strength); if(line)overlayGroup.add(line);
  }
  const sm=reachSourceData.summary, total=Number(sm.destination_count||0), reached=Number(sm.reachable_count||0);
  ui.packetLabel.textContent=`${reached}/${total} 도달`;
  const pref=[...(reachSourceData.targets||[])].filter(t=>t.reachable);const h1=pref.filter(t=>preferredHopCount(t)===1).length,h2=pref.filter(t=>preferredHopCount(t)===2).length,h3=pref.filter(t=>preferredHopCount(t)===3).length;ui.routeStats.textContent=`${reachSourceData.source.address} · ${reachSourceData.source.label} → ${reached}/${total} 노드 도달 (${Number(sm.reachability_percent||0).toFixed(1)}%) · 대표경로 1 hop ${h1} / 2 hop ${h2} / 3 hop ${h3} · 평균 PDR ${Number(sm.mean_destination_pdr_percent||0).toFixed(1)}%`;
  ui.routeToast.textContent=`${reachSourceData.source.address} 목적지 지정 메쉬 경로 · 근거리는 직접, 원거리는 2–3 hop 중계 우선 · 선 색상=hop RSSI`;
  ui.scenarioMode.textContent='TTL=3 메쉬 도달성'; ui.scenarioSource.textContent=`${reachSourceData.source.address} · ${reachSourceData.source.label}`; ui.scenarioTarget.textContent=`${reached}/${total}개 노드`;
  ui.scenarioDescription.textContent='V16는 목적지별로 지정된 실제 경로만 다음 hop이 전달합니다. 화면은 그 ns-3 경로를 그대로 표시합니다.';
}

function addRoutePulse(hop, baseTime, previousEnd) {
  const from=markerByAddress.get(hop.from),to=markerByAddress.get(hop.to);if(!from||!to)return previousEnd;
  const raw=Math.max(.08,Number(hop.received_at_s||baseTime)-baseTime);const arrival=Math.max(previousEnd+.22,raw);const color=rssiRouteColor(hop.rssi_dbm);
  const outline=createLinkCylinder(from.position,to.position,.165,0x020912,.96); if(outline){outline.renderOrder=23;overlayGroup.add(outline);}
  const core=createLinkCylinder(from.position,to.position,.102,color,1.0); if(core){core.renderOrder=24;overlayGroup.add(core);}
  const mesh=new THREE.Mesh(new THREE.SphereGeometry(.92,20,14),new THREE.MeshBasicMaterial({color,transparent:true,opacity:1,depthTest:false}));mesh.visible=false;mesh.renderOrder=28;overlayGroup.add(mesh);
  pulseModels.push({mesh,from:from.position.clone(),to:to.position.clone(),start:previousEnd,end:arrival,isActual:true}); return arrival;
}

function renderReachTargetRoute() {
  clearOverlay(); resetMarkerAppearance(); updateReachabilityKpis();
  if(!reachSourceData||!reachTargetAddress){renderReachabilityAll();return;}
  const target=(reachSourceData.targets||[]).find(t=>t.address===reachTargetAddress); if(!target){renderReachabilityAll();return;}
  applyReachabilityMarkerStatus(); addReachSourceLabel();
  ui.reachTargetSelect.value=target.address;
  const route=targetToRoute(target);
  if(!target.reachable || !route?.hops?.length){
    playing=false;ui.playButton.textContent='재생';ui.packetLabel.textContent='미도달';ui.routeStats.textContent=`${reachSourceData.source.address} → ${target.address} · 20회 전송에서 TTL=3 내 도달 0회`;ui.routeToast.textContent=`${target.address} · ${target.label} · 미도달`;return;
  }
  routePool=[route];currentRouteIndex=0;
  const path=route.path;
  path.forEach((address,index)=>{const marker=markerByAddress.get(address);if(!marker)return;const node=nodes.find(n=>n.address===address);const color=index===0?0x37d9ff:index===path.length-1?0x2ddf8a:(node?.role==='edge_router'?0xff4d72:0xffb347);marker.material.color.setHex(color);marker.material.emissive.setHex(color);marker.material.emissive.multiplyScalar(.25);marker.material.opacity=1;marker.scale.setScalar(1.42);});
  const base=(route.hops.length?Number(route.hops[0].received_at_s||0):0)-.08;let previousEnd=0;for(const hop of route.hops)previousEnd=addRoutePulse(hop,base,previousEnd);route.latency_s=Math.max(.25,previousEnd+.08);
  const walls=route.hops.reduce((a,h)=>a+Number(h.wall_crossings||0),0),slabs=route.hops.reduce((a,h)=>a+Number(h.slab_crossings||0),0),weakest=Math.min(...route.hops.map(h=>Number(h.rssi_dbm)).filter(Number.isFinite));
  ui.packetLabel.textContent=`PDR ${Number(target.pdr_percent).toFixed(1)}%`;
  const attenuation=route.hops.reduce((a,h)=>a+Number(h.material_loss_db??h.structural_loss_db??0),0);ui.routeStats.textContent=`${reachSourceData.source.address} → ${target.address} · ${route.hop_count} hop · PDR ${Number(target.pdr_percent).toFixed(1)}% · 최약 RSSI ${Number.isFinite(weakest)?weakest.toFixed(1)+' dBm':'—'} · 벽 ${walls}개 · 바닥 ${slabs}개 · 장애물 감쇠 ${attenuation.toFixed(0)} dB`;
  ui.routeToast.textContent=`${path.join('  →  ')} · ${route.routing_reason||'TTL=3 목적지 지정 메쉬 경로'} · 링크 색상=실제 ns-3 hop RSSI`;
  ui.scenarioMode.textContent='선택 목적지 경로';ui.scenarioSource.textContent=`${reachSourceData.source.address} · ${reachSourceData.source.label}`;ui.scenarioTarget.textContent=`${target.address} · ${target.label}`;ui.scenarioDescription.textContent=`V16 실제 지정 경로 ${path.join(' → ')} · ${route.routing_reason||''}. 목적지 PDR은 ns-3 ${reachSourceData.packets_per_source}회 전송 결과 ${Number(target.pdr_percent).toFixed(1)}%입니다.`;
  elapsedSeconds=0;lastTickMs=null;updatePulse();
}

function renderRoute() {
  ui.singleRouteControls.hidden=routeView!=='single';
  ui.routeViewSingle.classList.toggle('active',routeView==='single');ui.routeViewAll.classList.toggle('active',routeView==='all');
  if(!reachabilityLoaded){clearOverlay();resetMarkerAppearance();updateReachabilityKpis();ui.packetLabel.textContent='데이터 없음';ui.routeStats.textContent='V16 TTL=3 역할제약 메쉬 실험 결과가 필요합니다.';ui.routeToast.textContent='V16 결과를 연결하면 308개 모든 노드의 출발→목적지 통신을 표시합니다.';return;}
  if(!reachSourceData){clearOverlay();resetMarkerAppearance();updateReachabilityKpis();ui.packetLabel.textContent='TTL 3';ui.routeStats.textContent='3D에서 출발 노드를 클릭하거나 위 목록에서 선택하세요.';ui.routeToast.textContent='노드를 선택하면 그 노드 이름과 다른 307개 노드의 도달 여부를 한 번에 표시합니다.';return;}
  if(routeView==='all'){routeAutoplay=false;playing=false;ui.playButton.textContent='연속 재생';setAutoplayStatus('출발 노드에서 다른 모든 노드로 이어지는 목적지 지정 메쉬 경로를 표시합니다.');renderReachabilityAll();}else renderReachTargetRoute();
}

function updatePulse() {
  const route = currentRoute();
  if (!route || !pulseModels.length) return;
  const latency = Number(route.latency_s || route.mean_latency_s || 0.5);
  const elapsed = THREE.MathUtils.clamp(elapsedSeconds, 0, latency);
  for (const model of pulseModels) {
    const active = elapsed >= model.start && elapsed <= model.end;
    model.mesh.visible = active;
    if (!active) continue;
    const span = Math.max(.001, model.end - model.start);
    const t = THREE.MathUtils.clamp((elapsed - model.start) / span, 0, 1);
    model.mesh.position.copy(model.from).lerp(model.to, t);
    const breathing = 1 + Math.sin(t*Math.PI) * .28;
    model.mesh.scale.setScalar(breathing);
  }
  ui.progressSlider.value = String(Math.round(1000 * elapsed / Math.max(latency, .001)));
  ui.timeLabel.textContent = `${elapsed.toFixed(2)} / ${latency.toFixed(2)} s`;
}

function updateMetrics(){
  if(!rfPrecheck)return;const g=rfPrecheck.global,r=reachabilityManifest,h=r?.hop_pair_counts||{};
  if(r){ui.metricPdr.textContent=`${Number(r.mean_source_reachability_percent||0).toFixed(1)}%`;ui.metricLoss.textContent=`${Number(r.mean_all_pair_pdr_percent||0).toFixed(1)}%`;ui.metricDelivered.textContent=`${Number(r.mean_source_latency_s||0).toFixed(3)} s`;ui.metricDeliveredSub.textContent='도달 성공쌍 평균';ui.metricLatency.textContent=Number(h[3]||0).toLocaleString();}
  else{ui.metricPdr.textContent='—';ui.metricLoss.textContent='—';ui.metricDelivered.textContent='—';ui.metricLatency.textContent='—';}
  ui.metricRecovery.textContent=`${Number(g.mean_structural_loss_db).toFixed(1)} dB`;ui.metricTraces.textContent=Number(nodes.length||0).toLocaleString();
}

function updateFloorVisibility(doFrame = true) {
  let value = ui.floorSelect.value;
  if(activeZone==='parking' && value!=='all' && Number(value)>0){ ui.floorSelect.value='all'; value='all'; }
  const showAll = value === 'all';
  const floor = FLOOR_DATA.find(f => String(f.number) === value);

  for (const node of nodes) {
    const marker = markerByAddress.get(node.address);
    if (marker) marker.visible = zoneIncludesNode(node) && (showAll || node.floor_number === floor?.number);
  }

  const clippingPlanes = [...zoneClippingPlanes()];
  if(!showAll && floor){
    clippingPlanes.push(
      new THREE.Plane(new THREE.Vector3(0, 1, 0), -(floor.elevation - .25)),
      new THREE.Plane(new THREE.Vector3(0, -1, 0), floor.top - .05)
    );
  }
  buildingGroup.traverse(object=>{
    if(!(object.isMesh||object.userData?.isOutline)) return;
    const materials=Array.isArray(object.material)?object.material:[object.material];
    for(const material of materials){ if(!material)continue; material.clippingPlanes=clippingPlanes; material.clipShadows=false; material.needsUpdate=true; }
  });
  ui.floorBadge.textContent = `${zoneLabel()} · ${showAll ? '전체 층' : floor.label}`;
  if(ui.zoneStatus) ui.zoneStatus.textContent=zoneLabel();
  if(mode==='heatmap'||mode==='probability'){populateHeatFieldBasis();applyHeatmap(doFrame);}
  else if(mode==='route') renderRoute();
  if (doFrame) frameView();
}

function applyRenderMode() {
  const xray = ui.renderMode.value === 'xray';
  buildingGroup.traverse(object => {
    if (object.userData.isOutline) {
      object.material.opacity=xray?((mode==='heatmap'||mode==='probability')?.24:.30):.82;
      object.material.color.setHex(xray?0x263846:0x10202c);
      object.material.depthTest = true;
      object.material.needsUpdate = true;
      return;
    }
    if (!object.isMesh) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      material.transparent = xray;
      material.opacity=xray?((mode==='heatmap'||mode==='probability')?.19:.24):1.0;
      material.depthWrite = !xray;
      material.needsUpdate = true;
    }
  });
}

function frameView() {
  const value = ui.floorSelect.value;
  const showAll = value === 'all';
  const floor = FLOOR_DATA.find(f => String(f.number) === value);
  if((mode==='heatmap'||mode==='probability')&&!showAll){
    frameHeatmap();
    return;
  }
  if (showAll || !floor) {
    if(activeZone==='parking'){ camera.position.set(92,34,142); controls.target.set(2,-6,58); }
    else if(activeZone==='main'){ camera.position.set(74,66,88); controls.target.set(7,8,14); }
    else { camera.position.set(92,72,138); controls.target.set(1,8,42); }
  } else if (floor.number < 0) {
    camera.position.set(floor.centerX + 88, floor.elevation + 58, floor.centerZ + 112);
    controls.target.set(floor.centerX, floor.elevation + 1.4, floor.centerZ);
  } else {
    camera.position.set(58, floor.elevation + 43, 70);
    controls.target.set(7.7, floor.elevation + 1.4, 15);
  }
  controls.update();
}

function currentEditFloor() {
  const value = ui.floorSelect.value;
  if (value === 'all') return null;
  return FLOOR_DATA.find(floor => String(floor.number) === value) || null;
}

function glbToIfc(position) {
  return { x: position.x, y: -position.z, z: position.y };
}

function markPlacementDirty(message='배치가 수정되었습니다. JSON 저장 후 BIM obstacle matrix와 ns-3를 다시 계산하세요.') {
  placementDirty = true;
  ui.editStateBadge.textContent = 'EDITED';
  ui.editStateBadge.classList.remove('editing');
  ui.editStateBadge.classList.add('dirty');
  if (message) ui.placementValidation.textContent = message;
  ui.placementValidation.classList.add('dirty');
  heatmapCache.clear();
}

function nextAddress(role) {
  const meta = ROLE_META[role];
  const used = new Set(nodes.map(node => node.address));
  for (let value = meta.start; value <= 0xff; value += 1) {
    const candidate = `${meta.prefix}${value.toString(16).toUpperCase().padStart(2, '0')}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error(`${meta.editLabel} 주소 공간이 가득 찼습니다.`);
}

function distanceBetweenNodes(a, b) {
  const dx = Number(a.position_m.x) - Number(b.position_m.x);
  const dy = Number(a.position_m.y) - Number(b.position_m.y);
  const dz = Number(a.position_m.z) - Number(b.position_m.z);
  return Math.hypot(dx, dy, dz);
}

function updatePlacementEditor() {
  const terminalCount = nodes.filter(node => node.role === 'terminal').length;
  const relayCount = nodes.filter(isRelayCapable).length;
  const edgeCount = nodes.filter(node => node.role === 'edge_router').length;
  ui.terminalCount.textContent = terminalCount.toLocaleString();
  ui.relayCount.textContent = relayCount.toLocaleString();
  ui.edgeCount.textContent = edgeCount.toLocaleString();

  const issues = [];
  const addresses = nodes.map(node => node.address);
  if (new Set(addresses).size !== addresses.length) issues.push('중복 주소');
  if (!edgeCount) issues.push('엣지 라우터 없음');
  for (const floor of FLOOR_DATA) {
    const terminals = nodes.filter(node => node.role === 'terminal' && node.floor_number === floor.number);
    const relays = nodes.filter(node => isRelayCapable(node) && node.floor_number === floor.number);
    if (terminals.length && relays.length < 2) issues.push(`${floor.label} 중계가능 노드 ${relays.length}개`);
  }

  let maxTerminalRelay = 0;
  for (const terminal of nodes.filter(node => node.role === 'terminal')) {
    const relays = nodes.filter(node => isRelayCapable(node) && node.floor_number === terminal.floor_number);
    if (relays.length) maxTerminalRelay = Math.max(maxTerminalRelay, Math.min(...relays.map(relay => distanceBetweenNodes(terminal, relay))));
  }

  ui.placementValidation.classList.toggle('warn', issues.length > 0);
  if (placementDirty) {
    ui.placementValidation.classList.add('dirty');
    ui.placementValidation.textContent = `${issues.length ? issues.join(' · ') + ' · ' : ''}수정된 배치입니다 · 단말→중계 최근접 최대 ${maxTerminalRelay.toFixed(1)} m · JSON 저장 후 ns-3 재실행 필요`;
  } else {
    ui.placementValidation.classList.remove('dirty');
    ui.placementValidation.textContent = issues.length
      ? `${issues.join(' · ')} · 단말→중계 최근접 최대 ${maxTerminalRelay.toFixed(1)} m`
      : `배치 검사 정상 · 단말→중계 최근접 최대 ${maxTerminalRelay.toFixed(1)} m`;
  }
}

function rebuildMarkers() {
  for (const child of [...nodeGroup.children]) {
    nodeGroup.remove(child);
    child.traverse?.(obj => {
      obj.geometry?.dispose?.();
      if (Array.isArray(obj.material)) obj.material.forEach(mat => mat?.dispose?.());
      else obj.material?.dispose?.();
    });
  }
  markerByAddress.clear();
  nodes.forEach(createMarker);
  updateFloorVisibility(false);
  updatePlacementEditor();
  if (selectedAddress && !nodes.some(node => node.address === selectedAddress)) clearSelection();
}

function placementPoint(event, yLevel) {
  const rect = renderer.domElement.getBoundingClientRect();
  mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(mouse, camera);
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -yLevel);
  const target = new THREE.Vector3();
  return raycaster.ray.intersectPlane(plane, target) ? target : null;
}

function addNodeAt(point) {
  const floor = currentEditFloor();
  if (!floor) {
    ui.placementValidation.textContent = '노드 추가 전에 표시 층을 선택하세요.';
    ui.placementValidation.classList.add('warn');
    return;
  }
  const meta = ROLE_META[selectedEditRole];
  const address = nextAddress(selectedEditRole);
  const ifc = glbToIfc(point);
  const node = {
    address,
    label: `${meta.editLabel}-${address}`,
    role: selectedEditRole,
    capabilities: capabilitiesForRole(selectedEditRole),
    floor: floor.number > 0 ? `${floor.number}F S.L` : floor.label,
    floor_number: floor.number,
    position_m: {
      x: Number(ifc.x.toFixed(3)),
      y: Number(ifc.y.toFixed(3)),
      z: Number((floor.elevation + meta.height).toFixed(3))
    },
    anchor: 'manual_placement',
    mobility: selectedEditRole === 'terminal' ? 'static_baseline__seeded_jitter_variant' : 'static'
  };
  nodes.push(node);
  createMarker(node);
  selectNode(address);
  updateFloorVisibility(false);
  markPlacementDirty();
  updatePlacementEditor();
}

function clearSelection() {
  selectedAddress = null;
  resetMarkerAppearance();
  ui.nodeEmpty.hidden = false;
  ui.nodeDetail.hidden = true;
  ui.selectedRole.textContent = 'NONE';
}

function applySelectedCoordinates() {
  if (!addMode) { ui.placementValidation.textContent='노드 추가 모드를 켜야 위치를 수정할 수 있습니다.'; ui.placementValidation.classList.add('warn'); return; }
  const node = nodes.find(item => item.address === selectedAddress);
  if (!node) return;
  const values = [ui.coordX.valueAsNumber, ui.coordY.valueAsNumber, ui.coordZ.valueAsNumber];
  if (values.some(value => !Number.isFinite(value))) {
    ui.placementValidation.textContent = 'X/Y/Z 좌표에 숫자를 입력하세요.';
    ui.placementValidation.classList.add('warn');
    return;
  }
  node.label = ui.editNodeLabel.value.trim() || node.address;
  node.position_m = { x: values[0], y: values[1], z: values[2] };
  markerByAddress.get(node.address)?.position.copy(ifcToGlb(node.position_m));
  markPlacementDirty();
  updatePlacementEditor();
  selectNode(node.address);
}

function deleteSelectedNode() {
  if (!addMode) { ui.placementValidation.textContent='노드 추가 모드를 켜야 노드를 삭제할 수 있습니다.'; ui.placementValidation.classList.add('warn'); return; }
  if (!selectedAddress) return;
  nodes = nodes.filter(node => node.address !== selectedAddress);
  selectedAddress = null;
  markPlacementDirty();
  rebuildMarkers();
  clearSelection();
}

function downloadFile(name, type, content) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function exportPlacementPayload() {
  const base = structuredClone(initialPlacement || placement || {});
  base.schema = 'gopher-lora-ns3-placement-v1';
  base.scope = '101-building manually edited placement; 1 km corridor excluded';
  base.edited_at = new Date().toISOString();
  base.counts = {
    test_terminals: nodes.filter(node => node.role === 'terminal').length,
    relays: nodes.filter(node => node.role === 'relay').length,
    relay_capable_nodes: nodes.filter(isRelayCapable).length,
    edge_routers: nodes.filter(node => node.role === 'edge_router').length,
    all_radio_nodes: nodes.length
  };
  base.role_capabilities = {
    terminal: ['source'],
    relay: ['relay'],
    edge_router: ['relay', 'gateway']
  };
  if (Array.isArray(base.floors)) {
    base.floors = base.floors.map(row => {
      const floorNumber = Number(row.floor_number);
      const floorNodes = nodes.filter(node => Number(node.floor_number) === floorNumber);
      return {
        ...row,
        terminals: floorNodes.filter(node => node.role === 'terminal').length,
        relays: floorNodes.filter(node => node.role === 'relay').length,
        edge_routers: floorNodes.filter(node => node.role === 'edge_router').length,
        relay_capable_nodes: floorNodes.filter(isRelayCapable).length
      };
    });
  }
  base.nodes = structuredClone(nodes);
  return base;
}

function exportPlacementJson() {
  downloadFile('101-node-placement-edited.json', 'application/json', `${JSON.stringify(exportPlacementPayload(), null, 2)}\n`);
}

function exportPlacementCsv() {
  const rows = [['address','label','role','floor','floor_number','x_m','y_m','z_m','anchor','mobility','capabilities']];
  for (const node of nodes) {
    rows.push([node.address,node.label,node.role,node.floor,node.floor_number,node.position_m.x,node.position_m.y,node.position_m.z,node.anchor,node.mobility,capabilitiesForRole(node.role).join('|')]);
  }
  const csv = rows.map(row => row.map(value => `"${String(value ?? '').replaceAll('"','""')}"`).join(',')).join('\n');
  downloadFile('101-node-placement-edited.csv', 'text/csv;charset=utf-8', `\ufeff${csv}\n`);
}


function mean(values){const v=values.filter(Number.isFinite);return v.length?v.reduce((a,b)=>a+b,0)/v.length:NaN;}
function routeObstacleMetrics(route){
  const hops=route?.hops||[];return {walls:hops.reduce((a,h)=>a+Number(h.wall_crossings||0),0),wallPath:hops.reduce((a,h)=>a+Number(h.wall_path_m||0),0),slabs:hops.reduce((a,h)=>a+Number(h.slab_crossings||0),0),slabPath:hops.reduce((a,h)=>a+Number(h.slab_path_m||0),0),loss:hops.reduce((a,h)=>a+Number(h.material_loss_db??h.structural_loss_db??0),0),distance:hops.reduce((a,h)=>a+Number(h.distance_m||0),0),weakest:Math.min(...hops.map(h=>Number(h.rssi_dbm)).filter(Number.isFinite))};
}
async function updateSelectedNodeCommunicationMetrics(address){
  if(!reachabilityLoaded||!address)return;
  try{
    const data=await loadReachabilitySource(address); if(selectedAddress!==address)return;
    const reachable=(data.targets||[]).filter(t=>t.reachable);
    const routes=reachable.map(t=>({t,route:(()=>{const old=reachSourceData;reachSourceData=data;const r=targetToRoute(t);reachSourceData=old;return r;})()})).filter(x=>x.route?.hops?.length);
    const latencies=reachable.map(t=>Number(t.mean_latency_s)).filter(v=>v>0);
    const pdrs=(data.targets||[]).map(t=>Number(t.pdr_percent));
    const metrics=routes.map(x=>routeObstacleMetrics(x.route));
    const effKbps=latencies.map(lat=>(60*8)/(lat*1000));
    const hopAvg=mean(routes.map(x=>Number(x.route.hop_count)));
    const wallAvg=mean(metrics.map(m=>m.walls)),wallPathAvg=mean(metrics.map(m=>m.wallPath)),slabAvg=mean(metrics.map(m=>m.slabs)),slabPathAvg=mean(metrics.map(m=>m.slabPath)),lossAvg=mean(metrics.map(m=>m.loss));
    const weakestAvg=mean(metrics.map(m=>m.weakest));
    ui.selectedGateway.textContent=`${Number(data.summary.reachability_percent||0).toFixed(1)}% (${data.summary.reachable_count}/${data.summary.destination_count})`;
    ui.selectedRssi.textContent=`${mean(pdrs).toFixed(1)}%`;
    ui.selectedMargin.textContent=`${mean(latencies).toFixed(3)} s`;
    ui.selectedReach.textContent=Number.isFinite(mean(effKbps))?`${mean(effKbps).toFixed(3)} kbps`:'—';
    ui.selectedWalls.textContent=Number.isFinite(wallAvg)?`${wallAvg.toFixed(2)}개 / 경로`:'—';
    if(ui.selectedWallThickness)ui.selectedWallThickness.textContent=Number.isFinite(wallPathAvg)?`${wallPathAvg.toFixed(2)} m / 경로`:'—';
    ui.selectedSlabs.textContent=Number.isFinite(slabAvg)?`${slabAvg.toFixed(2)}개 / 경로`:'—';
    if(ui.selectedSlabThickness)ui.selectedSlabThickness.textContent=Number.isFinite(slabPathAvg)?`${slabPathAvg.toFixed(2)} m / 경로`:'—';
    ui.selectedStructureLoss.textContent=Number.isFinite(lossAvg)?`${lossAvg.toFixed(1)} dB / 경로`:'—';
    if(ui.selectedHopAvg)ui.selectedHopAvg.textContent=Number.isFinite(hopAvg)?`${hopAvg.toFixed(2)} hop`:'—';
    if(ui.selectedWeakestRssi)ui.selectedWeakestRssi.textContent=Number.isFinite(weakestAvg)?`${weakestAvg.toFixed(1)} dBm`:'—';
    const weak=[...(data.targets||[])].filter(t=>t.reachable).sort((a,b)=>Number(a.pdr_percent)-Number(b.pdr_percent)).slice(0,5);
    ui.selectedLinkTable.innerHTML=`<div class="link-title"><strong>통신이 취약한 목적지 5개</strong><span>PDR · 대표 hop</span></div>`+weak.map(t=>`<div class="link-row"><strong>${t.address}</strong><span>${Number(t.pdr_percent).toFixed(1)}%</span><span>${preferredHopCount(t)} hop</span><span>${t.label||''}</span></div>`).join('')+`<p class="placement-note">도달률·PDR·지연·벽/바닥 통과 수는 V16 목적지별 ns-3 경로실험 결과입니다. 단말은 중계하지 않습니다. 직접통신은 같은 층 15 m 이하·평균 RSSI −80 dBm 이상·벽 1개 이하·바닥 0개에 한정합니다. 중거리는 목적지 인접 엣지, 원거리는 출발지 인접 엣지와 목적지 인접 엣지를 순서대로 사용합니다. 평균 유효 전송률은 60 B payload ÷ end-to-end 지연으로 계산한 값입니다.</p>`;
  }catch(e){if(selectedAddress===address)ui.selectedLinkTable.innerHTML=`<p class="placement-note">통신성능 불러오기 실패: ${e.message}</p>`;}
}

function selectNode(address){
  selectedAddress=address;resetMarkerAppearance();if(mode==='heatmap'||mode==='probability')applyHeatmap(false);if(mode==='route')selectReachSource(address);
  const node=nodes.find(n=>n.address===address);if(!node)return;const marker=markerByAddress.get(address);if(marker){marker.scale.setScalar(1.7);marker.material.emissive.copy(marker.material.color).multiplyScalar(.35);}
  ui.nodeEmpty.hidden=true;ui.nodeDetail.hidden=false;ui.selectedRole.textContent=ROLE_META[node.role]?.editLabel||node.role;ui.selectedAddress.textContent=node.address;ui.selectedLabel.textContent=node.label||node.address;ui.selectedFloor.textContent=`${node.floor_number>0?node.floor_number+'층':'지하 '+Math.abs(node.floor_number)+'층'}`;ui.selectedPosition.textContent=`X ${Number(node.position_m.x).toFixed(1)} · Y ${Number(node.position_m.y).toFixed(1)} · Z ${Number(node.position_m.z).toFixed(1)} m`;ui.selectedSwatch.style.background=`#${(ROLE_META[node.role]?.color??0x3c8cff).toString(16).padStart(6,'0')}`;
  ui.selectedGateway.textContent='불러오는 중';ui.selectedRssi.textContent='—';ui.selectedMargin.textContent='—';ui.selectedWalls.textContent='—';if(ui.selectedWallThickness)ui.selectedWallThickness.textContent='—';ui.selectedSlabs.textContent='—';if(ui.selectedSlabThickness)ui.selectedSlabThickness.textContent='—';ui.selectedStructureLoss.textContent='—';ui.selectedReach.textContent='—';if(ui.selectedHopAvg)ui.selectedHopAvg.textContent='—';if(ui.selectedWeakestRssi)ui.selectedWeakestRssi.textContent='—';ui.selectedLinkTable.innerHTML='<p class="placement-note">선택 노드의 전체 통신성능을 불러오는 중입니다.</p>';
  updateSelectedNodeCommunicationMetrics(address);
  if(placementDirty)ui.selectedLinkTable.insertAdjacentHTML('beforeend','<p class="placement-note">현재 배치를 수정했습니다. 정확한 PDR/RSSI는 obstacle matrix와 ns-3를 다시 실행해야 합니다.</p>');
  ui.editNodeLabel.value=node.label||node.address;ui.coordX.value=Number(node.position_m.x).toFixed(3);ui.coordY.value=Number(node.position_m.y).toFixed(3);ui.coordZ.value=Number(node.position_m.z).toFixed(3);
}
function updatePointerRay(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(mouse, camera);
}

function resize() {
  const width = ui.viewport.clientWidth;
  const height = ui.viewport.clientHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / Math.max(height, 1);
  camera.updateProjectionMatrix();
}


function fmt(value, digits = 3, suffix = '') {
  const number = Number(value);
  return Number.isFinite(number) ? `${number.toFixed(digits)}${suffix}` : '—';
}

function kpiCard(label, value, note = '') {
  return `<article class="dashboard-kpi"><span>${label}</span><strong>${value}</strong><small>${note}</small></article>`;
}

function floorName(number) {
  const f = FLOOR_DATA.find(item => item.number === Number(number));
  return f?.label || (Number(number) > 0 ? `${number}층` : `지하 ${Math.abs(Number(number))}층`);
}

function openResultsDrawer(tab = 'summary') {
  ui.resultsDrawer.hidden = false;
  selectResultsTab(tab);
}

function selectResultsTab(tab) {
  document.querySelectorAll('.results-tab').forEach(button => button.classList.toggle('active', button.dataset.resultTab === tab));
  document.querySelectorAll('.results-pane').forEach(pane => pane.classList.toggle('active', pane.dataset.resultPane === tab));
}

function renderSummaryDashboard(){
  const r=reachabilityManifest, m=rfPrecheck?.model||{};
  const pairPdr=Number(r?.mean_all_pair_pdr_percent);
  const reach=Number(r?.mean_source_reachability_percent);
  const hops=r?.hop_pair_counts||{};
  const pairs=Number(r?.ordered_source_destination_pairs||0);
  const totalPackets=Number(r?.total_origin_packets||0);
  const quality=r?.pair_quality||{};
  const threshold=Number(quality.pdr_threshold_percent||95);
  const qualifyingPairs=Number(quality.pairs_meeting_threshold);
  const qualifyingPercent=Number(quality.pairs_meeting_threshold_percent);
  const unreachablePairs=Number(quality.unreachable_pairs);
  const allDestSources=Number(r?.sources_reaching_all_nodes||0);
  const allDestPercent=Number(r?.node_count)>0?allDestSources*100/Number(r.node_count):NaN;
  ui.summaryKpis.innerHTML=[
    kpiCard(`${zoneLabel()} 평균 PDR`,Number.isFinite(pairPdr)?`${pairPdr.toFixed(1)}%`:'실험 필요',`${pairs.toLocaleString()} 방향성 노드쌍`),
    kpiCard(`노드쌍 PDR ≥ ${threshold}%`,Number.isFinite(qualifyingPercent)?`${qualifyingPercent.toFixed(1)}%`:'집계 필요',Number.isFinite(qualifyingPairs)?`${qualifyingPairs.toLocaleString()}/${pairs.toLocaleString()}쌍`:'노드쌍별 판정'),
    kpiCard(`${zoneLabel()} 평균 도달률`,Number.isFinite(reach)?`${reach.toFixed(1)}%`:'실험 필요','현재 구역 내부 목적지 기준'),
    kpiCard('계획 1-hop',Number(hops[1]||0).toLocaleString(),'미도달 포함 경로 계획'),
    kpiCard('계획 2-hop',Number(hops[2]||0).toLocaleString(),'목적지 인접 엣지 1개'),
    kpiCard('계획 3-hop',Number(hops[3]||0).toLocaleString(),'출발·목적지 인접 엣지 2개'),
    kpiCard('노드쌍 반복',`${Number(r?.packets_per_pair||20)}회`,'각 출발–목적지 조합'),
    kpiCard('전체 출발 패킷',totalPackets?totalPackets.toLocaleString():'실험 필요','경로별 실제 ns-3 전송'),
    kpiCard('현재 시나리오 노드',Number(r?.node_count||0).toLocaleString(),zoneLabel())
  ].join('');
  if(ui.zoneComparisonRows){
    const labels={full:'전체 통합망',main:'본 건물',parking:'지하주차장'};
    const rows=(zoneSummary?.scenarios||[]).map(x=>`<tr${x.scenario===activeZone?' class="active-zone-row"':''}><td>${labels[x.scenario]||x.scenario}</td><td>${Number(x.node_count||0).toLocaleString()}</td><td>${Number(x.ordered_pairs||0).toLocaleString()}</td><td>${Number(x.mean_pdr_percent||0).toFixed(1)}%</td><td>${Number(x.mean_reachability_percent||0).toFixed(1)}%</td><td>${Number(x.mean_latency_s||0).toFixed(3)} s</td></tr>`).join('');
    ui.zoneComparisonRows.innerHTML=rows||'<tr><td colspan="6">RUN-V16.bat 실행 후 전체·본 건물·지하주차장 비교값이 표시됩니다.</td></tr>';
  }
  ui.pdrGaugeBar.style.width=`${THREE.MathUtils.clamp(Number.isFinite(pairPdr)?pairPdr:0,0,100)}%`;
  ui.pdrGaugeValue.textContent=Number.isFinite(pairPdr)?`${pairPdr.toFixed(1)}%`:'—';
  ui.pdrDefinition.textContent=`현재 표시값은 ${zoneLabel()}에서 송신한 전체 패킷의 성공률입니다. 노드쌍별 PDR ${threshold}% 충족률과는 다른 집계값이며, V16은 각 출발–목적지 노드쌍을 ${Number(r?.packets_per_pair||20)}회 반복 전송합니다.`;
  ui.provisionalGates.innerHTML=`
    <div class="gate-row"><span>전체 평균 PDR ≥ 95%</span><b class="${pairPdr>=95?'pass':'fail'}">${Number.isFinite(pairPdr)?pairPdr.toFixed(1)+'%':'실험 필요'}</b></div>
    <div class="gate-row"><span>망 유지력 · 평균 PDR ≥ 99%</span><b class="${pairPdr>=99?'pass':'fail'}">${Number.isFinite(pairPdr)?(pairPdr>=99?'충족':'미충족'):'실험 필요'}</b></div>
    <div class="gate-row"><span>노드쌍별 PDR ≥ ${threshold}%</span><b class="${qualifyingPercent>=95?'pass':'fail'}">${Number.isFinite(qualifyingPercent)?qualifyingPercent.toFixed(1)+'%':'집계 필요'}</b></div>
    <div class="gate-row"><span>자가회복 시간 ≤ 3초 (평균 · 전 회차 성공)</span><b id="selfhealGate" class="${window.gopherSelfhealGate?.pass?'pass':'fail'}">${window.gopherSelfhealGate?.text||'자가회복 시험 메뉴에서 측정'}</b></div>
    <div class="gate-row"><span>단말 중계 금지</span><b class="pass">고정</b></div>
    <div class="gate-row"><span>TTL = 3</span><b class="pass">최대 3회 전달</b></div>
    <div class="gate-row"><span>콘크리트 두께 기반 ITU-R P.2040 감쇠</span><b class="pass">적용</b></div>`;
  ui.modelWarning.textContent='V16은 BIM ray의 콘크리트 내부 통과길이에 ITU-R P.2040-4 유전체 감쇠율을 적용합니다. 922.1 MHz는 해당 콘크리트 회귀식의 제시범위(1 GHz 이상)보다 약간 낮아 소폭 외삽되며, 철근 차폐와 경계면 반사는 별도 보정항으로 아직 포함하지 않았습니다.';
  ui.rfModelSummary.innerHTML=[
    ['전파 모델','BIM 두께 + ITU-R P.2040 + 로그거리'],['주파수',`${m.frequency_mhz??922.1} MHz`],['송신 출력',`${m.tx_power_dbm??14} dBm`],['경로손실 지수',m.path_loss_exponent??2.35],
    ['1 m 기준 손실',`${m.reference_loss_db_at_1m??31.7} dB`],['콘크리트 ε′',Number(m.concrete_epsilon_real??5.24).toFixed(2)],['콘크리트 σ',`${Number(m.concrete_conductivity_s_m??0.04336).toFixed(5)} S/m`],
    ['콘크리트 감쇠율',`${Number(m.concrete_attenuation_db_per_m??30.989).toFixed(2)} dB/m`],['재료손실식','L = A(f) × BIM 통과두께'],['음영 변동 σ',`${m.shadow_sigma_db??8} dB`],['수신 감도',`${m.receiver_sensitivity_dbm??-129} dBm`]
  ].map(([l,v])=>`<div class="metric-detail"><span>${l}</span><strong>${v}</strong></div>`).join('');
  ui.baselineMetricTable.innerHTML=r?[
    ['전체 노드',r.node_count],['방향성 노드쌍',Number(r.ordered_source_destination_pairs).toLocaleString()],['노드쌍당 반복',`${r.packets_per_pair}회`],['전체 출발 패킷',Number(r.total_origin_packets).toLocaleString()],
    ['PDR ≥ '+threshold+'% 노드쌍',Number.isFinite(qualifyingPairs)?`${qualifyingPairs.toLocaleString()}/${pairs.toLocaleString()} (${qualifyingPercent.toFixed(1)}%)`:'집계 필요'],
    ['완전 미도달 노드쌍',Number.isFinite(unreachablePairs)?unreachablePairs.toLocaleString():'집계 필요'],
    ['모든 목적지 도달 출발점',`${allDestSources}/${r.node_count}${Number.isFinite(allDestPercent)?` (${allDestPercent.toFixed(1)}%)`:''}`],['도달 성공쌍 평균 지연',`${Number(r.mean_source_latency_s||0).toFixed(3)} s`],['단말 중계','사용 안 함'],['엣지 라우터 중계','사용']
  ].map(([l,v])=>`<div class="metric-detail"><span>${l}</span><strong>${v}</strong></div>`).join(''):'<p class="placement-note">RUN-V16.bat 실행 후 실제 V16 목적지별 경로 결과가 표시됩니다.</p>';
}

function renderCoverageDashboard(){
  const g=rfPrecheck?.global||{};
  const r=reachabilityManifest;
  const floorMap=new Map((floorMeshSummary?.floors||[]).map(x=>[Number(x.floor_number),x]));
  ui.coverageSummary.innerHTML=[
    kpiCard('평균 최강 RSSI',Number.isFinite(Number(g.mean_best_rssi_dbm))?`${Number(g.mean_best_rssi_dbm).toFixed(1)} dBm`:'—','BIM RF 사전계산'),
    kpiCard('평균 콘크리트 재료 감쇠',Number.isFinite(Number(g.mean_structural_loss_db))?`${Number(g.mean_structural_loss_db).toFixed(1)} dB`:'—','BIM 통과두께 × 주파수 감쇠율'),
    kpiCard('V16 평균 PDR',r?`${Number(r.mean_all_pair_pdr_percent).toFixed(1)}%`:'실험 필요','목적지별 20회 반복'),
    kpiCard('V16 평균 도달률',r?`${Number(r.mean_source_reachability_percent).toFixed(1)}%`:'실험 필요','308개 출발노드 평균')
  ].join('');
  ui.floorCoverageRows.innerHTML=(rfPrecheck?.floors||[]).filter(fr=>activeZone==='full'||floorMap.has(Number(fr.floor_number))).map(fr=>{
    const v=floorMap.get(Number(fr.floor_number));
    return `<tr><td>${floorName(fr.floor_number)}</td><td>${v?.source_nodes??(fr.terminals+fr.edge_routers)}</td><td>${v?Number(v.mean_reachability_percent).toFixed(1)+'%':'—'}</td><td>${v?Number(v.mean_pdr_percent).toFixed(1)+'%':'—'}</td><td>${v?Number(v.mean_latency_s).toFixed(3)+' s':'—'}</td><td>${fmt(fr.mean_best_rssi_dbm,1,' dBm')}</td><td>${Number(fr.mean_wall_crossings).toFixed(2)}</td><td>${Number(fr.mean_slab_crossings).toFixed(2)}</td></tr>`;
  }).join('');
  const edgeNodeMap2=new Map(nodes.filter(n=>n.role==='edge_router').map(n=>[n.address,n]));ui.gatewayRows.innerHTML=[...(rfPrecheck?.edge_routers||[])].filter(x=>zoneIncludesNode(edgeNodeMap2.get(x.address)||{floor_number:x.floor_number,position_m:{y:0}})).sort((a,b)=>b.served_terminals-a.served_terminals||a.address.localeCompare(b.address)).map(x=>`<tr><td>${x.address}</td><td>${floorName(x.floor_number)}</td><td>${x.served_terminals}</td><td>${Number.isFinite(x.served_mean_rssi_dbm)?fmt(x.served_mean_rssi_dbm,1,' dBm'):'—'}</td><td>${Number.isFinite(x.served_min_rssi_dbm)?fmt(x.served_min_rssi_dbm,1,' dBm'):'—'}</td></tr>`).join('');
  ui.spatialPdrNote.textContent=r?`${zoneLabel()}의 층별 PDR·도달률·지연은 V16 목적지별 실제 ns-3 경로실험을 층별 출발노드 기준으로 집계한 값입니다. RSSI·벽·바닥 열은 BIM RF 사전계산으로, 두 결과를 함께 비교해 취약층과 라우팅 원인을 해석합니다.`:'RUN-V16.bat 실행 후 층별 실제 PDR·도달률·지연이 표시됩니다.';
}

function buildRouteTableDatasetOptions(){
  const classes=Object.keys(routeCatalog?.route_class_counts||{});
  ui.routeTableDataset.innerHTML='<option value="all">모든 경로 유형</option>';
  for(const cls of classes){const o=document.createElement('option');o.value=cls;o.textContent=`${cls} · ${Number(routeCatalog.route_class_counts[cls]||0).toLocaleString()} 노드쌍`;ui.routeTableDataset.appendChild(o);}
}
function filteredRouteTableRows(){
  const cls=ui.routeTableDataset.value, term=ui.routeSearch.value.trim().toLowerCase();
  return (routeCatalog?.routes||[]).filter(route=>{
    if(cls!=='all'&&route.route_class!==cls)return false;
    if(!term)return true;
    return `${route.route_class} ${route.path.join(' → ')}`.toLowerCase().includes(term);
  });
}
function renderRouteTable(){
  const rows=filteredRouteTableRows(); const totalPages=Math.max(1,Math.ceil(rows.length/ROUTE_PAGE_SIZE)); routeTablePage=THREE.MathUtils.clamp(routeTablePage,0,totalPages-1);
  const start=routeTablePage*ROUTE_PAGE_SIZE, page=rows.slice(start,start+ROUTE_PAGE_SIZE);
  ui.routeTableCount.textContent=rows.length.toLocaleString(); ui.routePage.textContent=`${routeTablePage+1} / ${totalPages}`; ui.routePrev.disabled=routeTablePage<=0; ui.routeNext.disabled=routeTablePage>=totalPages-1;
  ui.packetRouteRows.innerHTML=page.length?page.map((route,i)=>`<tr><td>${start+i+1}</td><td>${route.route_class}</td><td>${Number(route.pair_count||1).toLocaleString()}쌍</td><td>${route.path[0]||'—'}</td><td>${route.path.at(-1)||'—'}</td><td>${route.hop_count}</td><td>${Number(route.mean_latency_s||0).toFixed(3)} s</td><td title="${route.path.join(' → ')}">${route.path.join(' → ')}</td></tr>`).join(''):'<tr><td colspan="8">RUN-V16.bat 실행 후 중복 제거된 목적지 지향형 고유 경로가 표시됩니다.</td></tr>';
}
function renderPathFrequency(){
  const classes=routeCatalog?.route_class_counts||{}; const max=Math.max(1,...Object.values(classes).map(Number));
  const classHtml=Object.entries(classes).map(([name,count])=>`<div class="path-frequency-row"><div class="row-top"><span>${name}</span><span>${Number(count).toLocaleString()} 노드쌍</span></div><div class="bar"><i style="width:${(Number(count)/max*100).toFixed(1)}%"></i></div></div>`).join('');
  const top=(routeCatalog?.routes||[]).slice(0,12).map(x=>`<div class="path-frequency-row"><div class="row-top"><span title="${x.path.join(' → ')}">${x.path.join(' → ')}</span><span>${Number(x.pair_count).toLocaleString()}쌍 · PDR ${Number(x.mean_pdr_percent).toFixed(1)}%</span></div></div>`).join('');
  ui.pathFrequency.innerHTML=(classHtml||'<p class="placement-note">V16 경로 결과가 없습니다.</p>')+(top?`<div class="link-title"><strong>사용 빈도 상위 고유 경로</strong><span>중복 제거</span></div>${top}`:'');
}

function renderRecoveryDashboard(){
  const r=reachabilityManifest, routing=r?.routing||{};
  ui.recoverySummary.innerHTML=[
    kpiCard('TTL','3','최대 3회 무선 전달'),
    kpiCard('노드쌍당 반복',`${Number(r?.packets_per_pair||20)}회`,'PDR 5% 단위'),
    kpiCard('직접통신 범위','15 m 이하','같은 층·−80 dBm 이상'),
    kpiCard('원거리 분류','45 m 초과','또는 2개 층 이상')
  ].join('');
  ui.recoveryBars.innerHTML=`
    <div class="metric-detail"><span>1-hop</span><strong>Source → Destination</strong><small>같은 층 · ≤15 m · RSSI ≥−80 dBm · 벽 ≤1 · 바닥 0</small></div>
    <div class="metric-detail"><span>2-hop</span><strong>Source → 목적지 인접 Edge → Destination</strong><small>목적지에 가까운 유효 엣지를 우선 선택</small></div>
    <div class="metric-detail"><span>3-hop</span><strong>Source → 출발지 인접 Edge → 목적지 인접 Edge → Destination</strong><small>45 m 초과·2개 층 이상·2-hop 접근링크 불리 시 적용</small></div>
    <div class="metric-detail"><span>중계 역할</span><strong>Edge Router만</strong><small>Terminal은 출발·목적지만 가능</small></div>`;
  const m=rfPrecheck?.model||{};
  ui.recoveryRows.innerHTML=[
    ['전체 통신노드','308 (단말 254 + 엣지 54)'],['방향성 노드쌍','94,556'],['주파수',`${m.frequency_mhz??922.1} MHz`],['SF / BW','SF9 / 125 kHz'],['송신 출력',`${m.tx_power_dbm??14} dBm`],
    ['경로손실 지수',m.path_loss_exponent??2.35],['콘크리트 감쇠율',`${Number(m.concrete_attenuation_db_per_m??30.989).toFixed(2)} dB/m`],['두께 손실식','L = A(f) × t_ray'],['음영 변동 σ',`${m.shadow_sigma_db??8} dB`],['수신 감도',`${m.receiver_sensitivity_dbm??-129} dBm`]
  ].map(([l,v])=>`<tr><td>${l}</td><td><strong>${v}</strong></td></tr>`).join('');
}

function initPerformanceDashboard() {
  renderSummaryDashboard();
  renderCoverageDashboard();
  buildRouteTableDatasetOptions();
  renderRouteTable();
  renderPathFrequency();
  renderRecoveryDashboard();
}

async function loadData() {
  const [placementResponse,manifestResponse,coverageResponse,performanceResponse,rfPrecheckResponse,rfLinksResponse,allPairResponse,gltf]=await Promise.all([
    fetch('./assets/initial-placement.json', { cache: 'no-store' }),
    fetch('./assets/simulation/manifest.json', { cache: 'no-store' }),
    fetch('./assets/simulation/coverage-baseline.json', { cache: 'no-store' }),
    fetch('./assets/simulation/performance.json',{cache:'no-store'}),
    fetch('./assets/simulation/bim-rf-precheck-v16.json',{cache:'no-store'}),
    fetch('./assets/simulation/rf-links-v16.json',{cache:'no-store'}),
    fetch('./assets/simulation/101-link-obstacles-thickness-v16.csv',{cache:'no-store'}),
    new GLTFLoader().loadAsync('./assets/101-building.glb')
  ]);
  if(![placementResponse,manifestResponse,coverageResponse,performanceResponse,rfPrecheckResponse,rfLinksResponse,allPairResponse].every(r=>r.ok)){
    throw new Error('필수 JSON 자산을 불러오지 못했습니다.');
  }
  [placement,manifest,coverage,performance,rfPrecheck,rfLinksData]=await Promise.all([placementResponse.json(),manifestResponse.json(),coverageResponse.json(),performanceResponse.json(),rfPrecheckResponse.json(),rfLinksResponse.json()]);
  buildMeshRoutingGraph(parseSimpleCsv(await allPairResponse.text()));
  routeCatalog = {schema:'gopher-route-catalog-v16', raw_ordered_pairs:0, unique_path_count:0, route_class_counts:{}, routes:[]};
  rfLinks=rfLinksData.links||[];rebuildRfLinkMaps();
  spatialSweep=null; floorMeshSummary=null;
  try{
    const [reachResponse,catalogResponse,floorResponse,zoneResponse]=await Promise.all([
      fetch('./assets/simulation/ns3-v16/scenarios/full/manifest.json',{cache:'no-store'}),
      fetch('./assets/simulation/ns3-v16/scenarios/full/route-catalog.json',{cache:'no-store'}),
      fetch('./assets/simulation/ns3-v16/scenarios/full/floor-summary.json',{cache:'no-store'}),
      fetch('./assets/simulation/ns3-v16/zone-summary.json',{cache:'no-store'})
    ]);
    if(reachResponse.ok){reachabilityManifest=await reachResponse.json();reachabilityLoaded=Boolean(reachabilityManifest?.sources?.length);}
    if(catalogResponse.ok) routeCatalog=await catalogResponse.json();
    if(floorResponse.ok) floorMeshSummary=await floorResponse.json();
    if(zoneResponse.ok) zoneSummary=await zoneResponse.json();
    if(reachabilityManifest)scenarioDataCache.set('full',{manifest:reachabilityManifest,routeCatalog,floorSummary:floorMeshSummary});
  }catch(_){reachabilityManifest=null;reachabilityLoaded=false;}
  initialPlacement = structuredClone(placement);
  nodes = structuredClone(placement.nodes || []);
  placementDirty = false;
  ui.editStateBadge.textContent = '보기';
  ui.editStateBadge.classList.remove('dirty', 'editing');

  buildingGroup.add(gltf.scene);
  buildingGroup.traverse(object => {
    if (!object.isMesh) return;
    const sourceMaterials = Array.isArray(object.material) ? object.material : [object.material];
    const clones = sourceMaterials.map(material => {
      const clone = material.clone();
      clone.roughness = .82;
      clone.metalness = .0;
      clone.transparent = false;
      clone.opacity = 1;
      clone.depthWrite = true;
      // Preserve the GLB material family instead of washing everything toward pastel cyan.
      // Increase saturation slightly and lower overly bright materials for a more physical BIM appearance.
      if ('color' in clone && clone.color) {
        const hsl = {};
        clone.color.getHSL(hsl);
        const saturation = THREE.MathUtils.clamp(hsl.s * 1.28 + 0.06, 0.10, 0.78);
        const lightness = THREE.MathUtils.clamp(hsl.l * 0.84, 0.27, 0.70);
        clone.color.setHSL(hsl.h, saturation, lightness);
      }
      return clone;
    });
    object.material = clones.length === 1 ? clones[0] : clones;
    object.castShadow = false;
    object.receiveShadow = false;
    buildingMeshes.push(object);
    const semanticName = `${object.name || ''} ${object.geometry?.name || ''} ${object.parent?.name || ''}`;
    if (/IfcSlab/i.test(semanticName)) slabMeshes.push(object);

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(object.geometry, 24),
      new THREE.LineBasicMaterial({ color: 0x10202c, transparent: true, opacity: .78, depthWrite: false })
    );
    edges.userData.isOutline = true;
    edges.raycast = () => {};
    object.add(edges);
  });

  buildingGroup.updateMatrixWorld(true);
  floorFootprintCache.clear();
  heatmapCache.clear();

  nodes.forEach(createMarker);
  updatePlacementEditor();

  for (const floor of FLOOR_DATA) {
    const option = document.createElement('option');
    option.value = String(floor.number);
    option.textContent = `${floor.label} · ${floor.elevation.toFixed(2)} m`;
    ui.floorSelect.appendChild(option);
  }

  const radio = coverage.radio;
  ui.radioFreq.textContent = `${radio.frequency_mhz} MHz`;
  ui.radioSf.textContent = `SF${radio.sf}`;
  ui.radioBw.textContent = `${radio.bandwidth_khz} kHz · ${radio.coding_rate}`;
  ui.radioPower.textContent = `${radio.tx_power_dbm} dBm`;
  ui.trafficTtl.textContent = String(coverage.traffic.ttl);
  ui.propagationType.textContent=`로그거리 n=${rfPrecheck.model.path_loss_exponent} + BIM 두께·ITU-R P.2040`;ui.wallLoss.textContent=`A(f) × 벽체 통과두께`;ui.slabLoss.textContent=`A(f) × 슬래브 통과두께`;if(ui.concreteEpsilon)ui.concreteEpsilon.textContent=Number(rfPrecheck.model.concrete_epsilon_real??5.24).toFixed(2);if(ui.concreteSigma)ui.concreteSigma.textContent=`${Number(rfPrecheck.model.concrete_conductivity_s_m??0.04336).toFixed(5)} S/m`;if(ui.concreteAttenuation)ui.concreteAttenuation.textContent=`${Number(rfPrecheck.model.concrete_attenuation_db_per_m??30.989).toFixed(2)} dB/m`;ui.shadowSigma.textContent=`${rfPrecheck.model.shadow_sigma_db} dB`;ui.rxSensitivity.textContent=`${rfPrecheck.model.receiver_sensitivity_dbm} dBm`;ui.modelStatus.textContent=reachabilityLoaded?'ns-3 V16 두께 기반 메쉬 데이터 연결됨':'V16 목적지별 경로 실험 필요';
  if(ui.heatPathLossValue)ui.heatPathLossValue.textContent=`${rfPrecheck.model.reference_loss_db_at_1m.toFixed(1)} + ${(10*rfPrecheck.model.path_loss_exponent).toFixed(1)}·log10(d)`;if(ui.heatWallLossValue)ui.heatWallLossValue.textContent=`${Number(rfPrecheck.model.concrete_attenuation_db_per_m).toFixed(2)} × t_wall`;if(ui.heatSlabLossValue)ui.heatSlabLossValue.textContent=`${Number(rfPrecheck.model.concrete_attenuation_db_per_m).toFixed(2)} × t_slab`;if(ui.heatSensitivityValue)ui.heatSensitivityValue.textContent=String(rfPrecheck.model.receiver_sensitivity_dbm);if(ui.heatEquation)ui.heatEquation.textContent=`RSSI = ${coverage.radio.tx_power_dbm} − [${rfPrecheck.model.reference_loss_db_at_1m.toFixed(1)} + ${(10*rfPrecheck.model.path_loss_exponent).toFixed(1)}·log10(d) + ${Number(rfPrecheck.model.concrete_attenuation_db_per_m).toFixed(2)}·(t_wall+t_slab)]`;

  populateReachSourceOptions();
  initPerformanceDashboard();
  updateMetrics(coverage);
  applyRenderMode();
  updateFloorVisibility();
  setMode('network');
  ui.loading.hidden = true;
}

ui.openResults.addEventListener('click', () => openResultsDrawer('summary'));
ui.openResultsInline.addEventListener('click', () => openResultsDrawer('summary'));
ui.closeResults.addEventListener('click', () => { ui.resultsDrawer.hidden = true; });
document.querySelectorAll('.results-tab').forEach(button => button.addEventListener('click', () => selectResultsTab(button.dataset.resultTab)));
ui.routeSearch.addEventListener('input', () => { routeTablePage = 0; renderRouteTable(); });
ui.routeTableDataset.addEventListener('change', () => { routeTablePage = 0; renderRouteTable(); });
ui.routePrev.addEventListener('click', () => { routeTablePage = Math.max(0, routeTablePage - 1); renderRouteTable(); });
ui.routeNext.addEventListener('click', () => { routeTablePage += 1; renderRouteTable(); });

ui.modeNetwork.addEventListener('click', () => setMode('network'));
ui.modeHeatmap.addEventListener('click',()=>setMode('heatmap'));ui.modeProbability.addEventListener('click',()=>setMode('probability'));ui.modeRoute.addEventListener('click',()=>setMode('route'));ui.heatFieldBasis.addEventListener('change',()=>{heatmapCache.clear();if(mode==='heatmap'||mode==='probability')applyHeatmap(false);});
ui.zoneMain?.addEventListener('click',()=>setActiveZone('main'));
ui.zoneParking?.addEventListener('click',()=>setActiveZone('parking'));
ui.floorSelect.addEventListener('change', () => updateFloorVisibility(true));
ui.renderMode.addEventListener('change', applyRenderMode);
ui.fitView.addEventListener('click', frameView);
ui.routeDataset.addEventListener('change', () => {
  if(ui.routeDataset.value) selectReachSource(ui.routeDataset.value);
});
ui.routeViewSingle.addEventListener('click', () => {
  routeView='single';routeAutoplay=false;playing=false;elapsedSeconds=0;lastTickMs=null;renderRoute();
  if(reachSourceData) startRouteAutoplay();
  else setAutoplayStatus('3D 노드를 클릭하면 그 노드에서 도달 가능한 모든 목적지 경로가 자동으로 연속 재생됩니다.');
});
ui.routeViewAll.addEventListener('click', () => {
  routeView='all';stopRouteAutoplay({keepRoute:false});renderRoute();
});
ui.reachTargetSelect.addEventListener('change',()=>{
  routeAutoplay=false;routePlaylist=[];routePlaylistIndex=0;
  reachTargetAddress=ui.reachTargetSelect.value;playing=false;elapsedSeconds=0;lastTickMs=null;renderReachTargetRoute();
  setAutoplayStatus('수동 목적지 선택 · 재생 버튼을 누르면 이 경로를 반복 재생합니다.');
  ui.playButton.textContent='재생';
});
ui.playButton.addEventListener('click', () => {
  if(routeView!=='single'||!reachSourceData)return;
  if(routeAutoplay){
    playing=!playing;lastTickMs=null;updateAutoplayStatus();return;
  }
  if(ui.playButton.textContent.includes('다시') || !currentRoute()){
    startRouteAutoplay();return;
  }
  playing=!playing;lastTickMs=null;ui.playButton.textContent=playing?'일시정지':'재생';
});
ui.progressSlider.addEventListener('input', () => {
  if(routeAutoplay){routeAutoplay=false;routePlaylist=[];routePlaylistIndex=0;playing=false;ui.playButton.textContent='연속 재생';setAutoplayStatus('수동 재생 위치 조정 · 연속 재생은 일시 해제되었습니다.');}
  const route=currentRoute();if(!route)return;elapsedSeconds=route.latency_s*Number(ui.progressSlider.value)/1000;updatePulse();
});
document.querySelectorAll('[data-edit-role]').forEach(button => {
  button.addEventListener('click', () => {
    selectedEditRole = button.dataset.editRole;
    document.querySelectorAll('[data-edit-role]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    if (addMode) ui.editStateBadge.textContent = `${ROLE_META[selectedEditRole].editLabel} 추가`;
  });
});

ui.addMode.addEventListener('click', () => {
  if (mode !== 'network') setMode('network');
  if (ui.floorSelect.value === 'all') {
    ui.floorSelect.value = '1';
    updateFloorVisibility(true);
  }
  addMode = !addMode;
  controls.enabled = !addMode;
  ui.addMode.setAttribute('aria-pressed', String(addMode));
  ui.addMode.textContent = addMode ? '추가 모드 종료' : '노드 추가 모드';
  ui.editStateBadge.textContent = addMode ? `${ROLE_META[selectedEditRole].editLabel} 추가` : (placementDirty ? '수정됨' : '보기');
  ui.editStateBadge.classList.toggle('editing', addMode);
  ui.editStateBadge.classList.toggle('dirty', !addMode && placementDirty);
});
ui.applyCoordinates.addEventListener('click', applySelectedCoordinates);
ui.deleteNode.addEventListener('click', deleteSelectedNode);
ui.downloadJson.addEventListener('click', exportPlacementJson);
ui.downloadCsv.addEventListener('click', exportPlacementCsv);
ui.importJson.addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const payload = JSON.parse(await file.text());
    if (!Array.isArray(payload.nodes)) throw new Error('nodes 배열이 없는 JSON입니다.');
    nodes = structuredClone(payload.nodes);
    placement = structuredClone(payload);
    selectedAddress = null;
    placementDirty = true;
    rebuildMarkers();
    clearSelection();
    markPlacementDirty('JSON 배치를 불러왔습니다. V16 RF precheck는 로딩 시점 배치에 고정되어 있으므로 obstacle matrix와 ns-3를 다시 생성해야 합니다.');
    updatePlacementEditor();
  } catch (error) {
    ui.placementValidation.textContent = `JSON 불러오기 실패: ${error.message}`;
    ui.placementValidation.classList.add('warn');
  } finally {
    event.target.value = '';
  }
});
ui.resetPlacement.addEventListener('click', () => {
  if (!initialPlacement?.nodes) return;
  nodes = structuredClone(initialPlacement.nodes);
  placement = structuredClone(initialPlacement);
  placementDirty = false;
  selectedAddress = null;
  heatmapCache.clear();
  ui.editStateBadge.textContent = '보기';
  ui.editStateBadge.classList.remove('dirty', 'editing');
  rebuildMarkers();
  clearSelection();
  updatePlacementEditor();
});

renderer.domElement.addEventListener('pointerdown', event => {
  updatePointerRay(event);
  const visibleMarkers = nodeGroup.children.filter(child => child.visible);
  const markerHits = raycaster.intersectObjects(visibleMarkers, false);
  if (markerHits.length) {
    selectNode(markerHits[0].object.userData.address);
    if (mode === 'network' && addMode) {
      draggingNode = true;
      nodeDragMoved = false;
      dragPointerId = event.pointerId;
      controls.enabled = false;
      renderer.domElement.setPointerCapture?.(event.pointerId);
    }
    return;
  }
  if (addMode && mode === 'network') {
    const floor = currentEditFloor();
    if (!floor) return;
    const point = placementPoint(event, floor.elevation + ROLE_META[selectedEditRole].height);
    if (point) addNodeAt(point);
  } else if (mode === 'network') {
    clearSelection();
  }
});

renderer.domElement.addEventListener('pointermove', event => {
  if (!draggingNode || !selectedAddress || mode !== 'network') return;
  const node = nodes.find(item => item.address === selectedAddress);
  if (!node) return;
  const point = placementPoint(event, Number(node.position_m.z));
  if (!point) return;
  const ifc = glbToIfc(point);
  const nextX = Number(ifc.x.toFixed(3));
  const nextY = Number(ifc.y.toFixed(3));
  if (Math.abs(nextX - Number(node.position_m.x)) > 0.002 || Math.abs(nextY - Number(node.position_m.y)) > 0.002) nodeDragMoved = true;
  node.position_m.x = nextX;
  node.position_m.y = nextY;
  markerByAddress.get(node.address)?.position.copy(ifcToGlb(node.position_m));
  ui.coordX.value = Number(node.position_m.x).toFixed(3);
  ui.coordY.value = Number(node.position_m.y).toFixed(3);
  ui.coordZ.value = Number(node.position_m.z).toFixed(3);
  ui.selectedPosition.textContent = `${Number(node.position_m.x).toFixed(1)}, ${Number(node.position_m.y).toFixed(1)}, ${Number(node.position_m.z).toFixed(1)} m`;
});

function finishNodeDrag(event) {
  if (!draggingNode) return;
  draggingNode = false;
  controls.enabled = !addMode;
  if (dragPointerId != null) renderer.domElement.releasePointerCapture?.(dragPointerId);
  dragPointerId = null;
  if (nodeDragMoved) {
    markPlacementDirty();
    updatePlacementEditor();
  }
  nodeDragMoved = false;
  if (selectedAddress) selectNode(selectedAddress);
}
renderer.domElement.addEventListener('pointerup', finishNodeDrag);
renderer.domElement.addEventListener('pointercancel', finishNodeDrag);
window.addEventListener('resize', resize);

function animate(nowMs) {
  requestAnimationFrame(animate);
  if (mode === 'route' && routeView === 'single' && playing) {
    const route = currentRoute();
    if (route) {
      if (lastTickMs == null) lastTickMs = nowMs;
      const speed = Number(ui.speedSelect.value || 1);
      elapsedSeconds += (nowMs - lastTickMs) / 1000 * speed;
      lastTickMs = nowMs;
      if (elapsedSeconds > route.latency_s + ROUTE_AUTOPLAY_GAP_S) {
        if (routeAutoplay) {
          advanceRouteAutoplay();
        } else {
          elapsedSeconds = 0;
          lastTickMs = nowMs;
          updatePulse();
        }
      } else {
        updatePulse();
      }
    }
  }
  if (failedHalo) {
    const scale = 1 + Math.sin(nowMs * .004) * .08;
    failedHalo.scale.setScalar(scale);
  }
  controls.update();
  renderer.render(scene, camera);
}

resize();
frameView();
animate(0);
loadData().catch(error => {
  ui.loading.innerHTML = `<strong>불러오기 실패</strong><small>${error.message}</small>`;
  console.error(error);
});

// V17: 자가회복 시험 모듈(selfheal-ui.js)이 쓰는 3D 표시 연동
window.gopherTwin = {
  showSelfHealTrial({ prePath = [], postPath = [], failed = null } = {}) {
    clearOverlay();
    const at = address => markerByAddress.get(address)?.position;
    const draw = (path, radius, color, opacity, order) => {
      for (let i = 0; i + 1 < path.length; i += 1) {
        const a = at(path[i]), b = at(path[i + 1]);
        if (!a || !b) continue;
        const line = createLinkCylinder(a, b, radius, color, opacity);
        if (line) { line.renderOrder = order; overlayGroup.add(line); }
      }
    };
    draw(prePath, .11, 0xffb347, .55, 20);
    draw(postPath, .17, 0x36d58b, .98, 24);
    const failedPosition = failed ? at(failed) : null;
    if (failedPosition) {
      const halo = new THREE.Mesh(new THREE.SphereGeometry(1.7, 20, 14), new THREE.MeshBasicMaterial({ color: 0xff3148, transparent: true, opacity: .42, depthTest: false, depthWrite: false }));
      halo.position.copy(failedPosition); halo.renderOrder = 26; halo.raycast = () => {};
      overlayGroup.add(halo); failedHalo = halo;
    }
  },
  clearSelfHeal() { clearOverlay(); },
  refreshGates() { if (performance) renderSummaryDashboard(); }
};
