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
  return `Recording could not start. ${message}`;
}

// `button` is Record and Stop, `notice` says what the recording is doing. What it needs of the page:
//   place()            which chat's message box is on screen, 'new' for a new chat's, '' for none
//   mayRecord()        whether that box takes a recording now
//   transcribe(blob)   the recording's text, or an error whose message is a sentence for the person
//   insert(spoken)     put text into the box
//   changed()          draw the page's own controls again, which calls render()
function createVoice({ button, notice, place, mayRecord, transcribe, insert, changed }) {
  const UNPLACED = 'This recording is not in a message yet.';
  // idle; asking for the microphone; recording {since}; working, while its text is asked for;
  // kept {why}, until Try again or Delete; blocked {why}, when no recording was made.
  let state = { name: 'idle' };
  let open = null;    // the microphone while asking or recording: {home, context, stream, recorder, done, pieces, bytes}
  let audio = null;   // a promise of the finished recording, until its text is in a box or it is deleted
  let drawn = null;   // the state the notice shows
  let clock = 0;

  const isBusy = () => ['asking', 'recording', 'working'].includes(state.name);

  function become(name, more) {
    state = { name, ...more };
    changed();
  }

  function release(mic) {
    if (mic.stream) for (const track of mic.stream.getTracks()) track.stop();
    if (mic.context && mic.context.state !== 'closed') mic.context.close();
  }

  // The microphone at the iPhone's rate and on one channel, or as it is where a browser cannot do that.
  function speech({ context, stream }) {
    try {
      const end = new MediaStreamAudioDestinationNode(context, { channelCount: 1 });
      context.createMediaStreamSource(stream).connect(end);
      return end.stream;
    } catch {
      return stream;
    }
  }

  async function record() {
    if (state.name !== 'idle' && state.name !== 'blocked') return;  // a second click
    if (!window.isSecureContext || !navigator.mediaDevices) {
      become('blocked', { why: 'Recording works only when this page is opened over HTTPS or on 127.0.0.1.' });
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
      try { mic.context = new AudioContext({ sampleRate: VOICE_RATE }); } catch { /* not at this rate */ }
      mic.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (mic.context) await mic.context.resume();
      if (open !== mic) {  // cancelled, or another chat was opened meanwhile
        release(mic);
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
      // The microphone was unplugged or taken away, or the browser gave up.
      const lost = () => { if (open === mic) keep(`Recording ended by itself. ${UNPLACED}`); };
      mic.stream.getAudioTracks()[0].onended = lost;
      mic.done.then(lost);
      recorder.start(1000);
    } catch (error) {
      release(mic);
      if (open !== mic) return;
      open = null;
      become('blocked', { why: microphoneProblem(error) });
    }
  }

  // End the recording and let go of the microphone. The recorder gives its last piece shortly after.
  function finish() {
    const mic = open;
    open = null;
    if (mic.recorder.state !== 'inactive') mic.recorder.stop();
    audio = mic.done.then(() => {
      release(mic);
      while (mic.bytes > VOICE_MAX_BYTES) mic.bytes -= mic.pieces.pop().size;
      return new Blob(mic.pieces, { type: 'audio/mp4' });
    });
  }

  function keep(why) {
    finish();
    become('kept', { why });
  }

  // Stop, or Try again: ask for the text and put it into the message box on screen, but only while
  // that box is still the one on screen. In another place the text is dropped and the recording stays.
  async function write() {
    if (state.name === 'recording') finish();
    else if (state.name !== 'kept') return;  // a second click
    const home = place();
    become('working');
    try {
      const recording = await audio;
      if (!recording.size) {
        audio = null;
        become('blocked', { why: 'Nothing was recorded. Record again.' });
        return;
      }
      const text = await transcribe(recording);
      if (!text.trim()) throw new Error('No speech was heard in it.');
      await inFront();
      if (place() !== home) {
        become('kept', { why: UNPLACED });
        return;
      }
      audio = null;
      state = { name: 'idle' };
      insert(text);
      changed();
    } catch (error) {
      become('kept', { why: `Your recording was not turned into text. ${error.message}` });
    }
  }

  // Text that arrives while nobody sees the page waits until somebody does.
  function inFront() {
    return new Promise((resolve) => {
      const look = () => {
        if (document.visibilityState !== 'visible') return;
        document.removeEventListener('visibilitychange', look);
        resolve();
      };
      document.addEventListener('visibilitychange', look);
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
    if (!open || place() === open.home) return;
    if (state.name === 'recording') keep(UNPLACED);
    else discard();
  }

  function render() {
    const { name } = state;
    button.disabled = name !== 'recording' && (!['idle', 'blocked'].includes(name) || !mayRecord());
    button.dataset.state = name;
    button.setAttribute('aria-label', name === 'recording' ? 'Stop recording'
      : name === 'working' ? 'Turning your recording into text' : 'Record');
    if (drawn === state) return;  // so that its buttons keep the keyboard focus
    drawn = state;
    clearInterval(clock);
    notice.hidden = name === 'idle';
    notice.dataset.state = name;
    const text = document.createElement('span');
    text.className = 'voice-text';
    text.textContent = { idle: '', asking: 'Waiting for the microphone…', recording: 'Recording',
      working: 'Turning your recording into text…', kept: `${state.why} Try again puts the text in this chat.`, blocked: state.why }[name];
    notice.replaceChildren(text);
    if (name === 'recording') {
      const time = document.createElement('span');
      time.className = 'voice-time';
      time.setAttribute('aria-live', 'off');
      const { since } = state;
      const tick = () => { time.textContent = voiceClock(Date.now() - since); };
      tick();
      clock = setInterval(tick, 500);
      notice.append(time);
    }
    const action = (label, onclick) => {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = 'button';
      node.textContent = label;
      node.addEventListener('click', onclick);
      notice.append(node);
    };
    if (name === 'asking') action('Cancel', discard);
    if (name === 'kept') {
      action('Try again', write);
      action('Delete', discard);
    }
    if (name === 'blocked') action('Close', discard);
  }

  button.addEventListener('click', () => {
    if (state.name === 'recording') write();
    else record();
  });
  // The page is left: let go of the microphone. A page brought back later finds the recording kept.
  window.addEventListener('pagehide', () => {
    if (!open) return;
    const mic = open;
    if (state.name === 'recording') keep(UNPLACED);
    else discard();
    release(mic);
  });
  window.addEventListener('beforeunload', (event) => {
    if (state.name === 'recording' || audio) event.preventDefault();
  });

  return { isBusy, moved, render };
}
