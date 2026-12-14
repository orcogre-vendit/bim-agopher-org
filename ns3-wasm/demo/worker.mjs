// ns-3(wasm)를 워커에서 실행한다. 메시지: { placement: ArrayBuffer, obstacles: ArrayBuffer, args: string[] }
import createModule from '../dist/ns3-gopher.mjs';
self.onmessage = async ({ data }) => {
  const log = [];
  try {
    const mod = await createModule({ print: t => log.push(t), printErr: t => log.push(t) });
    mod.FS.mkdir('/in'); mod.FS.mkdir('/out');
    mod.FS.writeFile('/in/placement.csv', new Uint8Array(data.placement));
    mod.FS.writeFile('/in/obstacles.csv', new Uint8Array(data.obstacles));
    const started = performance.now();
    const code = mod.callMain(['--placement=/in/placement.csv', '--obstacles=/in/obstacles.csv', '--output=/out/result.json', ...data.args]);
    const ms = performance.now() - started;
    const text = code === 0 ? mod.FS.readFile('/out/result.json', { encoding: 'utf8' }) : null;
    self.postMessage({ code, ms, text, log });
  } catch (error) { self.postMessage({ code: -1, error: String(error), log }); }
};
