(async () => {
  const status = document.getElementById('status');
  const show = message => { if (status) status.textContent = message; };
  const ownUrl = new URL(chrome.runtime.getURL('reload.html'));
  const requested = new URL(location.href);
  const target = requested.searchParams.get('version');
  if (window !== window.top || ownUrl.hostname !== chrome.runtime.id ||
      requested.protocol !== ownUrl.protocol || requested.hostname !== ownUrl.hostname ||
      requested.pathname !== ownUrl.pathname ||
      [...requested.searchParams.keys()].join(',') !== 'version' ||
      !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(target ?? '')) {
    show('This update request is invalid. Close this tab.');
    return;
  }

  // getManifest describes running code; this private resource is the disk copy.
  const response = await fetch(chrome.runtime.getURL('manifest.json'), {
    cache: 'no-store', signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) { show('The update files are not ready. Run setup again.'); return; }
  const text = await response.text();
  if (text.length > 32768 || JSON.parse(text).version !== target) {
    show('The update files are not ready. Run setup again.');
    return;
  }
  if (chrome.runtime.getManifest().version === target) {
    show('Personal Assistant is already current. Close this tab.');
    return;
  }
  // Chrome 152 can disable an unpacked extension when it reloads itself while
  // an extension page owns API work. Keep this page informational only.
  show('Update ready. Open chrome://extensions and click Reload for Personal Assistant once, then close this tab.');
})().catch(() => {
  const status = document.getElementById('status');
  if (status) status.textContent = 'The update could not be checked. Run setup again.';
});
