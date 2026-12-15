// 단일 시험 앱 덮어쓰기: 프로그램 식별 정보 표시, 3D 보조 버튼.
const info = await (await fetch('./build-info.json', { cache: 'no-store' })).json();
window.gopherProgram.info = info;
window.gopherProgram.csvLines = [
  ['시험 프로그램', `${info.product} · ${info.program}`],
  ['프로그램 버전', info.app_version],
  ['시뮬레이터', info.simulator],
  ['시뮬레이터(wasm) SHA-256', info.sha256.simulator_wasm]
];

const head = document.querySelector('#selfhealDrawer .results-head > div');
const line = document.createElement('small');
line.className = 'ktl-program';
line.textContent = `시험 프로그램 v${info.app_version} · 오프라인 · ${info.simulator} · wasm SHA-256 ${info.sha256.simulator_wasm}`;
line.title = Object.entries(info.sha256).map(([k, v]) => `${k}: ${v}`).join('\n');
head.appendChild(line);

const status = document.getElementById('modelStatus');
const fixStatus = () => { const text = '자가회복 시험 · 오프라인'; if (status.textContent !== text) status.textContent = text; };
fixStatus();
new MutationObserver(fixStatus).observe(status, { childList: true, characterData: true, subtree: true });

const tools = document.createElement('div');
tools.className = 'ktl-tools';
tools.innerHTML = '<button type="button" data-act="fit">화면 맞춤</button><button type="button" data-act="clear">경로 지우기</button>';
tools.addEventListener('click', event => {
  const act = event.target.dataset.act;
  if (act === 'fit') document.getElementById('fitView')?.click();
  if (act === 'clear') window.gopherTwin?.showSelfHealTrial?.({});
});
document.querySelector('.viewer-area').appendChild(tools);
document.getElementById('selfhealDrawer').hidden = false;

// 도구줄 문구를 시험 화면에 맞춘다.
const hint = document.querySelector('.viewer-toolbar > span:last-child');
if (hint) hint.textContent = '빈 공간 드래그: 회전 · 휠: 확대/축소 · 결과 표의 행 클릭: 장애 전 경로(주황) · 회복 후 경로(초록) · 장애 노드(빨강) 표시';

// 3D 영역이 좁아졌으므로 모델을 다 읽은 뒤 크기를 다시 재고 화면에 맞춘다.
const loading = document.getElementById('loading');
const refit = () => { window.dispatchEvent(new Event('resize')); document.getElementById('fitView')?.click(); };
if (loading.hidden) refit();
else new MutationObserver((_list, observer) => { if (loading.hidden) { observer.disconnect(); refit(); } }).observe(loading, { attributes: true, attributeFilter: ['hidden'] });
