// E1 Firefox contextual-identity isolation driver (deterministic).
// Fixes from Codex review: reads the shared DOM channel
// (document.getElementById('result').textContent) which is cross-world in Firefox,
// NOT window.__ISO_RESULT (hidden by the content-script Xray wrapper). Runs the full
// A/B matrix and reports container cookieStoreIds so the runner can assert the
// mapping is stable across restart. All ops in inactive (active:false) tabs.
const BASE = `http://127.0.0.1:${FIXTURE_PORT}`;
const log = (...a) => console.log('[iso]', ...a);
const report = (obj) => fetch(`${BASE}/report`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(obj),
}).catch((e) => log('report-failed', e && e.message));

function openAndRead(cookieStoreId, url, stamp) {
  return new Promise(async (resolve) => {
    let tab;
    const finish = (v) => { if (tab) browser.tabs.remove(tab.id).catch(() => {}); resolve(v); };
    try {
      tab = await browser.tabs.create({ url, cookieStoreId, active: false });
      const deadline = Date.now() + 15000;
      const poll = async () => {
        try {
          // Cross-world DOM channel; cap length defensively before JSON.parse.
          const [text] = await browser.tabs.executeScript(tab.id, {
            code: "(document.getElementById('result')||{}).textContent || 'pending'",
          });
          if (text && text !== 'pending' && text.length < 4096) {
            let parsed; try { parsed = JSON.parse(text); } catch { parsed = null; }
            if (parsed) return finish({ ...parsed, ...stamp });
          }
        } catch (_) {}
        if (Date.now() > deadline) return finish({ ...stamp, error: 'timeout' });
        setTimeout(poll, 250);
      };
      setTimeout(poll, 400);
    } catch (e) { finish({ ...stamp, error: 'open:' + (e && e.message) }); }
  });
}

function wsEcho() {
  return new Promise((resolve) => {
    let ws; const t = setTimeout(() => { try { ws && ws.close(); } catch (_) {} resolve('timeout'); }, 5000);
    try {
      ws = new WebSocket(`ws://127.0.0.1:${FIXTURE_PORT}/echo`);
      ws.onopen = () => ws.send('A');
      ws.onmessage = (m) => { clearTimeout(t); resolve(m.data === 'echo:A' ? 'pass' : 'fail:' + m.data); ws.close(); };
      ws.onerror = () => { clearTimeout(t); resolve('error'); };
    } catch (e) { clearTimeout(t); resolve('exception:' + (e && e.message)); }
  });
}

const setUrl = (marker, phase) => `${BASE}/app?op=set&marker=${marker}&phase=${phase}`;
const checkUrl = (phase) => `${BASE}/app?op=check&phase=${phase}`;

async function main() {
  try {
    const existing = await browser.contextualIdentities.query({});
    const idOf = (name) => (existing.find((c) => c.name === name) || {}).cookieStoreId;
    const restart = !!idOf('isoA');

    const ws = await wsEcho();
    await report({ op: 'ws', phase: restart ? 'restart' : 'fresh', wsEcho: ws, container: '-' });

    if (!restart) {
      const a = await browser.contextualIdentities.create({ name: 'isoA', color: 'blue', icon: 'circle' });
      const b = await browser.contextualIdentities.create({ name: 'isoB', color: 'red', icon: 'circle' });
      await report({ op: 'containers', phase: 'fresh', container: '-', isoA: a.cookieStoreId, isoB: b.cookieStoreId });
      const steps = [
        [a.cookieStoreId, checkUrl('A-empty'), { container: 'A', phase: 'A-empty', expected: 'none' }],
        [a.cookieStoreId, setUrl('A', 'A-write'), { container: 'A', phase: 'A-write', expected: 'A' }],
        [b.cookieStoreId, checkUrl('B-empty'), { container: 'B', phase: 'B-empty', expected: 'none' }],
        [b.cookieStoreId, setUrl('B', 'B-write'), { container: 'B', phase: 'B-write', expected: 'B' }],
        [a.cookieStoreId, checkUrl('A-return'), { container: 'A', phase: 'A-return', expected: 'A' }],
        [b.cookieStoreId, checkUrl('B-return'), { container: 'B', phase: 'B-return', expected: 'B' }],
      ];
      for (const [id, url, stamp] of steps) { const r = await openAndRead(id, url, stamp); await report(r); log(stamp.phase, JSON.stringify(r)); }
      await report({ op: 'sentinel', phase: 'fresh-done', container: '-' });
      log('FRESH-DONE');
    } else {
      const aId = idOf('isoA'), bId = idOf('isoB');
      await report({ op: 'containers', phase: 'restart', container: '-', isoA: aId, isoB: bId });
      for (const [id, c] of [[aId, 'A'], [bId, 'B']]) {
        const r = await openAndRead(id, checkUrl(c + '-after-restart'), { container: c, phase: c + '-after-restart', expected: c });
        await report(r); log(r.phase, JSON.stringify(r));
      }
      await report({ op: 'sentinel', phase: 'restart-done', container: '-' });
      log('RESTART-DONE');
    }
  } catch (e) {
    await report({ op: 'fatal', error: (e && e.message) || 'unknown', container: '-' });
    log('FATAL', e && e.message);
  }
}
main();
