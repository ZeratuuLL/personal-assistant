// The device this browser runs on and, with the switch on, where it is: what a message carries
// for the assistant's Location tool.
//
// The position is looked up while a message is written, so Send never waits for it. Only a
// click on the switch may make the browser ask for permission; typing looks up a position only
// when that is already granted. The position is held in this page's memory and dropped after
// 2 minutes. Only the switch itself is stored, for this browser.
'use strict';

const LOCATION_MAX_AGE_MS = 120000;   // an older position is never sent
const LOCATION_REFRESH_MS = 30000;    // between lookups while typing

// Pure: the kind of device, from the browser's user agent. An iPad's browser calls itself a Mac,
// but a Mac has no touch screen.
function deviceKind(userAgent, touchPoints) {
  if (/iPhone/.test(userAgent)) return 'iphone';
  if (/iPad/.test(userAgent)) return 'ipad';
  if (/Macintosh/.test(userAgent)) return touchPoints > 1 ? 'ipad' : 'mac';
  if (/Android/.test(userAgent)) return 'android';
  if (/Windows/.test(userAgent)) return 'windows';
  return /Linux/.test(userAgent) ? 'linux' : 'other';
}

// Pure: a browser position as the server takes it.
function locationReading({ coords, timestamp }, timeZone) {
  return {
    latitude: coords.latitude, longitude: coords.longitude, accuracy_m: coords.accuracy,
    at: new Date(timestamp).toISOString(), time_zone: timeZone,
  };
}

// Pure: a message's `location`: the reading, or why there is none. `problem` is how the last
// lookup failed: 'not_allowed', 'failed' or ''.
function locationField({ on, problem, reading }, now) {
  if (!on) return { unavailable: problem === 'not_allowed' ? 'not_allowed' : 'off' };
  if (reading && now - Date.parse(reading.at) <= LOCATION_MAX_AGE_MS) return reading;
  return { unavailable: problem === 'failed' ? 'failed' : 'not_ready' };
}

(() => {
  const STORE_KEY = 'agent-ui.location';
  const HINTS = {
    '': 'When on, it goes with each message from this browser. The assistant sees it only when it looks it up.',
    not_allowed: 'This browser does not allow it. Allow location for this page in the browser’s settings, then turn this on.',
    ask_again: 'Turned off: the browser needs to ask you again. Turn it on to allow it.',
    failed: 'This device could not find its position. It tries again while you write.',
  };
  const toggle = document.getElementById('location-switch');
  const hint = document.getElementById('location-hint');
  let reading = null;
  let problem = '';      // a key of HINTS
  let looking = false;   // a lookup, or the browser's question, is open
  let lookedAt = 0;
  let watched = null;    // the browser's PermissionStatus, kept so that it goes on reporting changes

  // Read from storage each time, so turning it off in one tab holds for all of them.
  function isOn() {
    try { return localStorage.getItem(STORE_KEY) === 'on'; } catch { return false; }
  }

  function turn(on, why = '') {
    try {
      if (on) localStorage.setItem(STORE_KEY, 'on');
      else localStorage.removeItem(STORE_KEY);
    } catch { /* storage unavailable: it stays off */ }
    problem = why;
    if (!on) reading = null;
    render();
  }

  function render() {
    toggle.checked = isOn();
    hint.textContent = HINTS[problem];
  }

  function lookUp() {
    looking = true;
    lookedAt = Date.now();
    navigator.geolocation.getCurrentPosition((position) => {
      looking = false;
      if (!isOn()) return;
      const found = locationReading(position, Intl.DateTimeFormat().resolvedOptions().timeZone);
      reading = found;
      setTimeout(() => { if (reading === found) reading = null; }, LOCATION_MAX_AGE_MS);
      problem = '';
      render();
    }, (error) => {
      looking = false;
      if (error.code === 1) turn(false, 'not_allowed');  // PERMISSION_DENIED
      else if (isOn()) turn(true, 'failed');
    }, { maximumAge: LOCATION_REFRESH_MS, timeout: LOCATION_REFRESH_MS });
  }

  // The browser's permission now; asks nobody. From then on, losing it turns sharing off at once.
  async function permission() {
    try {
      const status = await navigator.permissions.query({ name: 'geolocation' });
      status.onchange = () => { if (status.state !== 'granted') notPermitted(status.state); };
      watched = status;
      return status.state;
    } catch {
      return 'prompt';  // a browser that cannot say
    }
  }

  function notPermitted(state) {
    turn(false, state === 'denied' ? 'not_allowed' : 'ask_again');
  }

  async function whileTyping() {
    if (!isOn() || looking || Date.now() - lookedAt < LOCATION_REFRESH_MS) return;
    looking = true;
    const state = await permission();
    looking = false;
    if (!isOn()) return;
    if (state === 'granted') lookUp();
    else notPermitted(state);
  }

  toggle.addEventListener('change', () => {
    turn(toggle.checked);
    if (!isOn()) return;
    lookUp();
    permission();  // the answer to this click is lookUp's; this watches for losing it later
  });
  document.getElementById('composer').addEventListener('input', whileTyping);
  window.addEventListener('storage', render);
  render();

  // What to send with the message being taken from the box now.
  globalThis.messageOrigin = () => ({
    device: { kind: deviceKind(navigator.userAgent, navigator.maxTouchPoints), client: 'browser' },
    location: locationField({ on: isOn(), problem, reading }, Date.now()),
  });
})();
