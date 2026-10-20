// Self-reload for deliberate Hotels upgrades: reload.html?build=<64-hex>. Reloads the
// extension once when the code on disk is the requested build; otherwise does nothing.
(async () => {
  const ownUrl = new URL(chrome.runtime.getURL('reload.html'));
  const requested = new URL(location.href);
  const build = requested.searchParams.get('build');
  if (window !== window.top || requested.protocol !== ownUrl.protocol || requested.hostname !== ownUrl.hostname ||
      requested.pathname !== ownUrl.pathname || [...requested.searchParams.keys()].join(',') !== 'build' ||
      !/^[a-f0-9]{64}$/.test(build ?? '')) return;
  // The running worker may be old; worker.js on disk embeds the release's build digest exactly once.
  const response = await fetch(chrome.runtime.getURL('worker.js'), {cache: 'no-store', signal: AbortSignal.timeout(2000)});
  if (!response.ok) return;
  const text = await response.text();
  if (text.length > 16777216 || !text.includes(JSON.stringify(build))) return;
  // Chrome tears this page down during the reload; never retry from here.
  chrome.runtime.reload();
})().catch(() => {});
