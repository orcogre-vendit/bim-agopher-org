// ns-3(WebAssembly) 자가회복 시험을 화면과 분리된 워커에서 실행한다.
import createModule from './ns3/ns3-gopher-v17.mjs';
import { runNs3 } from './selfheal-ns3.js';

self.onmessage = async ({ data }) => {
  try {
    const { result, trials } = await runNs3(createModule, {
      ...data,
      onLine: line => { const match = /^selfheal (\d+)\/(\d+)/.exec(line); if (match) self.postMessage({ type: 'progress', done: Number(match[1]), total: Number(match[2]) }); }
    });
    self.postMessage({ type: 'done', trials, radio: result.radio, simulator: result.simulator });
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message || String(error) });
  }
};
