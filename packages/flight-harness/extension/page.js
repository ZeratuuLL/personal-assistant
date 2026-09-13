// Self-contained: Chrome serializes this function into the selected tab's isolated world.
globalThis.unitedPageCommand = async function (operation) {
  if (location.origin !== 'https://www.united.com') throw new Error('WRONG_TAB');
  const visible = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const controls = () => [...document.querySelectorAll('button,a,[role="button"]')].filter(visible);
  const name = e => (e.getAttribute('aria-label') || e.textContent || '').trim();
  const named = pattern => controls().find(e => pattern.test(name(e)));
  const loginForm = () => [...document.querySelectorAll('input')].some(e =>
    visible(e) && (e.type === 'password' || /Email or MileagePlus/i.test(
      (e.getAttribute('aria-label') || '') + [...(e.labels || [])].map(l => l.textContent).join(' '))));
  const challenge = () => [...document.querySelectorAll('h1,h2,[role="alert"],[role="dialog"]')].some(e =>
    visible(e) && /access denied|verify you are human|confirm you.re human|enter (?:the )?(?:verification|security) code/i.test(e.textContent || ''));
  if (operation === 'open-login' && !challenge() && !loginForm()) {
    const button = named(/^(?:sign|log)\s*in$/i);
    if (!button) throw new Error('SITE_CHANGED');
    button.click();
    const deadline=Date.now()+15000;
    while (!loginForm() && !challenge() && Date.now()<deadline) await new Promise(r=>setTimeout(r,200));
  }
  if (!['inspect','open-login'].includes(operation)) throw new Error('INVALID_INPUT');
  const signedIn=!!named(/^(?:sign|log)\s*out$/i);
  const signedOut=!!named(/^(?:sign|log)\s*in$/i) || loginForm();
  const searchForm=!!document.querySelector('#originInput3, input[aria-label="From departing city, airport name, or airport code."]');
  const page = loginForm() ? 'login' : /\/fsr\//.test(location.pathname) ? 'results' : searchForm ? 'booking' : 'unknown';
  return {
    page, session:challenge() ? 'challenge' : signedIn&&!signedOut ? 'authenticated' : signedOut ? 'signed-out' : 'unknown',
    loginForm:loginForm(), searchForm,
    errorShown:[...document.querySelectorAll('[role="alert"],[role="dialog"],h1,h2,h3')].some(e=>
      visible(e) && /something went wrong|unable to sign in|temporarily unavailable/i.test(e.textContent || '')),
  };
};
