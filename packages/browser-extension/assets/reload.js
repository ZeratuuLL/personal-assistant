(async () => {
  const ownUrl = new URL(chrome.runtime.getURL('reload.html'));
  const requested = new URL(location.href);
  const target = requested.searchParams.get('version');
  if (window !== window.top || ownUrl.hostname !== chrome.runtime.id ||
      requested.protocol !== ownUrl.protocol || requested.hostname !== ownUrl.hostname ||
      requested.pathname !== ownUrl.pathname ||
      [...requested.searchParams.keys()].join(',') !== 'version' ||
      !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(target ?? '')) return;

  // getManifest describes running code; this private resource is the disk copy.
  const response = await fetch(chrome.runtime.getURL('manifest.json'), {
    cache: 'no-store', signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) return;
  const text = await response.text();
  if (text.length > 32768 || JSON.parse(text).version !== target) return;
  const tab = await chrome.tabs.getCurrent();
  if (!Number.isInteger(tab?.id)) return;
  // The semantic version does not identify the running bytes: setup can replace
  // extension code without changing it. Every explicitly requested activation
  // therefore performs one reload after validating the target disk manifest.
  // Chrome tears down this page during reload; never retry from the page.
  chrome.runtime.reload();
})().catch(() => {});
