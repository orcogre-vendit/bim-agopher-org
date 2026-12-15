// LoRa 재난통신 디지털 트윈 V17 - 자가회복 시험 단일 앱.
// web/ 안의 파일만 app:// 로 내주고, 그 밖의 네트워크 요청은 모두 막는다(오프라인 동작).
const { app, BrowserWindow, Menu, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const WEB_ROOT = path.join(__dirname, 'web');
const START_URL = 'app://local/index.html?selfheal=1';
const SELFTEST = process.argv.includes('--selftest');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.png': 'image/png', '.svg': 'image/svg+xml'
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

function serve(request) {
  const url = new URL(request.url);
  const file = path.normalize(path.join(WEB_ROOT, decodeURIComponent(url.pathname)));
  if (url.host !== 'local' || !file.startsWith(WEB_ROOT + path.sep)) return new Response('forbidden', { status: 403 });
  try {
    const body = fs.readFileSync(file);
    return new Response(body, { headers: { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' } });
  } catch {
    return new Response('not found', { status: 404 });
  }
}

async function selftest(win) {
  const outDir = process.env.SELFTEST_OUT || process.cwd();
  const errors = [];
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
  const run = code => win.webContents.executeJavaScript(code, true);
  const result = await run(`(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const until = async (test, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (test()) return true; await wait(200); } return false; };
    const runBtn = document.getElementById('shRun');
    if (!await until(() => !runBtn.disabled && document.getElementById('loading').hidden !== false, 60000)) return { error: 'not ready' };
    const auto = document.getElementById('shAutoSeed');
    const fixed = '${process.env.SELFTEST_SEED || ''}';
    if (fixed) { auto.checked = false; auto.dispatchEvent(new Event('change')); document.getElementById('shSeed').value = fixed; }
    runBtn.click();
    if (!await until(() => window.gopherSelfheal.state.result && !window.gopherSelfheal.state.running, 120000)) return { error: 'run timeout' };
    const r = window.gopherSelfheal.state.result;
    document.querySelector('#shRows tr[data-round]').click();
    await wait(1500);
    return { autoSeed: auto.checked, startSeed: document.getElementById('shSeed').value, bodyHash: r.bodyHash, summary: r.summary, csvTail: r.csv.trimEnd().split('\\r\\n').slice(-6), drawerHidden: document.getElementById('selfhealDrawer').hidden, program: window.gopherProgram };
  })()`);
  const image = await win.webContents.capturePage();
  fs.writeFileSync(path.join(outDir, 'selftest.png'), image.toPNG());
  fs.writeFileSync(path.join(outDir, 'selftest.json'), JSON.stringify({ result, errors }, null, 2));
  console.log(JSON.stringify({ result, errors }));
  app.exit(result && result.bodyHash && !errors.length ? 0 : 1);
}

app.whenReady().then(() => {
  protocol.handle('app', serve);
  // 앱 밖으로 나가는 요청은 전부 취소한다.
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const ok = /^(app|blob|data|devtools):/.test(details.url);
    callback({ cancel: !ok });
  });
  session.defaultSession.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('documents'), item.getFilename()) });
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: '보기', submenu: [{ role: 'reload', label: '처음 상태로 다시 열기' }, { role: 'togglefullscreen', label: '전체 화면' }, { role: 'toggleDevTools', label: '개발자 도구' }] },
    { role: 'editMenu', label: '편집' }
  ]));
  const win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1180, minHeight: 720, show: !SELFTEST, backgroundColor: '#1b3448',
    title: 'LoRa 재난통신 디지털 트윈 V17 · 자가회복 시험',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('app://local/')) event.preventDefault(); });
  win.on('page-title-updated', event => event.preventDefault());
  win.loadURL(START_URL);
  if (SELFTEST) win.webContents.once('did-finish-load', () => selftest(win).catch(error => { console.error(error); app.exit(1); }));
});

app.on('window-all-closed', () => app.quit());
void shell;
