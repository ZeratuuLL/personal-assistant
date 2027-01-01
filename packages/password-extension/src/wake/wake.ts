/** The hidden page that outlives the service worker. It passes on what `listen.ts` notices. */
declare const chrome: {runtime: {sendMessage(message: unknown): Promise<unknown>}};
new Worker('listen.js').onmessage = event => { void chrome.runtime.sendMessage(event.data).catch(() => {}); };
