// The one recording this page can hold, from Record until its text is in the message box.
//
// The page only records. After Stop the whole recording goes once to the agent server, which turns
// it into text. The recording stays in this page's memory until its text is in the box or the
// person deletes it, and nothing is tried again by itself. The iPhone app follows the same rules.
'use strict';

// The iPhone's format: AAC in MP4, one channel, 16 kHz, about 0.24 MB a minute.
const VOICE_TYPE = 'audio/mp4;codecs=mp4a.40.2';
const VOICE_RATE = 16000;
const VOICE_BITS = 32000;
const VOICE_MAX_BYTES = 16 * 1024 * 1024;  // the server takes no more
const VOICE_TAIL_MS = 300;                 // recorded after Stop: the last sound takes about 0.2 s to reach the file
const VOICE_SPARE_BYTES = 64 * 1024;       // recording ends this long before that; a piece is about 4 KB

// Pure: what to add to a message box that holds `text`: spoken text starts on a new line.
function spokenAfter(text, spoken) {
  return (!text || text.endsWith('\n') ? '' : '\n') + spoken;
}

// Pure: a time as 0:07 or 12:34.
function voiceClock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// Pure: why recording did not start, from the browser's error.
function microphoneProblem({ name, message }) {
  if (name === 'NotAllowedError') {
    return 'This page may not use the microphone. Allow it in the browser’s settings for this page, '
      + 'and on a Mac also in System Settings, under Privacy & Security, Microphone.';
  }
  if (name === 'NotFoundError') return 'No microphone was found. Connect one, then record again.';
  if (name === 'NotReadableError') return 'The microphone could not be used. Another app may be using it.';
  return `Recording could not start. ${message}`.trim().replace(/[^.!?]$/, '$&.');
}

// Pure: how loud `samples` are, from 0 at -60 dB or less to 1 at full level.
function voiceLevel(samples) {
  const peak = samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
  return Math.min(1, Math.max(0, 1 + Math.log10(peak) / 3));
}

// `button` is Record and Stop, `notice` says what the recording is doing. What it needs of the page:
//   place()            which chat's message box is on screen, 'new' for a new chat's, '' when none
//                      can take text now
//   opening()          the chat that is on screen but still being read, '' when there is none
//   mayRecord()        whether that box takes a recording now
//   composing()        whether an input method is composing a word in the box
//   transcribe(blob)   the recording's text, or an error whose message is a sentence for the person
//   insert(spoken)     put text into the box
//   changed()          draw the page's own controls again, which calls render()
function createVoice({ button, notice, place, opening, mayRecord, composing, transcribe, insert, changed }) {
  const UNPLACED = 'This recording is not in a message yet.';
  // idle; asking for the microphone; recording {since}; working, while its text is asked for;
  // kept {why, useless}, until Try again or Delete; blocked {why}, when no recording was made.
  let state = { name: 'idle' };
  // The microphone while asking or recording: {home, context, stream, name, source, meter, end, recorder,
  // done, pieces, bytes}. It holds the parts of the sound's way, so that they last as long as it does.
  let open = null;
  let ending = null;  // the same, from Stop until the recorder has given its last piece
  let device = '';    // the name of the microphone that made the finished recording
  let audio = null;   // a promise of the finished recording, until its text is in a box or it is deleted
  let drawn = {};     // the state the notice shows, and whether Try again was on
  let clock = 0;
  let look = () => {};  // looks again whether waiting text can go into the box; see boxReady

  const isBusy = () => ['asking', 'recording', 'working'].includes(state.name);

  function become(name, more) {
    state = { name, ...more };
    changed();
  }

  // End what still records and let go of the microphone. Safe to repeat.
  function release(mic) {
    if (mic.recorder && mic.recorder.state !== 'inactive') mic.recorder.stop();
    if (mic.stream) for (const track of mic.stream.getTracks()) {
      track.stop();
      track.onended = null;  // Chrome holds on to a stopped track, and through this to the whole recording
    }
    if (mic.context && mic.context.state !== 'closed') mic.context.close();
  }

  // The microphone at the iPhone's rate and on one channel, or as it is where a browser cannot do that.
  // The meter sits in between, so it hears what is recorded.
  function speech(mic) {
    try {
      const end = new MediaStreamAudioDestinationNode(mic.context, { channelCount: 1 });
      const meter = new AnalyserNode(mic.context, { fftSize: 2048 });
      const source = mic.context.createMediaStreamSource(mic.stream);
      source.connect(meter).connect(end);
      Object.assign(mic, { source, meter, end });
      return end.stream;
    } catch {
      return mic.stream;
    }
  }

  async function record() {
    if (state.name !== 'idle' && state.name !== 'blocked') return;  // a second click
    if (!window.isSecureContext || !navigator.mediaDevices) {
      become('blocked', { why: 'Recording works only when this page is opened over HTTPS, or as localhost or 127.0.0.1.' });
      return;
    }
    if (typeof MediaRecorder !== 'function' || !MediaRecorder.isTypeSupported(VOICE_TYPE)) {
      become('blocked', { why: 'This browser cannot record in the needed format, AAC in MP4. Use a current Chrome or Safari.' });
      return;
    }
    const mic = { home: place(), pieces: [], bytes: 0 };
    open = mic;
    become('asking');
    try {
      // It plays nothing. Without an output, a headset that changes its mode for the microphone cannot disturb it.
      try { mic.context = new AudioContext({ sampleRate: VOICE_RATE, sinkId: { type: 'none' } }); } catch { /* not at this rate */ }
      // 'default' is Chrome's name for the microphone chosen in the system's settings; others choose as usual.
      mic.stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { ideal: 'default' }, channelCount: 1 } });
      mic.name = mic.stream.getAudioTracks()[0].label;
      // The microphone was unplugged or taken away, or the browser gave up.
      const lost = () => {
        if (open !== mic) return;
        if (mic.recorder) keep(`Recording ended by itself. ${UNPLACED}`);
        else block('The microphone was lost before recording began. Record again.');
      };
      mic.stream.getAudioTracks()[0].onended = lost;
      if (open === mic && mic.context) await mic.context.resume();
      if (open !== mic) {  // cancelled, or another chat was opened meanwhile
        release(mic);
        return;
      }
      if (!mayRecord()) {
        block('Recording did not start, because a reply is running in this chat.');
        return;
      }
      const recorder = new MediaRecorder(speech(mic), { mimeType: VOICE_TYPE, audioBitsPerSecond: VOICE_BITS });
      mic.recorder = recorder;
      mic.done = new Promise((resolve) => { recorder.onstop = resolve; });
      recorder.ondataavailable = ({ data }) => {
        mic.pieces.push(data);
        mic.bytes += data.size;
        if (open === mic && mic.bytes > VOICE_MAX_BYTES - VOICE_SPARE_BYTES) {
          keep('Recording ended: it cannot be any longer.');
        }
      };
      recorder.onstart = () => { if (open === mic) become('recording', { since: Date.now() }); };
      mic.done.then(lost);
      recorder.start(1000);
    } catch (error) {
      if (open === mic) block(microphoneProblem(error));
      else release(mic);
    }
  }

  // Say why no recording was made.
  function block(why) {
    release(open);
    open = null;
    become('blocked', { why });
  }

  // End the recording after `tail` and let go of the microphone. The recorder's last piece comes shortly after.
  function finish(tail) {
    const mic = open;
    open = null;
    ending = mic;
    device = mic.name;
    if (tail) setTimeout(release, tail, mic);
    else release(mic);
    audio = mic.done.then(() => {
      release(mic);
      ending = null;
      return new Blob(mic.pieces, { type: 'audio/mp4' });
    });
  }

  function keep(why) {
    finish(0);
    become('kept', { why });
  }

  // Stop, or Try again: ask for the text and put it into the message box on screen, but only while
  // that box is still the one on screen. In another place the text is dropped and the recording stays.
  async function write() {
    const home = place();
    if (!home) return;
    if (state.name === 'recording') finish(VOICE_TAIL_MS);
    else if (state.name !== 'kept') return;  // a second click
    become('working');
    try {
      const recording = await audio;
      if (!recording.size) {
        audio = null;
        become('blocked', { why: 'Nothing was recorded. Record again.' });
        return;
      }
      if (recording.size > VOICE_MAX_BYTES) {
        become('kept', { why: 'This recording is too long to be turned into text.', useless: true });
        return;
      }
      const text = await transcribe(recording);
      if (!text.trim()) throw Object.assign(new Error('No speech was heard in it.'), { code: 'no_speech' });
      await boxReady(home);
      if (place() !== home) {
        become('kept', { why: UNPLACED });
        return;
      }
      audio = null;
      state = { name: 'idle' };
      insert(text);
      changed();
    } catch (error) {
      const hint = error.code === 'no_speech' && device ? ` The microphone was “${device}”. `
        + 'On a Mac, choose another one in System Settings, under Sound, Input.' : '';
      become('kept', { why: `Your recording was not turned into text. ${error.message}${hint}` });
    }
  }

  // Text that arrives while nobody sees the page, while a word is being composed, or while its own
  // chat is being read again, waits.
  function boxReady(home) {
    return new Promise((resolve) => {
      look = () => {
        if (document.visibilityState === 'visible' && !composing() && opening() !== home) resolve();
      };
      look();
    });
  }

  // Delete the recording, close the note that there is none, or stop waiting for the microphone.
  function discard() {
    if (open) release(open);
    open = null;
    audio = null;
    become('idle');
  }

  // Another message box may be on screen: a recording never goes on in a place it did not begin in.
  function moved() {
    if (ending && place() !== ending.home) release(ending);
    if (!open || place() === open.home) return;
    if (state.name === 'recording') keep(UNPLACED);
    else discard();
  }

  function render() {
    look();
    const { name } = state;
    // While it waits the button only looks disabled: a disabled one would lose the keyboard focus.
    const waits = name === 'asking' || name === 'working';
    button.disabled = !waits && name !== 'recording' && (name === 'kept' || !mayRecord());
    button.setAttribute('aria-disabled', String(waits));
    button.dataset.state = name;
    button.setAttribute('aria-label', name === 'recording' ? 'Stop recording'
      : name === 'working' ? 'Turning your recording into text' : 'Record');
    const again = name === 'kept' && !state.useless && place() !== '';
    if (drawn.state === state && drawn.again === again) return;  // so that its buttons keep the keyboard focus
    drawn = { state, again };
    clearInterval(clock);
    notice.hidden = name === 'idle';
    notice.dataset.state = name;
    const text = document.createElement('span');
    text.className = 'voice-text';
    text.textContent = { idle: '', asking: 'Waiting for the microphone…', recording: 'Recording',
      working: 'Turning your recording into text…', kept: again ? `${state.why} Try again puts the text in this chat.` : state.why, blocked: state.why }[name];
    notice.replaceChildren(text);
    if (name === 'recording') {
      const part = (kind, words = '') => {
        const node = document.createElement('span');
        node.className = `voice-${kind}`;
        node.textContent = words;
        notice.append(node);
        return node;
      };
      const time = part('time');
      time.setAttribute('aria-live', 'off');
      const { since } = state;
      const { meter } = open;
      const level = meter && part('level').appendChild(document.createElement('span'));
      const samples = meter && new Float32Array(meter.fftSize);
      part('device', open.name);
      const tick = () => {
        const now = voiceClock(Date.now() - since);
        if (time.textContent !== now) time.textContent = now;
        if (!meter) return;
        meter.getFloatTimeDomainData(samples);
        level.style.width = `${Math.round(voiceLevel(samples) * 100)}%`;
      };
      tick();
      clock = setInterval(tick, 100);
    }
    const action = (label, onclick) => {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = 'button';
      node.textContent = label;
      node.addEventListener('click', onclick);
      notice.append(node);
      return node;
    };
    if (name === 'asking') action('Cancel', discard);
    if (name === 'kept') {
      if (!state.useless) action('Try again', write).disabled = !again;
      action('Delete', discard);
    }
    if (name === 'blocked') action('Close', discard);
  }

  button.addEventListener('click', (event) => {
    if (event.detail > 1) return;  // the rest of a double click
    if (state.name === 'recording') write();
    else record();
  });
  // The page is left: let go of the microphone. A page brought back later finds the recording kept.
  window.addEventListener('pagehide', () => {
    if (state.name === 'recording') keep(UNPLACED);
    else if (open) discard();
    if (ending) release(ending);
  });
  document.addEventListener('compositionend', () => look());
  document.addEventListener('visibilitychange', () => {
    look();
    if (ending && document.visibilityState !== 'visible') release(ending);
  });
  window.addEventListener('beforeunload', (event) => {
    if (state.name === 'recording' || audio) event.preventDefault();
  });

  return { isBusy, moved, render };
}
