// Browser UI for the local agent server. Plain script, no build step, no dependencies.
//
// Every request is a relative URL on the address the page was opened from. All text
// from the server is written with textContent or text nodes, never parsed as markup.
// A message is sent at most once: nothing here retries a turn request. The server runs the
// reply whether or not this page is connected, so a lost stream is only read again: the chat,
// then the events of the reply it shows running.
//
// An assistant reply is Markdown. The vendored commonmark parser (commonmark.min.js) turns
// it into a syntax tree, and only that tree's known node types become elements here, built
// one by one. No HTML string is ever produced or parsed, so HTML written in a reply shows
// as the text it is. What the user typed is always plain text. That parser knows no tables, so
// addTables gives it those.
//
// A model is always one exact id from the backend's catalog, chosen in a searchable
// picker. What is typed there is only a search query: it is never created, saved or sent.
'use strict';

// Pure: the catalog models matching a typed query, best first.
//
// A model matches through its label, id or resolved id, case-insensitively, and ranks by
// its best field: exact, then prefix, then substring, then subsequence (the query's
// characters in order, spaces ignored). Equal ranks keep catalog order. An empty query
// returns the whole catalog in order; otherwise at most `limit` models are returned.
function rankModels(models, query, limit = 8) {
  const catalog = Array.isArray(models) ? models : [];
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return catalog.slice();
  const letters = needle.replace(/\s+/g, '');
  const inOrder = (text) => {
    let at = 0;
    for (const letter of letters) {
      at = text.indexOf(letter, at);
      if (at < 0) return false;
      at += 1;
    }
    return true;
  };
  const ranked = [];
  catalog.forEach((model, index) => {
    let best = 4;
    for (const field of [model.label, model.id, model.resolved_id]) {
      if (typeof field !== 'string' || !field) continue;
      const text = field.toLowerCase();
      const rank = text === needle ? 0 : text.startsWith(needle) ? 1 : text.includes(needle) ? 2 : inOrder(text) ? 3 : 4;
      if (rank < best) best = rank;
    }
    if (best < 4) ranked.push({ model, index, rank: best });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return ranked.slice(0, limit).map((entry) => entry.model);
}

// Pure: the href to give a link found in a reply, or null when it must not be a link.
//
// Only an absolute http, https or mailto address qualifies. The scheme is read by the same
// URL parser the browser will use to follow the link, so no spelling of another scheme
// (javascript, data, vbscript, upper case, embedded tabs) passes, and a relative address,
// which would point back into this app, does not either. The address is returned unchanged.
function safeHref(destination) {
  if (typeof destination !== 'string' || !destination) return null;
  let url;
  try {
    url = new URL(destination);
  } catch {
    return null;
  }
  return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? destination : null;
}

// Pure: what is said of one tool call, or of `count` neighbouring equal ones. Only the
// load of a skill has `skill`, its name, or '' when the model asked for none that exists.
function callLine({ tool, outcome, skill }, count = 1) {
  const line = skill !== undefined ? skillLine(skill, outcome) : outcome === null ? `Calling tool ${tool}…`
    : outcome === 'completed' ? `Tool ${tool} succeeded`
      : outcome === 'failed' ? `Tool ${tool} failed`
        : outcome === 'cancelled' ? `Tool ${tool} stopped`
          : `Tool ${tool} interrupted, result unknown`;
  return count > 1 ? `${line} (${count} calls)` : line;
}

function skillLine(skill, outcome) {
  const state = outcome === null ? 'Loading skill'
    : outcome === 'completed' ? 'Skill loaded'
      : outcome === 'failed' ? 'Skill failed'
        : outcome === 'cancelled' ? 'Skill stopped'
          : 'Skill interrupted, result unknown';
  return skill ? `${state}: ${skill}` : state;
}

// Pure: a reply's text with its calls ({tool, outcome, at, skill}) and its thinking ({text, at, after})
// where they happened, as an ordered list of {text}, {call, count} and {thinking}. `at` is how much
// of the text came before, `after` how many of the calls. Neighbouring calls of one tool, or
// loads of one skill, with the same outcome share an entry, as do neighbouring blocks of thinking. A saved turn that ended
// without a reply has no text; a running one has its text so far. The iPhone app follows the same rule.
function replyParts(text, calls, thinking) {
  const whole = text || '';
  const parts = [];
  let done = 0;
  let blocks = (thinking || []).filter((block) => block.text.trim());
  const upTo = (at) => {
    const end = Math.min(at, whole.length);
    if (end <= done) return;
    parts.push({ text: whole.slice(done, end) });
    done = end;
  };
  const think = (count) => {
    for (const block of blocks.filter(({ after }) => after <= count)) {
      upTo(block.at);
      const last = parts.at(-1);
      if (last && last.thinking) last.thinking += `\n\n${block.text.trim()}`;
      else parts.push({ thinking: block.text.trim() });
    }
    blocks = blocks.filter(({ after }) => after > count);
  };
  for (const [index, call] of (calls || []).entries()) {
    think(index);
    upTo(call.at);
    const last = parts.at(-1);
    if (last && last.call && call.outcome !== null && last.call.tool === call.tool && last.call.skill === call.skill
      && last.call.outcome === call.outcome && last.call.at === call.at) last.count += 1;
    else parts.push({ call, count: 1 });
  }
  think(Infinity);
  upTo(whole.length);
  return parts;
}

// Keep a live reply's `calls` up to date with one stream event; true when that changed them.
function applyCall(live, name, data) {
  if (name === 'call_started') {
    live.calls = [...(live.calls || []), { id: data.call_id, tool: data.tool, skill: data.skill, outcome: null, at: data.at }];
    return true;
  }
  const call = name === 'call_ended' && (live.calls || []).find((item) => item.id === data.call_id);
  if (!call) return false;
  call.outcome = data.outcome;
  return true;
}

// Add one `thinking` event to a live reply's blocks; true when it began a new block.
function applyThinking(live, { index, at, after, text }) {
  const block = live.thinking.find((item) => item.index === index);
  if (block) block.text += text;
  else live.thinking.push({ index, at, after, text });
  return !block;
}

// The cells of one table line, without the pipes around them. `\|` is a pipe inside a cell.
function tableCells(line) {
  const cells = line.trim().replace(/^\|/, '').split(/(?<!\\)\|/);
  if (!cells.at(-1)) cells.pop();
  return cells.map((cell) => cell.trim().replaceAll('\\|', '|'));
}

// Teach a commonmark parser GitHub's tables, which the iPhone app's parser reads too: a line of
// cells, a line of dashes with as many, then a row per line until a blank line or another block.
//
// The tree gets a custom_block per table, holding a custom_block per row, holding its cells. The
// table's `align` has one entry per column. A cell is a heading node, because the parser reads the
// inline text of headings and paragraphs, but takes link definitions out of paragraphs. All parsers
// share their `blocks`, so this is for the one parser of the page.
function addTables(parser) {
  const { blocks, addLine } = parser;
  const readParagraph = blocks.paragraph.continue;

  function add(parent, type, text) {
    const node = new parent.constructor(type);
    node._string_content = text;
    node._open = false;
    parent.appendChild(node);
    return node;
  }

  function addRow(table, cells) {
    const row = add(table, 'custom_block', null);
    table.align.forEach((_, column) => add(row, 'heading', cells[column] || ''));
  }

  blocks.custom_block = {
    continue: () => (parser.blank ? 1 : 0),
    finalize() {},
    canContain: (type) => type === 'paragraph',
    acceptsLines: false,
  };

  // A line of dashes below a paragraph makes the paragraph's last line the head of a table. Only the
  // first such line counts: one with another number of cells leaves the paragraph a paragraph.
  blocks.paragraph.continue = (_, paragraph) => {
    const line = parser.currentLine.slice(parser.nextNonspace);
    const marks = tableCells(line);
    // Dashes alone underline a heading, and a dash before a space begins a list.
    if (parser.indented || paragraph.noTable || !marks.length || !marks.every((mark) => /^:?-+:?$/.test(mark))
      || /^-(\s|-*\s*$)/.test(line)) return readParagraph(parser, paragraph);
    const lines = paragraph._string_content.trimEnd().split('\n');
    const head = tableCells(lines.pop());
    if (marks.length !== head.length) {
      paragraph.noTable = true;
      return 0;
    }
    paragraph._string_content = lines.join('\n');
    parser.finalize(paragraph, parser.lineNumber - 2);
    if (!lines.length) paragraph.unlink();
    const table = parser.addChild('custom_block', parser.offset);
    table.sourcepos[0][0] -= 1;  // it began with the line before
    table.align = marks.map((mark) => (mark.endsWith(':') ? (mark.startsWith(':') ? 'center' : 'right') : ''));
    addRow(table, head);
    return 2;  // the line is used up
  };

  // The parser makes a paragraph of any line in a table that begins no other block: that is a row.
  parser.addLine = () => {
    addLine.call(parser);
    const line = parser.tip;
    const table = line.parent;
    if (table.type !== 'custom_block') return;
    parser.finalize(line, parser.lineNumber);
    line.unlink();
    addRow(table, tableCells(line._string_content));
  };
  return parser;
}

globalThis.rankModels = rankModels;
globalThis.safeHref = safeHref;
globalThis.callLine = callLine;
globalThis.replyParts = replyParts;
globalThis.applyCall = applyCall;
globalThis.applyThinking = applyThinking;
globalThis.addTables = addTables;
if (typeof module === 'object' && module && module.exports) {
  module.exports = { rankModels, safeHref, callLine, replyParts, applyCall, applyThinking, addTables };
}

if (typeof document !== 'undefined') (() => {
  const RETRY_MS = 2000;    // between attempts to read or follow a reply that is still running
  const LIST_MS = 5000;     // between reads of the chat list while it is on screen
  const VOICE_MS = 150000;  // for the text of a recording; the server gives up earlier and says why
  const SILENT_MS = 10000;  // the server sends something every 2 seconds; this long without is a lost connection
  const MATCH_LIMIT = 8;
  // The Markdown parser, from commonmark.min.js loaded before this script; null without it.
  const markdownParser = typeof commonmark === 'object' && commonmark && typeof commonmark.Parser === 'function'
    ? addTables(new commonmark.Parser())
    : null;
  const CATALOG_STATUSES = ['ok', 'unavailable', 'unsupported'];
  // Refusals that mean this page's copy of a catalog is out of date.
  const CATALOG_REFUSALS = ['catalog_unavailable', 'model_not_in_catalog', 'effort_invalid'];
  const PREFS_KEY = 'agent-ui.new-chat';
  const THINKING_KEY = 'agent-ui.thinking';  // 'hidden' or 'shown', for all chats in this browser
  const UNCONFIRMED_KEY = 'agent-ui.unconfirmed-settings';
  const BACKEND_LABELS = {
    'claude-code-local': 'Claude Code', 'codex-local': 'Codex',
    'openai-api': 'OpenAI API', 'anthropic-api': 'Anthropic API', 'local-api': 'Local models',
  };
  const ENDED = { failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted' };
  const ID = /^[0-9a-f]{32}$/;

  const $ = (id) => document.getElementById(id);
  const ui = {
    app: $('app'), main: $('main'), sessionList: $('session-list'), sessionEmpty: $('session-empty'),
    newChat: $('new-chat'), title: $('main-title'), sub: $('main-sub'), thinking: $('thinking'), remove: $('delete'),
    setup: $('setup'), runtime: $('runtime-select'), model: $('model-input'), effort: $('effort-select'),
    modelBrowse: $('model-browse'), modelList: $('model-list'), setupNotes: $('setup-notes'),
    settings: $('settings'), backend: $('settings-backend'), settingsModel: $('settings-model'),
    settingsBrowse: $('settings-model-browse'), settingsList: $('settings-model-list'),
    settingsEffort: $('settings-effort'),
    settingsNotes: $('settings-notes'), settingsHint: $('settings-hint'),
    banner: $('banner'), bannerText: $('banner-text'), bannerClose: $('banner-close'),
    thread: $('thread'), form: $('composer-form'), composer: $('composer'), send: $('send'),
    voice: $('voice'), voiceNotice: $('voice-notice'),
  };
  const coarse = window.matchMedia('(pointer: coarse)');

  const state = {
    runtimes: [],
    conversations: [],
    route: { name: 'home' },
    token: 0,             // bumps on every navigation; stale async results are dropped
    conv: null,           // the open conversation as last read
    base: null,           // {id, model, effort} the server last confirmed for the open conversation
    edit: null,           // {model, effort, note} shown in the settings controls; differs from base only while saving
    saving: new Set(),    // ids of conversations whose settings are locked by a save not yet settled (one each at most)
    unknown: new Map(),   // id -> {model, effort, epoch, message}: a save that got no usable answer; stays in `saving`
    saved: { id: '', state: 'idle', message: '' },  // outcome of the open conversation's last save
    settingsEpoch: 0,     // bumps when a save finishes; reads begun before it carry older settings
    draft: { runtime: '', model: '', effort: '', note: '', seeded: false },  // the new-chat choices
    catalogs: new Map(),  // runtime name -> {status, reason, models, seq}
    streams: new Map(),   // conversation id -> the live reply shown there; see newLive
    retryTimer: 0,
    creating: false,
    gone: '',             // the id of a chat that was opened and no longer exists
    composing: false,     // whether an input method is composing a word in the message box
    hideThinking: false,
    openCards: new Set(), // the thinking cards shown in full; see thinkingCard
  };

  const notes = { create: createNotes(ui.setupNotes, ui.setup), settings: createNotes(ui.settingsNotes, ui.settings) };
  const pickers = {
    create: createPicker({
      input: ui.model, button: ui.modelBrowse, list: ui.modelList,
      onCommit: (model) => {
        const draft = state.draft;
        const liked = (loadPrefs().efforts || {})[draft.runtime];
        if (!draft.effort && model.efforts.includes(liked)) draft.effort = liked;
        applyModel(draft, model);
        renderSetup();
        updateComposer();
      },
      onEnter: (event) => {
        event.preventDefault();
        ui.composer.focus();
      },
    }),
    settings: createPicker({
      input: ui.settingsModel, button: ui.settingsBrowse, list: ui.settingsList,
      onCommit: (model) => {
        const base = state.base;
        const edit = state.edit;
        if (!base || !edit) return;
        // Choosing the saved model again is not a change, even if its saved effort is unlisted.
        if (!isCurrent(model, base.model, modelName(state.conv.runtime, base.model, base.name))) {
          const final = oneWay(state.conv.runtime, base.model, base.name);
          if (final && !window.confirm(`Switch to ${model.label}? This cannot be undone. ${final}, `
            + 'so you will not be able to switch back.')) {
            renderSettings();
            return;
          }
          applyModel(edit, model);
        }
        persistSettings();
      },
      onEnter: (event) => {
        event.preventDefault();
        ui.composer.focus();
      },
    }),
  };

  const voice = createVoice({
    button: ui.voice, notice: ui.voiceNotice, transcribe, insert: addSpoken, changed: updateComposer,
    composing: () => state.composing,
    place: () => {
      const { name, id } = state.route;
      if (state.creating) return '';  // the page is about to go to the chat being created
      if (name === 'conv') return state.conv?.id === id && id !== state.gone ? id : '';  // once it is read
      return ui.app.dataset.route === 'home' && ui.main.offsetParent === null ? '' : 'new';  // a phone's chat list
    },
    opening: () => {
      const { name, id } = state.route;
      return name === 'conv' && state.conv?.id !== id && id !== state.gone ? id : '';
    },
    mayRecord: () => !state.creating && (state.route.name !== 'conv'
      || (!!state.conv && state.gone !== state.conv.id && !isRunning(state.conv))),
  });

  // ---------- helpers ----------

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'text') node.textContent = value;
      else if (key === 'class') node.className = value;
      else if (key === 'testid') node.dataset.testid = value;
      else if (key === 'onclick') node.addEventListener('click', value);
      else if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    }
    for (const child of children) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  function backendLabel(name) {
    return BACKEND_LABELS[name] || String(name || 'Unknown backend');
  }

  function runtimeInfo(name) {
    return state.runtimes.find((runtime) => runtime.name === name) || null;
  }

  function parseTime(iso) {
    return new Date(String(iso || '').replace(/(\.\d{3})\d+/, '$1'));
  }

  function formatTime(iso) {
    const date = parseTime(iso);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
    if (date.toDateString() === now.toDateString()) return `Today, ${time}`;
    const day = new Intl.DateTimeFormat(undefined, date.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
    return `${day}, ${time}`;
  }

  function loadPrefs() {
    try {
      const prefs = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      return prefs && typeof prefs === 'object' ? prefs : {};
    } catch {
      return {};
    }
  }

  // Settings saves not yet confirmed, as {conversation id: {model, effort, name, from}}, kept for this tab
  // so that navigating or reloading cannot forget one. A pair is written before its request
  // and removed only when the server confirms it or answers with a refusal.
  function storedUnconfirmed() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(UNCONFIRMED_KEY) || '{}');
      return saved && typeof saved === 'object' ? saved : {};
    } catch {
      return {};
    }
  }

  function storeUnconfirmed(id, pair) {
    const all = storedUnconfirmed();
    if (pair) all[id] = pair;
    else delete all[id];
    try { sessionStorage.setItem(UNCONFIRMED_KEY, JSON.stringify(all)); } catch { /* storage unavailable */ }
  }

  function savePrefs(runtime, model, effort) {
    const prefs = loadPrefs();
    prefs.runtime = runtime;
    prefs.models = { ...(prefs.models || {}), [runtime]: model };
    prefs.efforts = { ...(prefs.efforts || {}), [runtime]: effort };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
  }

  // ---------- models and efforts ----------

  function catalogOf(runtime) {
    return state.catalogs.get(runtime) || null;
  }

  function listedModels(runtime) {
    const catalog = catalogOf(runtime);
    return catalog && catalog.status === 'ok' ? catalog.models : null;
  }

  function findModel(runtime, id) {
    const models = listedModels(runtime);
    return (models && id && models.find((model) => model.id === id)) || null;
  }

  // A model that is known but no longer offered. It is never a choice: only a chat already
  // saved on it can keep it and change its effort.
  function olderModel(runtime, id) {
    const catalog = catalogOf(runtime);
    if (!id || !catalog || catalog.status !== 'ok' || findModel(runtime, id)) return null;
    return (catalog.older || []).find((model) => model.id === id) || null;
  }

  // "Opus" for the plain name "opus", which states no version; any other ID as it is.
  function plainName(id) {
    return /^[a-z]+$/.test(id) ? id[0].toUpperCase() + id.slice(1) : id;
  }

  // What a person is shown instead of a model's ID: the name the server sent beside it, which
  // needs no model list. An older server sends none; then the plain name, the list's label or the ID.
  function modelName(runtime, id, sent) {
    const model = findModel(runtime, id) || olderModel(runtime, id);
    return sent || (plainName(id) === id && model ? model.label : plainName(id));
  }

  // Whether a listed model is the one a choice shows. A plain name may have moved on: a chat saved
  // on Opus 5.5 is not on the Opus 5.6 that "opus" lists now. One without a version runs what is listed.
  function isCurrent(model, id, name) {
    return model.id === id && (name === model.label || name === plainName(id));
  }

  // Why switching away from a chat's saved model is final: the server accepts only an offered
  // model as a new choice. Empty for an offered model, and while the list is not known.
  function oneWay(runtime, id, sent) {
    if (!id || !listedModels(runtime) || findModel(runtime, id)) return '';
    const why = olderModel(runtime, id) ? 'no longer offered' : 'not in the current model list';
    return `This chat uses ${modelName(runtime, id, sent)}, which is ${why}`;
  }

  // A model can be chosen only when the catalog says which efforts it takes.
  function selectable(model) {
    return !!model && Array.isArray(model.efforts) && model.efforts.length > 0;
  }

  // The effort to use with a model: the wanted one if the model supports it, else the
  // model's default, else its first. Empty when the model's efforts are unknown.
  function effortFor(model, wanted) {
    if (!selectable(model)) return '';
    if (model.efforts.includes(wanted)) return wanted;
    return model.efforts.includes(model.default_effort) ? model.default_effort : model.efforts[0];
  }

  // Move a choice ({model, effort, name, note}) onto a model, saying so when the effort had to change.
  function applyModel(choice, model) {
    const effort = effortFor(model, choice.effort);
    choice.note = choice.effort && effort && effort !== choice.effort
      ? `Effort changed from ${choice.effort} to ${effort}: ${model.label} does not support ${choice.effort}.`
      : '';
    choice.model = model.id;
    choice.name = model.label;
    choice.effort = effort;
  }

  function renderEffort(select, { model, value, disabled, empty }) {
    const efforts = selectable(model) ? model.efforts : [];
    const options = efforts.map((effort) => el('option', { value: effort }, effort));
    if (value && !efforts.includes(value)) {
      options.push(el('option', { value, disabled: true }, efforts.length ? `${value} (not supported by this model)` : value));
    }
    if (!options.length) options.push(el('option', { value: '', disabled: true }, empty));
    select.replaceChildren(...options);
    select.value = value || '';
    select.disabled = disabled || !efforts.length;
  }

  function normalizeModels(raw) {
    const seen = new Set();
    const models = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      models.push({
        id: item.id,
        label: typeof item.label === 'string' && item.label ? item.label : item.id,
        resolved_id: typeof item.resolved_id === 'string' && item.resolved_id ? item.resolved_id : null,
        efforts: Array.isArray(item.efforts) ? item.efforts.filter((effort) => typeof effort === 'string' && effort) : null,
        default_effort: typeof item.default_effort === 'string' ? item.default_effort : null,
      });
    }
    return models;
  }

  // ---------- server ----------

  class ApiError extends Error {
    constructor(status, code, message) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }

  async function errorFrom(response) {
    let code = `http_${response.status}`;
    let message = `The server refused the request (${response.status}).`;
    try {
      const body = await response.json();
      if (body && body.error) {
        code = body.error.code || code;
        message = body.error.message || message;
      }
    } catch { /* not JSON */ }
    return new ApiError(response.status, code, message);
  }

  const unreachable = () => new ApiError(0, 'network', 'Cannot reach the agent server. Check that it is still running.');

  async function request(path, body, signal, keepalive = false) {
    const options = { cache: 'no-store', signal, keepalive };
    if (body !== undefined) {
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    try {
      return await fetch(path, options);
    } catch {
      throw unreachable();
    }
  }

  async function api(path, body) {
    const response = await request(path, body);
    if (!response.ok) throw await errorFrom(response);
    return response.json();
  }

  // The text of a finished recording. Asked for once; the caller keeps the recording if this throws.
  async function transcribe(recording) {
    let body;
    try {
      const response = await fetch('v1/transcriptions', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'audio/mp4' }, body: recording,
        signal: AbortSignal.timeout(VOICE_MS),
      });
      if ([404, 415].includes(response.status)) {
        throw new ApiError(response.status, 'old_server',
          'The agent server is an older version that cannot do this. Update and restart it.');
      }
      if (!response.ok) throw await errorFrom(response);
      body = await response.json();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error.name === 'TimeoutError') throw new ApiError(0, 'timeout', 'The agent server did not answer in time.');
      throw unreachable();
    }
    if (typeof body?.text !== 'string') throw new ApiError(200, 'invalid', 'The agent server’s answer had no text.');
    return body.text;
  }

  // Aborts `controller` once SILENT_MS pass without a call to `heard`.
  function watchSilence(controller) {
    let timer = 0;
    const stop = () => clearTimeout(timer);
    const heard = () => {
      stop();
      timer = setTimeout(() => controller.abort(), SILENT_MS);
    };
    heard();
    return { heard, stop };
  }

  const reads = new Map();  // path -> the controller of its newest read still under way

  // Reads one path. A newer read of the same path replaces one still waiting, which then
  // fails with the code `replaced`, so an old answer never lands after a newer one.
  async function read(path) {
    if (reads.has(path)) reads.get(path).abort();
    const controller = new AbortController();
    reads.set(path, controller);
    const silence = watchSilence(controller);
    try {
      const response = await request(path, undefined, controller.signal);
      silence.stop();
      if (!response.ok) throw await errorFrom(response);
      return await response.json();
    } catch (error) {
      if (reads.get(path) !== controller) throw new ApiError(0, 'replaced', '');
      throw error instanceof ApiError ? error : unreachable();  // an answer cut off halfway
    } finally {
      silence.stop();
      if (reads.get(path) === controller) reads.delete(path);
    }
  }

  async function readEvents(response, onEvent, onBytes) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      onBytes();
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        let name = 'message';
        const data = [];
        for (const line of block.split('\n')) {
          const colon = line.indexOf(':');
          if (colon === 0) continue;
          const field = colon < 0 ? line : line.slice(0, colon);
          let text = colon < 0 ? '' : line.slice(colon + 1);
          if (text.startsWith(' ')) text = text.slice(1);
          if (field === 'event') name = text;
          else if (field === 'data') data.push(text);
        }
        if (!data.length) continue;
        let payload;
        try { payload = JSON.parse(data.join('\n')); } catch { continue; }
        onEvent(name, payload);
      }
    }
  }

  // ---------- banner ----------

  function showBanner(message) {
    ui.bannerText.textContent = message;
    ui.banner.hidden = false;
  }

  function hideBanner() {
    ui.banner.hidden = true;
    ui.bannerText.textContent = '';
  }

  // ---------- model catalogs ----------

  // Read (or refresh) one runtime's catalog. Each call takes the runtime's next sequence
  // number, and a response is used only if no later call was made for that runtime. A list
  // already on screen stays usable while it is read again, so reopening shows no loading state.
  async function loadCatalog(runtime, { refresh = false } = {}) {
    if (!runtime) return;
    const previous = catalogOf(runtime);
    const seq = (previous ? previous.seq : 0) + 1;
    const kept = !refresh && previous && previous.status === 'ok';
    state.catalogs.set(runtime, kept
      ? { ...previous, seq, busy: true }
      : { status: 'loading', reason: null, models: [], seq, busy: true });
    if (!kept) catalogChanged(runtime);
    let result;
    try {
      const path = `v1/runtimes/${encodeURIComponent(runtime)}/models${refresh ? '/refresh' : ''}`;
      const response = await request(path, refresh ? {} : undefined);
      let body = null;
      try { body = await response.json(); } catch { /* not JSON */ }
      if (body && CATALOG_STATUSES.includes(body.status)) {
        result = {
          status: body.status,
          reason: typeof body.reason === 'string' ? body.reason : null,
          models: body.status === 'ok' ? normalizeModels(body.models) : [],
          older: body.status === 'ok' ? normalizeModels(body.older) : [],
        };
      } else {
        result = { status: 'unavailable', reason: 'catalog_failed', models: [] };
      }
    } catch {
      result = { status: 'unavailable', reason: 'network', models: [] };
    }
    const current = catalogOf(runtime);
    if (!current || current.seq !== seq) return;
    state.catalogs.set(runtime, { ...result, seq, busy: false });
    const same = kept && result.status === 'ok' && JSON.stringify([result.models, result.older]) === JSON.stringify([previous.models, previous.older]);
    if (!same) catalogChanged(runtime);
  }

  // Catalogs load lazily, for the runtime whose controls come on screen: opening the new-chat
  // form, choosing a backend, opening a chat. Each such opening asks the server again, so the
  // server's own cache decides how fresh the list is; nothing here polls. A failed load is
  // recovered with Retry, which uses the explicit refresh route.
  function ensureCatalog(runtime) {
    const catalog = catalogOf(runtime);
    if (!catalog || !catalog.busy) loadCatalog(runtime);
  }

  function catalogChanged(runtime) {
    const route = state.route.name;
    if (route === 'conv') {
      if (!state.conv || state.conv.runtime !== runtime) return;
      renderSettings();
    } else {
      if (state.draft.runtime !== runtime) return;
      reconcileDraft();
      renderSetup();
    }
    updateComposer();
  }

  function catalogText(runtime, catalog, context) {
    if (!runtime) return 'Choose a backend to see its models.';
    const name = backendLabel(runtime);
    if (!catalog || catalog.status === 'loading') return `Loading the models for ${name}…`;
    const effect = context === 'create'
      ? 'A new chat needs a model from the list.'
      : 'Model and effort cannot be changed without the list. You can still send with the saved settings.';
    if (catalog.status === 'ok') return `${name} listed no models. ${effect}`;
    if (catalog.status === 'unsupported') return `${name} does not provide a model list. ${effect}`;
    const why = {
      runtime_not_installed: `${name} is not installed.`,
      runtime_not_logged_in: `${name} is not logged in. Log in with its own command-line tool, then retry.`,
      catalog_timeout: `The model list for ${name} took too long to load.`,
      network: 'Cannot reach the agent server.',
    }[catalog.reason] || `The model list for ${name} could not be loaded.`;
    return `${why} ${effect}`;
  }

  // The lines under a model picker, each present only when it has something to say: the
  // catalog state while it is not a usable list (loading, failed, unsupported, empty), with
  // Retry only after a failed load; the saved-model marker; and the effort adjustment. A
  // usable list shows nothing here. They exist only in the panel that is on screen, and the
  // panel's `data-catalog` carries the state without any visible element.
  function createNotes(box, panel) {
    const status = el('span', { class: 'catalog-status', testid: 'catalog-status', role: 'status' });
    const retry = el('button', { type: 'button', class: 'button subtle', testid: 'catalog-refresh' }, 'Retry');
    const line = el('div', { class: 'catalog-line' }, status);
    const legacy = el('p', { class: 'note legacy', testid: 'model-legacy' });
    const adjusted = el('p', { class: 'note adjusted', testid: 'effort-adjusted', role: 'status' });
    const notes = { runtime: '' };
    const place = (parent, node, present) => {
      if (present && node.parentNode !== parent) parent.append(node);
      else if (!present && node.parentNode === parent) node.remove();
    };
    retry.addEventListener('click', () => loadCatalog(notes.runtime, { refresh: true }));
    notes.clear = () => box.replaceChildren();
    notes.render = ({ runtime, context, legacyId, name, older, note }) => {
      const catalog = catalogOf(runtime);
      let state_ = !runtime ? 'none' : catalog ? catalog.status : 'loading';
      if (state_ === 'ok' && !catalog.models.length) state_ = 'empty';
      notes.runtime = runtime;
      panel.dataset.catalog = state_;
      status.textContent = state_ === 'ok' ? '' : catalogText(runtime, catalog, context);
      status.dataset.status = state_;
      if (catalog && catalog.reason) status.dataset.reason = catalog.reason;
      else delete status.dataset.reason;
      legacy.textContent = older
        ? `${name} is no longer offered. You can keep using it here${selectable(older) ? ' and change its effort' : ''}. If you switch to another model, you cannot switch back.`
        : legacyId
        ? `${name} is not in the current model list. It stays as saved and you can keep sending with it. Its effort cannot be changed. If you switch to another model, you cannot switch back.`
        : '';
      if (legacyId) legacy.dataset.value = legacyId;
      adjusted.textContent = note || '';
      place(line, retry, state_ === 'unavailable');
      place(box, line, state_ !== 'ok');
      place(box, legacy, !!legacyId);
      place(box, adjusted, !!note);
    };
    return notes;
  }

  // ---------- model picker ----------

  // One searchable combobox over a catalog. It holds a committed catalog id, shown as the
  // model's label, apart from whatever is typed: typing only filters the list, and leaving
  // the field or pressing Escape puts the committed choice back. Only an option can commit.
  function createPicker({ input, button, list, onCommit, onEnter }) {
    const picker = { models: [], committed: '', text: '', open: false, typed: false, shown: [], active: -1 };

    function render() {
      const query = picker.typed ? input.value : '';
      const all = picker.open ? rankModels(picker.models, query, Infinity) : [];
      picker.shown = query.trim() ? all.slice(0, MATCH_LIMIT) : all;
      if (picker.active >= picker.shown.length) picker.active = picker.shown.length - 1;
      const nodes = picker.shown.map((model, index) => {
        const active = index === picker.active;
        const detail = selectable(model) ? '' : '(effort options unknown, cannot be chosen)';
        return el('li', {
          role: 'option', id: `${list.id}-option-${index}`, testid: 'model-option', 'data-value': model.id,
          class: active ? 'picker-option active' : 'picker-option',
          'aria-selected': String(active), 'aria-disabled': selectable(model) ? null : 'true',
          'data-current': isCurrent(model, picker.committed, picker.text),
        },
        el('span', { class: 'picker-option-label', text: model.label }),
        detail ? el('span', { class: 'picker-option-detail', text: detail }) : null);
      });
      if (picker.open && !nodes.length) {
        nodes.push(el('li', {
          role: 'presentation', class: 'picker-empty',
          text: picker.models.length ? 'No listed model matches. Only listed models can be used.' : 'No models are listed.',
        }));
      } else if (all.length > picker.shown.length) {
        nodes.push(el('li', {
          role: 'presentation', class: 'picker-empty',
          text: `${all.length - picker.shown.length} more match. Keep typing to narrow the list.`,
        }));
      }
      list.replaceChildren(...nodes);
      list.hidden = !picker.open;
      input.setAttribute('aria-expanded', String(picker.open));
      button.setAttribute('aria-expanded', String(picker.open));
      if (picker.open && picker.active >= 0) {
        input.setAttribute('aria-activedescendant', `${list.id}-option-${picker.active}`);
        list.children[picker.active].scrollIntoView({ block: 'nearest' });
      } else {
        input.removeAttribute('aria-activedescendant');
      }
    }

    function firstSelectable(from, step) {
      const count = picker.shown.length;
      for (let tried = 0, index = from; tried < count; tried += 1, index += step) {
        const at = ((index % count) + count) % count;
        if (selectable(picker.shown[at])) return at;
      }
      return -1;
    }

    function browse(step = 1) {
      picker.open = true;
      picker.typed = false;
      picker.active = -1;
      render();
      const current = picker.shown.findIndex((model) => model.id === picker.committed);
      picker.active = current >= 0 ? current : firstSelectable(step > 0 ? 0 : -1, step);
      render();
    }

    function close() {
      const changed = picker.open || picker.typed || input.value !== picker.text;
      picker.open = false;
      picker.typed = false;
      picker.active = -1;
      input.value = picker.text;
      if (changed) render();
    }

    function commit(model) {
      if (!selectable(model)) return;
      picker.committed = model.id;
      picker.text = model.label;
      input.dataset.value = model.id;
      close();
      onCommit(model);
    }

    input.addEventListener('input', () => {
      picker.open = true;
      picker.typed = true;
      picker.active = -1;
      render();
      picker.active = input.value.trim() ? firstSelectable(0, 1) : -1;
      render();
    });
    input.addEventListener('click', () => {
      if (!picker.open) browse();
    });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        event.preventDefault();
        if (!picker.open) {
          browse(step);
        } else if (picker.shown.length) {
          picker.active = firstSelectable(picker.active < 0 && step < 0 ? -1 : picker.active + step, step);
          render();
        }
      } else if (event.key === 'Enter') {
        if (picker.open) {
          event.preventDefault();
          if (picker.active >= 0) commit(picker.shown[picker.active]);
        } else if (onEnter) {
          onEnter(event);
        }
      } else if (event.key === 'Escape') {
        if (picker.open || input.value !== picker.text) {
          event.preventDefault();
          close();
        }
      }
    });
    input.addEventListener('blur', close);
    // Pressing on the list or the button must not take focus from the field, or the blur
    // above would close the list before the press lands.
    list.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('mousedown', (event) => event.preventDefault());
    list.addEventListener('click', (event) => {
      const option = event.target.closest('[role="option"]');
      const model = option && picker.shown.find((item) => item.id === option.dataset.value);
      if (model) commit(model);
    });
    button.addEventListener('click', () => {
      if (picker.open) {
        close();
      } else {
        input.focus();
        browse();
      }
    });

    picker.setModels = (models) => {
      picker.models = models;
      if (picker.open) render();
    };
    // Show a committed id with its display text; `legacy` marks a saved id outside the catalog.
    picker.set = (id, text, legacy = false) => {
      picker.committed = id || '';
      picker.text = text || '';
      input.dataset.value = picker.committed;
      input.classList.toggle('legacy', legacy);
      if (!picker.typed) input.value = picker.text;
    };
    picker.setDisabled = (disabled) => {
      if (disabled) close();
      input.disabled = disabled;
      button.disabled = disabled;
    };
    return picker;
  }

  // ---------- conversation state ----------

  function isRunning(conv) {
    if (!conv) return false;
    if (state.streams.has(conv.id)) return true;
    return (conv.messages || []).some((message) => message.role === 'user' && message.status === 'running');
  }

  function viewing(id) {
    return state.route.name === 'conv' && state.route.id === id;
  }

  function mergeListItem(meta) {
    const index = state.conversations.findIndex((item) => item.id === meta.id);
    const keys = ['id', 'runtime', 'model', 'model_name', 'effort', 'created_at', 'preview', 'title'];
    const picked = {};
    for (const key of keys) if (meta[key] !== undefined) picked[key] = meta[key];
    if (index < 0) state.conversations.push(picked);
    else state.conversations[index] = { ...state.conversations[index], ...picked };
  }

  async function refreshList({ quiet = false } = {}) {
    const epoch = state.settingsEpoch;
    try {
      const body = await read('v1/conversations');
      // A list read from before a settings save finished may still carry the old values.
      if (epoch !== state.settingsEpoch) return refreshList({ quiet });
      const listed = Array.isArray(body.conversations) ? body.conversations : [];
      const same = JSON.stringify(listed) === JSON.stringify(state.conversations);
      state.conversations = listed;
      if (!same) renderList();
    } catch (error) {
      if (!quiet && error.code !== 'replaced') showBanner(error.message);
      return;
    }
    // A reply started, or settings changed, from another device in the chat that is open here.
    const { conv } = state;
    const item = conv && viewing(conv.id) && !isRunning(conv) && state.conversations.find(({ id }) => id === conv.id);
    if (!item) return;
    if (!state.saving.has(conv.id) && ['model', 'model_name', 'effort'].some((key) => item[key] !== conv[key])) {
      Object.assign(conv, { model: item.model, model_name: item.model_name, effort: item.effort });
      syncSettings(conv);
      renderSettings();
    }
    if (item.running) recover(conv.id);
  }

  // The list tells of replies started elsewhere. It is read while it is on screen, and on a
  // narrow page, where an open chat hides it, while that chat is idle.
  function pollList() {
    const { conv } = state;
    const idle = conv && viewing(conv.id) && !isRunning(conv);
    if (document.visibilityState !== 'visible' || (ui.sessionList.offsetParent === null && !idle)) return;
    if (!reads.has('v1/conversations')) refreshList({ quiet: true });
  }

  function stopRetry() {
    clearTimeout(state.retryTimer);
    state.retryTimer = 0;
  }

  // Read the open chat again shortly, because reading it or joining its running reply failed.
  function retrySoon(id, token) {
    stopRetry();
    state.retryTimer = setTimeout(() => {
      if (token === state.token) loadConversation(id, token);
    }, RETRY_MS);
  }

  // Read the open chat and follow the reply it shows running, if this page is not already.
  async function loadConversation(id, token = state.token) {
    stopRetry();
    const wasRunning = isRunning(state.conv);
    const epoch = state.settingsEpoch;
    let data;
    try {
      data = await read(`v1/conversations/${id}`);
    } catch (error) {
      if (token !== state.token || error.code === 'replaced') return;
      if (state.unknown.has(id)) {
        // Still unknown whether the save landed: stay locked until a read of this chat succeeds.
        state.saved = { id, state: 'unresolved', message: '' };
        renderSettings();
        updateComposer();
      }
      if (error.status === 404) {
        showBanner('This chat no longer exists.');
        state.gone = id;
        voice.moved();
        updateComposer();
        return;
      }
      // Reading is safe to repeat until it succeeds. What is wrong is said in place, so it goes
      // when the chat arrives and never replaces a message about something the user did.
      if (!state.conv) ui.sub.textContent = `${error.message} Trying again…`;
      else if (isRunning(state.conv)) renderMain();
      retrySoon(id, token);
      return;
    }
    // A save that got no answer is confirmed only by a read, begun after it, that shows the
    // attempted pair. A read showing anything else proves nothing, because the server may
    // still commit the save later, so the chat stays locked and unresolved.
    const unknown = state.unknown.get(id);
    const after = !!unknown && epoch >= unknown.epoch;
    const landed = after && data.model === unknown.model && data.effort === unknown.effort
      && (!unknown.from || data.model_name !== unknown.from);
    if (landed) {
      state.unknown.delete(id);
      state.saving.delete(id);
      storeUnconfirmed(id, null);
      mergeListItem(data);
    }
    if (token !== state.token) {
      if (landed) {
        renderList();
        updateComposer();
      }
      return;
    }
    const fresh = !state.conv || state.conv.id !== id || !state.base || state.base.id !== id;
    if (!after && state.conv && state.conv.id === id && (epoch !== state.settingsEpoch || state.saving.has(id))) {
      // This read overlapped a settings save, so its model and effort may be on either side
      // of it. The values confirmed on this page stand until the save itself answers.
      data.model = state.conv.model;
      data.model_name = state.conv.model_name;
      data.effort = state.conv.effort;
    }
    if (after) state.saved = { id, state: landed ? 'saved' : 'unresolved', message: '' };
    state.conv = data;
    mergeListItem(data);
    if (fresh) ensureCatalog(data.runtime);
    followReply(data, token);
    renderMain({ resetSettings: fresh });
    renderList();
    if (wasRunning && !isRunning(data)) refreshList({ quiet: true });
  }

  // ---------- the running reply ----------

  // What this page shows of a reply before the saved one replaces it. At most one stream
  // feeds it: `controller` is that stream's, and null while the reply is being recovered.
  // A stream that is no longer the controller's changes nothing.
  function newLive(conv, turn, userText) {
    return {
      turn, userText, text: '',
      ready: new Map(),     // open call id -> what that call asks the person to do now
      calls: [],            // its tool calls, for applyCall and replyParts
      thinking: [],         // its blocks of thinking, collected also while hidden; for applyThinking and replyParts
      model: conv ? conv.model : null, model_name: conv ? conv.model_name : null, effort: conv ? conv.effort : null,
      acknowledged: false,  // whether the server has accepted the message
      left: false,          // whether the chat was left before that; see tellLeft
      controller: null,
      joinedAt: 0,          // when following was last tried
    };
  }

  function retire(live) {
    const { controller } = live;
    live.controller = null;
    if (controller) controller.abort();
  }

  // Take the open chat's reply up again from the server, whatever its stream is doing. Only reads.
  function recover(id) {
    const live = state.streams.get(id);
    if (live) {
      if (!live.acknowledged) return;
      retire(live);
      live.joinedAt = 0;
    }
    loadConversation(id);
  }

  // After a read of the open chat: follow the reply it shows running, or let go of one that is over.
  function followReply(conv, token) {
    let live = state.streams.get(conv.id);
    if (live && (live.controller || !live.acknowledged)) return;
    const asked = (conv.messages || []).find((message) => message.role === 'user' && message.status === 'running');
    if (!asked) {
      state.streams.delete(conv.id);
      return;
    }
    if (!live || live.turn !== asked.turn) {
      live = newLive(conv, asked.turn, asked.text);
      live.acknowledged = true;
      state.streams.set(conv.id, live);
    }
    if (Date.now() - live.joinedAt < RETRY_MS) retrySoon(conv.id, token);
    else join(conv.id, live);
  }

  async function join(id, live) {
    const controller = new AbortController();
    live.controller = controller;
    live.joinedAt = Date.now();
    const silence = watchSilence(controller);
    let response = null;
    try {
      response = await request(`v1/conversations/${id}/events`, undefined, controller.signal);
    } catch { /* read back below */ }
    // A refusal says nothing about the chat itself, so it too is settled by reading the chat.
    await readReply(id, live, controller, response && response.ok ? response : null, silence);
  }

  // Show one stream of a reply until it ends, is lost or is replaced, then read the chat for
  // the outcome. Text already shown stays until this stream's own text replaces it.
  async function readReply(id, live, controller, response, silence) {
    let text = '';
    let ended = false;
    try {
      if (response) await readEvents(response, (name, data) => {
        if (live.controller !== controller || controller.signal.aborted) return;
        if (name === 'turn_started') {
          if (live.turn !== null && live.turn !== data.turn) {
            controller.abort();  // another reply than the one read; the read below shows which
            return;
          }
          const sent = live.turn === null;
          live.turn = data.turn;
          live.ready.clear();
          live.calls = [];
          live.thinking = [];
          // A stream joined again repeats what is on screen, so that stays until the repeat is in.
          if (sent) renderMain({ scroll: true });
          else scheduleStreamRender(id, live, true);
        } else if (name === 'text' && typeof data.text === 'string') {
          text += data.text;
          live.text = text;
          scheduleStreamRender(id, live);
        } else if (name === 'tool_readiness') {
          live.ready.set(data.call_id, String(data.message));
          renderMain();
        } else if (name === 'tool_result') {
          live.ready.delete(data.call_id);
          renderMain();
        } else if (name === 'thinking') {
          const began = applyThinking(live, data);  // it may be the chat's first, which turns the button on
          if (began || !state.hideThinking) scheduleStreamRender(id, live, began);
        } else if (applyCall(live, name, data)) {
          scheduleStreamRender(id, live, true);
        } else if (['turn_completed', 'turn_failed', 'turn_cancelled'].includes(name)) {
          ended = true;
        }
      }, silence.heard);
    } catch { /* the connection was lost, or this page closed it */ }
    silence.stop();
    if (live.controller !== controller) return;
    live.controller = null;
    if (response && !ended) renderMain();  // says that the connection was lost
    loadConversation(id);
  }

  // ---------- sending ----------

  function canSend() {
    if (!ui.composer.value.trim() || voice.isBusy()) return false;
    const route = state.route.name;
    if (route === 'home' || route === 'new') {
      const draft = state.draft;
      const runtime = runtimeInfo(draft.runtime);
      const model = findModel(draft.runtime, draft.model);
      return !state.creating && !!runtime && runtime.installed && selectable(model) && model.efforts.includes(draft.effort);
    }
    const conv = state.conv;
    // A turn launches with the server's saved settings, so it waits for a save in flight:
    // once that answers, the controls show exactly what the next turn will use.
    return !!conv && !isRunning(conv) && !state.saving.has(conv.id);
  }

  async function submit() {
    if (!canSend()) return;
    hideBanner();
    // Taken now: anything typed while a new chat is created stays as the next draft.
    const text = ui.composer.value;
    const origin = messageOrigin();  // the device and its position; see location.js
    ui.composer.value = '';
    autoGrow();
    if (state.route.name === 'conv') {
      startTurn(state.conv.id, text, origin);
      return;
    }
    const { runtime, model, effort } = state.draft;
    state.creating = true;
    renderSetup();
    updateComposer();
    let meta;
    try {
      meta = await api('v1/conversations', { runtime, model, effort });
    } catch (error) {
      giveBack(text);
      showBanner(error.message);
      if (CATALOG_REFUSALS.includes(error.code)) loadCatalog(runtime);
      return;
    } finally {
      state.creating = false;
      renderSetup();
      updateComposer();
    }
    savePrefs(runtime, model, effort);
    mergeListItem(meta);
    state.conv = { ...meta, next_actor: 'user', messages: [], turns: [] };
    state.base = null;
    state.edit = null;
    startTurn(meta.id, text, origin);
    location.hash = `#/c/${meta.id}`;
  }

  // Text that was not sent goes back in front of anything typed since.
  function giveBack(text) {
    ui.composer.value = ui.composer.value ? `${text}\n\n${ui.composer.value}` : text;
    autoGrow();
  }

  // Spoken text goes after what is in the box. From here on it is like typed text; the cursor stays.
  function addSpoken(spoken) {
    const box = ui.composer;
    const end = box.value.length;
    const atEnd = box.selectionStart === end;
    box.setRangeText(spokenAfter(box.value, spoken), end, end, atEnd ? 'end' : 'preserve');
    box.dispatchEvent(new Event('input', { bubbles: true }));
    // Not left on Record, where Enter would open the microphone again.
    if (!coarse.matches && [document.body, ui.voice].includes(document.activeElement)) box.focus();
  }

  async function startTurn(id, text, origin) {
    const live = newLive(state.conv && state.conv.id === id ? state.conv : null, null, text);
    const controller = new AbortController();
    live.controller = controller;
    state.streams.set(id, live);
    stopRetry();
    if (state.saved.id === id) state.saved = { id: '', state: 'idle', message: '' };
    if (viewing(id)) renderMain({ scroll: true });
    renderList();

    let response;
    try {
      response = await request(`v1/conversations/${id}/turns`,
        { text, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...origin }, controller.signal);
      if (!response.ok) throw await errorFrom(response);
    } catch (error) {
      // Refused, or no answer at all: the text goes back to the composer for the user to decide.
      state.streams.delete(id);
      if (viewing(id)) giveBack(text);
      showBanner(error.code !== 'network' ? error.message
        : 'The agent server did not answer, so your message may or may not have arrived. Check this chat before sending it again.');
      if (viewing(id)) renderMain();  // no longer sending, even if the read below fails
      renderList();
      if (viewing(id)) loadConversation(id);
      else updateComposer();
      refreshList({ quiet: true });
      return;
    }
    live.acknowledged = true;
    if (live.left) tellLeft(id);
    if (!viewing(id)) {
      leaveReply(id);
      renderList();
      return;
    }
    await readReply(id, live, controller, response, watchSilence(controller));
  }

  // Only the open chat is followed. The reply of a chat that is left goes on without a stream.
  function leaveReply(id) {
    const live = state.streams.get(id);
    if (!live || !live.acknowledged) return;
    retire(live);
    state.streams.delete(id);
    refreshList({ quiet: true });
  }

  // The server may then give the chat a new title. It decides; a chat with nothing new keeps its own.
  // A message it has not accepted yet would be missed, so the word waits for that, in startTurn.
  async function tellLeft(id) {
    const live = state.streams.get(id);
    if (live && !live.acknowledged) {
      live.left = true;
      return;
    }
    if (id === state.gone) return;
    try {
      // Kept alive, because the page itself may be closing.
      const response = await request(`v1/conversations/${id}/left`, {}, undefined, true);
      if (response.ok) refreshList({ quiet: true });
    } catch { /* the chat keeps the title it has */ }
  }

  // A reply arrives in pieces, and Markdown cannot be rendered piece by piece: what a
  // character means can depend on text that has not arrived. So what is arriving is rendered
  // again, at most once per frame however fast the pieces come. That is the reply's last part,
  // text or thinking; what is before it no longer changes. `whole` asks for the whole chat,
  // which is also drawn when another part has become the last one.
  function scheduleStreamRender(id, stream, whole = false) {
    stream.whole ||= whole;
    if (stream.frame) return;
    stream.frame = requestAnimationFrame(() => {
      stream.frame = 0;
      if (!viewing(id) || state.streams.get(id) !== stream) return;
      const node = ui.thread.querySelector('[data-stream]');
      const parts = liveParts(stream);
      if (stream.whole || (node && node.dataset.stream !== streamMark(parts))) {
        stream.whole = false;
        renderMain();
        return;
      }
      const { text, thinking } = parts.at(-1);
      if (!node || !(thinking || text).trim()) return;
      const stick = nearBottom();
      node.removeAttribute('data-empty');
      renderMarkdown(node.querySelector('.md'), thinking || text);
      if (stick) scrollToBottom();
    });
  }

  async function cancelTurn(id, turn, button) {
    button.disabled = true;
    try {
      await api(`v1/conversations/${id}/cancel`, { turn });
    } catch (error) {
      // Already over: the chat shows how it ended.
      if (error.code !== 'not_running') {
        button.disabled = false;
        showBanner(error.message);
        return;
      }
    }
    if (viewing(id)) recover(id);
  }

  async function dismissTurn(id, turn, button) {
    button.disabled = true;
    try {
      await api(`v1/conversations/${id}/dismiss`, { turn });
    } catch (error) {
      button.disabled = false;
      showBanner(error.message);
      return;
    }
    if (viewing(id)) loadConversation(id);
  }

  // Delete the open chat. The server moves its files to a trash folder on the Mac.
  async function deleteChat() {
    const conv = state.conv;
    if (!conv || isRunning(conv)) return;
    if (!window.confirm('Delete this chat? It will leave the list on all your devices. '
      + 'Its files move to a trash folder on the Mac. This page cannot restore it.')) return;
    const { id } = conv;
    ui.remove.disabled = true;
    try {
      await api(`v1/conversations/${id}/delete`, {});
    } catch (error) {
      // A chat already deleted elsewhere is gone all the same.
      if (error.status !== 404) {
        showBanner(error.status ? error.message : `The server did not confirm the delete. ${error.message}`);
        if (viewing(id)) loadConversation(id);
        return;
      }
    } finally {
      ui.remove.disabled = false;
    }
    state.gone = id;
    if (viewing(id)) location.hash = '#/';  // which reads the list again
    else refreshList();
  }

  // ---------- settings ----------

  // Choosing a listed model or one of its efforts saves at once; there is no save button.
  // `state.base` is what the server last confirmed and changes only when a save succeeds.
  // The controls show `state.edit`, which differs from it only while that save is in flight.
  // During it the controls and Send are locked, so a conversation has one save at a time and
  // no turn can launch between a choice and its confirmation. A refused save puts the
  // confirmed values back and says so; choosing again is the retry. A save with no usable
  // answer keeps the lock, across navigation and reloads, until a read shows the attempted pair.
  // Typing in the picker, opening a chat and refreshing a catalog never save anything.

  function syncSettings(conv) {
    const kept = state.edit && state.base && state.base.id === conv.id
      && state.edit.model === (conv.model || '') && state.edit.effort === (conv.effort || '');
    state.base = { id: conv.id, model: conv.model || '', effort: conv.effort || '', name: conv.model_name };
    state.edit = { model: state.base.model, effort: state.base.effort, name: conv.model_name, note: kept ? state.edit.note : '' };
  }

  async function persistSettings() {
    const conv = state.conv;
    const base = state.base;
    const edit = state.edit;
    if (!conv || !base || !edit || state.saving.has(conv.id)) return;
    const { id, runtime } = conv;
    const { model, effort, name } = edit;
    const samePair = model === base.model && effort === base.effort;
    if (samePair && name === base.name) {
      state.saved = { id, state: 'idle', message: '' };
      renderSettings();
      return;
    }
    // The name before a move to the model's newer version, which the pair alone does not show.
    const from = samePair ? base.name : undefined;
    state.saving.add(id);
    state.saved = { id, state: 'saving', message: '' };
    // Recorded before the request, so a reload in the middle of it still knows what was attempted.
    storeUnconfirmed(id, { model, effort, name, from });
    renderSettings();
    updateComposer();
    let meta = null;
    let failure = null;
    try {
      meta = await api(`v1/conversations/${id}/settings`, { model, effort });
    } catch (error) {
      failure = error;
    }
    state.settingsEpoch += 1;
    // Only a refusal the server answered is certain to have changed nothing. No answer, a
    // broken answer or a server fault leaves it unknown whether the change was, or will yet
    // be, committed. The chat then stays locked (still in `saving`), in this tab and across
    // reloads, until a read of it shows the attempted pair; `loadConversation` confirms it.
    const refused = failure instanceof ApiError
      && ((failure.status >= 400 && failure.status < 500) || failure.code === 'catalog_unavailable');
    if (failure && !refused) {
      state.unknown.set(id, { model, effort, name, from, epoch: state.settingsEpoch, message: failure.message });
      if (viewing(id)) {
        state.saved = { id, state: 'checking', message: '' };
        renderSettings();
        loadConversation(id);
      } else {
        showBanner('A model or effort change in another chat could not be confirmed. Open that chat to check it.');
      }
      updateComposer();
      return;
    }
    state.saving.delete(id);
    storeUnconfirmed(id, null);
    if (meta) mergeListItem(meta);
    if (viewing(id) && state.conv && state.conv.id === id) {
      if (meta) {
        state.conv.model = meta.model;
        state.conv.model_name = meta.model_name;
        state.conv.effort = meta.effort;
      }
      syncSettings(state.conv);
      state.saved = { id, state: meta ? 'saved' : 'failed', message: meta ? '' : failure.message };
      renderSettings();
      if (failure && failure.code === 'turn_in_progress') loadConversation(id);
    } else if (failure) {
      showBanner(`A model or effort change in another chat was not saved. ${failure.message}`);
    }
    if (failure && CATALOG_REFUSALS.includes(failure.code)) loadCatalog(runtime);
    renderList();
    updateComposer();
  }

  function renderSettings() {
    const conv = state.conv;
    const base = state.base;
    if (!conv || !state.edit || !base || state.route.name !== 'conv') return;
    // While a save is unconfirmed the locked controls keep showing the attempted pair,
    // whatever a read has shown since; the status line says which is which.
    const attempt = state.unknown.get(conv.id);
    const edit = attempt ? { model: attempt.model, effort: attempt.effort, name: attempt.name, note: '' } : state.edit;
    const shown = (choice) => modelName(conv.runtime, choice.model, choice.name);
    const models = listedModels(conv.runtime);
    const older = olderModel(conv.runtime, edit.model);
    const model = findModel(conv.runtime, edit.model) || older;
    const legacy = !!models && (!model || !!older);
    const saving = state.saving.has(conv.id);
    const locked = isRunning(conv) || saving;
    pickers.settings.set(edit.model, shown(edit), legacy);
    pickers.settings.setModels(models || []);
    pickers.settings.setDisabled(locked || !models);
    ui.settingsModel.placeholder = models ? 'Search models' : '';
    // Effort follows the chosen model, so a saved model the server does not know fixes it.
    renderEffort(ui.settingsEffort, { model, value: edit.effort, disabled: locked, empty: 'Unknown' });
    notes.settings.render({ runtime: conv.runtime, context: 'settings', legacyId: legacy ? edit.model : '', name: shown(edit), older, note: edit.note });
    const saved = state.saved.id === conv.id ? state.saved : { state: 'idle', message: '' };
    let phase = 'idle';
    if (attempt) phase = saved.state === 'unresolved' ? 'unresolved' : 'checking';
    else if (saving) phase = 'saving';
    else if (saved.state === 'saved' || saved.state === 'failed') phase = saved.state;
    let hint = '';
    if (phase === 'saving') hint = 'Saving…';
    else if (phase === 'checking') hint = `Checking whether the change to ${shown(attempt)} · ${attempt.effort} effort was saved…`;
    else if (phase === 'unresolved') {
      const differs = shown(base) !== shown(attempt) || base.effort !== attempt.effort;
      hint = `Unconfirmed: the change to ${shown(attempt)} · ${attempt.effort} effort got no answer and may still be applied.`
        + (differs ? ` The server last showed ${shown(base)} · ${base.effort} effort.` : '')
        + ' Model, effort and Send stay locked until this chat shows the change. Reopening the chat or reloading checks again.';
    } else if (phase === 'failed') hint = `Not saved. ${saved.message} Still using ${shown(base)} · ${base.effort} effort. Choose again to retry.`;
    else if (isRunning(conv)) hint = 'Model and effort are locked while a reply is running.';
    else if (phase === 'saved') hint = 'Saved. Your next message uses these settings.';
    ui.settings.dataset.saveState = phase;
    ui.settingsHint.dataset.state = phase;
    ui.settingsHint.textContent = hint;
  }

  // ---------- new chat form ----------

  function setupForm() {
    const prefs = loadPrefs();
    const installed = state.runtimes.filter((runtime) => runtime.installed);
    ui.runtime.replaceChildren(...state.runtimes.map((runtime) => el('option', {
      value: runtime.name, disabled: !runtime.installed,
    }, runtime.installed ? backendLabel(runtime.name) : `${backendLabel(runtime.name)} (not installed)`)));
    const chosen = installed.find((runtime) => runtime.name === prefs.runtime) || installed[0];
    if (chosen) ui.runtime.value = chosen.name;
    else ui.runtime.selectedIndex = -1;
    state.draft = { runtime: chosen ? chosen.name : '', model: '', effort: '', note: '', seeded: false };
  }

  function onRuntimeChange() {
    state.draft = { runtime: ui.runtime.value, model: '', effort: '', note: '', seeded: false };
    ensureCatalog(state.draft.runtime);
    reconcileDraft();
    renderSetup();
    updateComposer();
  }

  // After a catalog arrives: start from the last model used with this backend if it is
  // still listed, and keep a chosen model only while it is listed with a supported effort.
  function reconcileDraft() {
    const draft = state.draft;
    if (!listedModels(draft.runtime)) return;
    if (!draft.seeded) {
      draft.seeded = true;
      const prefs = loadPrefs();
      const last = findModel(draft.runtime, (prefs.models || {})[draft.runtime]);
      if (!draft.model && selectable(last)) {
        draft.model = last.id;
        draft.effort = effortFor(last, (prefs.efforts || {})[draft.runtime]);
      }
    }
    if (!draft.model) return;
    const model = findModel(draft.runtime, draft.model);
    if (!selectable(model)) {
      draft.model = '';
      draft.effort = '';
      draft.note = '';
    } else if (!model.efforts.includes(draft.effort)) {
      applyModel(draft, model);
    }
  }

  function renderSetup() {
    const route = state.route.name;
    if (route !== 'home' && route !== 'new') return;
    const draft = state.draft;
    const catalog = catalogOf(draft.runtime);
    const models = listedModels(draft.runtime);
    const model = findModel(draft.runtime, draft.model);
    pickers.create.setModels(models || []);
    pickers.create.set(draft.model, model ? model.label : '');
    pickers.create.setDisabled(state.creating || !models || !models.length);
    ui.model.placeholder = models
      ? (models.length ? 'Search models' : 'No models listed')
      : (catalog && catalog.status !== 'loading' ? 'Models unavailable' : 'Loading models…');
    renderEffort(ui.effort, { model, value: model ? draft.effort : '', disabled: state.creating, empty: 'Pick a model' });
    notes.create.render({ runtime: draft.runtime, context: 'create', legacyId: '', note: draft.note });
  }

  // ---------- rendering ----------

  function renderList() {
    const items = [...state.conversations].sort((a, b) =>
      String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id)));
    ui.sessionEmpty.hidden = items.length > 0;
    ui.sessionList.replaceChildren(...items.map((item) => {
      const current = viewing(item.id);
      const running = current && state.conv ? isRunning(state.conv) : item.running || state.streams.has(item.id);
      return el('li', null, el('a', {
        class: 'session-item', testid: 'session-item', href: `#/c/${item.id}`,
        'aria-current': current ? 'page' : null,
      },
      el('span', { class: 'session-top' },
        el('span', { class: 'session-backend', text: backendLabel(item.runtime) }),
        running ? el('span', { class: 'pill', text: 'Running' }) : null,
        el('time', { class: 'session-time', datetime: item.created_at, text: formatTime(item.created_at) })),
      el('span', { class: 'session-settings', text: `${modelName(item.runtime, item.model, item.model_name)} · ${item.effort} effort` }),
      el('span', { class: `session-preview${item.title ? ' title' : ''}`, text: item.title || item.preview || 'No messages yet' })));
    }));
  }

  function renderMain({ resetSettings = false, scroll = false } = {}) {
    const route = state.route.name;
    const isNew = route === 'home' || route === 'new';
    ui.setup.hidden = !isNew;
    ui.settings.hidden = isNew || !state.conv;
    ui.remove.hidden = isNew || !state.conv;
    ui.remove.classList.toggle('away', isRunning(state.conv));
    ui.thinking.textContent = state.hideThinking ? 'Show thinking' : 'Hide thinking';
    ui.thinking.hidden = isNew || !state.conv;
    ui.newChat.setAttribute('aria-pressed', String(route === 'new'));
    if (isNew) {
      notes.settings.clear();
      ui.title.textContent = 'New chat';
      ui.sub.textContent = 'Choose a backend, model and effort, then send your first message.';
      ui.thread.replaceChildren(el('div', { class: 'empty' },
        el('p', { text: 'Your conversation will appear here.' })));
      renderSetup();
      updateComposer();
      return;
    }
    notes.create.clear();
    const conv = state.conv;
    if (!conv) {
      ui.title.textContent = 'Loading…';
      ui.sub.textContent = '';
      ui.thread.replaceChildren();
      updateComposer();
      return;
    }
    ui.title.textContent = backendLabel(conv.runtime);
    ui.sub.textContent = `Started ${formatTime(conv.created_at)}`;
    ui.backend.textContent = backendLabel(conv.runtime);
    if (resetSettings || !state.saving.has(conv.id) || state.unknown.has(conv.id)) syncSettings(conv);
    renderThread(conv, resetSettings || scroll);
    renderSettings();
    updateComposer();
  }

  function exchangesOf(conv) {
    const byTurn = new Map();
    for (const message of conv.messages || []) {
      if (!byTurn.has(message.turn)) byTurn.set(message.turn, { turn: message.turn });
      const exchange = byTurn.get(message.turn);
      if (message.role === 'user') exchange.user = message;
      else if (message.role === 'assistant') exchange.assistant = message;
    }
    const info = new Map((conv.turns || []).map((turn) => [turn.turn, turn]));
    return [...byTurn.values()].filter((exchange) => exchange.user)
      .map((exchange) => ({ ...exchange, info: info.get(exchange.turn) || null }));
  }

  function renderThread(conv, forceScroll) {
    const stick = forceScroll || nearBottom();
    const exchanges = exchangesOf(conv).filter((exchange) => !(exchange.info && exchange.info.dismissed));
    const stream = state.streams.get(conv.id);
    if (stream) {
      const running = exchanges.filter((exchange) => exchange.user.status === 'running');
      const match = stream.turn !== null
        ? running.find((exchange) => exchange.turn === stream.turn)
        : running.find((exchange) => exchange.user.text === stream.userText);
      const saved = stream.turn !== null && exchanges.some((exchange) => exchange.turn === stream.turn);
      if (match) match.live = stream;
      else if (!saved) {
        exchanges.push({
          turn: stream.turn, live: stream,
          user: { role: 'user', text: stream.userText, status: 'running' },
          info: null,
        });
      }
    }
    // Gray without thinking in the chat, and not `disabled`, which would take its tooltip away. Its text
    // stays, so nothing in the header moves when the first thinking arrives.
    const thinks = exchanges.some(({ live, info }) => ((live || info || {}).thinking || []).length);
    ui.thinking.setAttribute('aria-disabled', String(!thinks));
    ui.thinking.title = thinks ? '' : 'No thinking in this chat';
    if (thinks) ui.thinking.removeAttribute('aria-label');
    else ui.thinking.setAttribute('aria-label', ui.thinking.title);
    if (!exchanges.length) {
      ui.thread.replaceChildren(el('div', { class: 'empty' }, el('p', { text: 'No messages yet. Say hello.' })));
      return;
    }
    markBadges(conv, exchanges);
    const nodes = exchanges.map((exchange) => renderExchange(conv, exchange));
    keepTables(ui.thread, () => ui.thread.replaceChildren(...nodes));
    fitThinking();
    if (stick) scrollToBottom();
  }

  // The model and effort a turn ran with, or null for a turn that never launched.
  function turnSettings(exchange) {
    const info = exchange.info;
    if (info && (info.model || info.effort)) return { model: info.model || '', name: info.model_name, effort: info.effort || '' };
    const live = exchange.live;
    if (live && (live.model || live.effort)) return { model: live.model || '', name: live.model_name, effort: live.effort || '' };
    return null;
  }

  // Every exchange keeps its own settings, but only a change is announced: the first
  // launched turn on screen gets a badge, and after it each launched turn whose model name
  // or effort differs from the launched turn shown before it.
  function markBadges(conv, exchanges) {
    let previous = null;
    for (const exchange of exchanges) {
      const settings = turnSettings(exchange);
      if (settings) settings.name = modelName(conv.runtime, settings.model, settings.name);
      exchange.settings = settings;
      exchange.badge = !!settings && (!previous || previous.name !== settings.name || previous.effort !== settings.effort);
      if (settings) previous = settings;
    }
  }

  // ---------- Markdown in replies ----------

  // Fill `box` with a reply rendered from Markdown. If the parser is missing or fails, the
  // reply is shown as the plain text it arrived as, so a reply is never lost to rendering.
  function renderMarkdown(box, text) {
    let content = null;
    if (markdownParser) {
      try {
        content = markdownNodes(markdownParser.parse(text));
      } catch {
        content = null;
      }
    }
    box.classList.toggle('plain', !content);
    keepTables(box, () => box.replaceChildren(content || text));
  }

  // Draw `root` again without a table in it losing its sideways place or the keyboard. A table is known
  // by its turn and its number there among those of the answer or of the thinking. Opening another
  // chat empties the thread first, so nothing is handed over from there.
  function keepTables(root, draw) {
    const tables = () => {
      const counts = {};
      return [...root.querySelectorAll('.md-table')].map((table) => {
        const part = `${table.closest('.exchange')?.dataset.turn} ${table.closest('.thinking') ? 'thinking' : 'answer'}`;
        counts[part] = (counts[part] || 0) + 1;
        return [`${part} ${counts[part]}`, table];
      });
    };
    const before = tables().map(([name, table]) => [name, table.scrollLeft, table === document.activeElement]);
    draw();
    const after = new Map(tables());
    for (const [name, left, focused] of before) {
      const table = after.get(name);
      if (!table) continue;
      table.scrollLeft = left;
      if (focused) table.focus({ preventScroll: true });
    }
  }

  // The syntax tree as elements. Every element made here is named in this function; a node
  // type not handled contributes only its text. Raw HTML nodes are added as text.
  function markdownNodes(tree) {
    const root = document.createDocumentFragment();
    const open = [root];
    const add = (parent, tag) => parent.appendChild(document.createElement(tag));
    const walker = tree.walker();
    for (let event = walker.next(); event; event = walker.next()) {
      const node = event.node;
      const parent = open[open.length - 1];
      if (!event.entering) {
        const closed = open.pop();
        // A link or image with no text of its own shows its address.
        if ((node.type === 'link' || node.type === 'image') && !closed.textContent) closed.append(node.destination || '');
        continue;
      }
      switch (node.type) {
        case 'document':
          open.push(parent);
          break;
        case 'paragraph': {
          const list = node.parent && node.parent.parent;
          open.push(list && list.type === 'list' && list.listTight ? parent : add(parent, 'p'));
          break;
        }
        case 'custom_block': {
          if (node.parent.type === 'custom_block') {
            open.push(add(parent, 'tr'));
            break;
          }
          // Its own box, so that a wide table scrolls there and not the page; in the tab order for the arrow keys.
          const scroller = add(parent, 'div');
          scroller.className = 'md-table';
          scroller.tabIndex = 0;
          scroller.setAttribute('role', 'group');
          scroller.setAttribute('aria-label', 'Table');
          open.push(add(scroller, 'table'));
          break;
        }
        case 'heading':
          if (node.parent.type === 'custom_block') {
            const row = node.parent;
            const cell = add(parent, row.prev ? 'td' : 'th');
            cell.style.textAlign = row.parent.align[parent.children.length - 1];
            open.push(cell);
            break;
          }
          open.push(add(parent, `h${Math.min(Math.max(node.level, 1) + 2, 6)}`));
          break;
        case 'block_quote':
          open.push(add(parent, 'blockquote'));
          break;
        case 'list': {
          const list = add(parent, node.listType === 'ordered' ? 'ol' : 'ul');
          if (node.listType === 'ordered' && Number.isInteger(node.listStart) && node.listStart !== 1) {
            list.setAttribute('start', String(node.listStart));
          }
          open.push(list);
          break;
        }
        case 'item':
          open.push(add(parent, 'li'));
          break;
        case 'emph':
          open.push(add(parent, 'em'));
          break;
        case 'strong':
          open.push(add(parent, 'strong'));
          break;
        case 'link':
        case 'image': {
          // An image is never fetched: it becomes a link to its address, labelled by its text.
          const href = safeHref(node.destination);
          const link = add(parent, href ? 'a' : 'span');
          if (href) {
            link.setAttribute('href', href);
            link.setAttribute('target', '_blank');
            link.setAttribute('rel', 'noopener noreferrer');
            if (node.title) link.setAttribute('title', node.title);
          }
          open.push(link);
          break;
        }
        case 'text':
        case 'html_inline':
          parent.append(node.literal || '');
          break;
        case 'softbreak':
        case 'linebreak':
          add(parent, 'br');
          break;
        case 'code':
          add(parent, 'code').textContent = node.literal || '';
          break;
        case 'code_block':
          add(add(parent, 'pre'), 'code').textContent = node.literal || '';
          break;
        case 'thematic_break':
          add(parent, 'hr');
          break;
        case 'html_block': {
          const raw = add(parent, 'p');
          raw.className = 'md-raw';
          raw.textContent = node.literal || '';
          break;
        }
        default:
          if (node.isContainer) open.push(parent);
          else if (node.literal) parent.append(node.literal);
      }
    }
    return root;
  }

  function message(role, text, extra) {
    const node = el('div', { class: `message ${role}`, testid: 'message', 'data-role': role, ...extra },
      el('span', { class: 'sr-only', text: role === 'user' ? 'You: ' : 'Reply: ' }));
    if (role === 'assistant') {
      const body = el('div', { class: 'md' });
      if (text) renderMarkdown(body, text);
      node.append(body);
    } else {
      node.append(text || '');
    }
    return node;
  }

  // The parts of a running reply. Text can still arrive, so there is always a last part to
  // write into: the thinking under way, else a text, which may be empty so far.
  function liveParts(live) {
    const parts = replyParts(live.text, live.calls, state.hideThinking ? [] : live.thinking);
    if (!parts.length || parts.at(-1).call) parts.push({ text: '' });
    return parts;
  }

  // Says which part a running reply is writing into, so that a frame sees when it is another one.
  function streamMark(parts) {
    return `${parts.length} ${parts.at(-1).thinking ? 'thinking' : 'text'}`;
  }

  // A reply, saved or live, as its text with a small line where each tool was called and a card
  // where the model was thinking.
  function replyNodes(id, { turn, user, assistant, live, info }) {
    const streaming = !assistant && user.status === 'running' && live;
    const parts = streaming ? liveParts(live)
      : replyParts(assistant && assistant.text, info && info.calls, !state.hideThinking && info ? info.thinking : []);
    let cards = 0;
    return parts.map(({ text, call, count, thinking }, index) => {
      const mark = streaming && index === parts.length - 1 ? streamMark(parts) : null;
      if (call) return el('p', { class: 'tool-call', testid: 'tool-call', 'data-outcome': call.outcome || 'open', text: callLine(call, count) });
      if (thinking) return thinkingCard(thinking, `${id} ${turn} ${cards++}`, mark);
      return message('assistant', text, { 'data-stream': mark, 'data-empty': text.trim() ? null : '' });
    });
  }

  // One stretch of thinking, about six lines high: the latest ones while it arrives (`mark` is
  // set), then the first ones with a button for the rest. `key` remembers that button's state,
  // because every render rebuilds the thread.
  function thinkingCard(text, key, mark) {
    const body = el('div', { class: 'md' });
    renderMarkdown(body, text);
    const more = el('button', { type: 'button', class: 'thinking-more', onclick: () => show(!state.openCards.has(key)) });
    const card = el('div', { class: 'thinking', testid: 'thinking', 'data-stream': mark },
      el('div', { class: 'thinking-head' }, el('span', { text: mark ? 'Thinking…' : 'Thinking' }), mark ? null : more),
      el('div', { class: 'thinking-text' }, body),
      mark ? null : el('button', { type: 'button', class: 'thinking-more thinking-less', text: 'Show less', onclick: () => {
        show(false);
        more.focus({ preventScroll: true });
        // The card's start may be far above the view; bring it back.
        ui.thread.scrollTop += Math.min(0, card.getBoundingClientRect().top - ui.thread.getBoundingClientRect().top);
      } }));
    const show = (open) => {
      if (open) state.openCards.add(key);
      else state.openCards.delete(key);
      card.toggleAttribute('data-open', open);
      more.textContent = open ? 'Show less' : 'Show all';
      more.setAttribute('aria-expanded', String(open));
    };
    if (!mark) show(state.openCards.has(key));
    return card;
  }

  // Mark the cards that hold more than they show; only those offer the rest.
  function fitThinking() {
    for (const card of ui.thread.querySelectorAll('.thinking:not([data-stream])')) {
      const box = card.querySelector('.thinking-text');
      card.toggleAttribute('data-long', card.hasAttribute('data-open') || box.scrollHeight > box.clientHeight + 1);
    }
  }

  // Show or hide all thinking and keep the reader's place: at the end of the chat, else at the
  // exchange that starts in or below the view, else as far from the end as before.
  function toggleThinking() {
    if (ui.thinking.getAttribute('aria-disabled') === 'true') return;
    state.hideThinking = !state.hideThinking;
    try { localStorage.setItem(THINKING_KEY, state.hideThinking ? 'hidden' : 'shown'); } catch { /* storage unavailable */ }
    const { thread } = ui;
    const { top } = thread.getBoundingClientRect();
    const at = [...thread.children].findIndex((node) => node.getBoundingClientRect().top >= top);
    const edge = () => (at < 0 ? thread.scrollHeight - thread.scrollTop : thread.children[at].getBoundingClientRect().top);
    const before = nearBottom() ? null : edge();
    renderMain();
    if (before !== null) thread.scrollTop += edge() - before;
  }

  // Thinking is never copied. The browser leaves it out of what is selected on screen but not
  // always out of what it copies, so a selection across a card is written here without it.
  function copyWithoutThinking(event) {
    const selection = window.getSelection();
    if (selection.isCollapsed || event.target.closest?.('input, textarea')) return;
    const range = selection.getRangeAt(0);
    const cards = [...ui.thread.querySelectorAll('.thinking')].filter((card) => range.intersectsNode(card));
    if (!cards.length) return;
    event.preventDefault();
    // Wholly inside one card there is nothing else to copy.
    if (cards[0].contains(range.commonAncestorContainer)) return;
    const copy = el('div', { class: 'copying' }, range.cloneContents());
    for (const card of copy.querySelectorAll('.thinking')) card.remove();
    document.body.append(copy);  // innerText needs the layout for its line breaks
    event.clipboardData.setData('text/plain', copy.innerText);
    event.clipboardData.setData('text/html', copy.innerHTML);
    copy.remove();
  }

  // The pictures of a user message. One already on screen keeps its element, because every
  // render rebuilds the thread and the browser does not cache the file.
  function pictureNodes(id, names) {
    return names.map((name, index) => {
      const src = `v1/conversations/${id}/pictures/${name}`;
      return ui.thread.querySelector(`img[src="${src}"]`) || el('img', {
        class: 'picture', testid: 'picture', src,
        alt: names.length > 1 ? `Your picture ${index + 1} of ${names.length}` : 'Your picture',
      });
    });
  }

  function renderExchange(conv, exchange) {
    const status = exchange.user.status;
    const settings = exchange.settings;
    const node = el('article', {
      class: 'exchange', 'data-turn': exchange.turn ?? 'pending', 'data-status': status,
      'data-model': settings ? settings.model : null, 'data-effort': settings ? settings.effort : null,
    });
    if (exchange.badge) {
      node.append(el('p', {
        class: 'turn-settings', testid: 'turn-settings',
        text: [settings.name, settings.effort ? `${settings.effort} effort` : null].filter(Boolean).join(' · '),
      }));
    }
    const { text, pictures } = exchange.user;
    if (pictures) node.append(el('div', { class: 'pictures' }, ...pictureNodes(conv.id, pictures)));
    if (text || !pictures) node.append(message('user', text));
    node.append(...replyNodes(conv.id, exchange));
    if (!exchange.assistant && status === 'running') {
      const started = !exchange.live || exchange.live.turn !== null;
      const lost = exchange.live && !exchange.live.controller;
      for (const prompt of exchange.live ? exchange.live.ready.values() : []) {
        node.append(el('p', { class: 'readiness', testid: 'readiness', role: 'status', text: prompt }));
      }
      node.append(el('div', { class: 'running', testid: 'running', role: 'status' },
        el('span', { class: 'dots', 'aria-hidden': 'true' }, el('span'), el('span'), el('span')),
        el('span', { class: 'running-text', text: lost ? 'Connection lost. Reconnecting…' : started ? 'Working on a reply…' : 'Sending…' }),
        started ? el('button', {
          type: 'button', class: 'button subtle',
          onclick: (event) => cancelTurn(conv.id, exchange.turn, event.currentTarget),
        }, 'Stop') : null));
    } else if (!exchange.assistant && ENDED[status]) {
      const reason = exchange.user.reason;
      const showReason = reason && String(reason).toLowerCase() !== `turn ${status}`;
      node.append(el('div', { class: `notice ${status}`, testid: 'notice', role: 'status' },
        el('div', { class: 'notice-body' },
          el('p', { class: 'notice-title' },
            el('strong', { text: ENDED[status] }), showReason ? ` — ${reason}` : null),
          el('p', { class: 'notice-note', text: 'No reply was saved. Dismiss hides this exchange here; the saved record is kept.' })),
        el('button', {
          type: 'button', class: 'button', testid: 'dismiss',
          onclick: (event) => dismissTurn(conv.id, exchange.turn, event.currentTarget),
        }, 'Dismiss')));
    }
    return node;
  }

  function nearBottom() {
    const thread = ui.thread;
    return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 96;
  }

  function scrollToBottom() {
    ui.thread.scrollTop = ui.thread.scrollHeight;
  }

  function autoGrow() {
    const box = ui.composer;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight + 2, Math.round(window.innerHeight * 0.4))}px`;
  }

  function updateComposer() {
    const conv = state.route.name === 'conv' ? state.conv : null;
    const running = isRunning(conv);
    ui.send.disabled = !canSend();
    ui.send.textContent = state.creating ? 'Starting…' : 'Send';
    ui.composer.placeholder = running ? 'Wait for the reply to finish…' : 'Message';
    voice.render();
  }

  // ---------- routing ----------

  function parseRoute() {
    const hash = location.hash.replace(/^#\/?/, '');
    if (hash === 'new') return { name: 'new' };
    const match = /^c\/([0-9a-f]+)$/.exec(hash);
    if (match && ID.test(match[1])) return { name: 'conv', id: match[1] };
    return { name: 'home' };
  }

  function onRoute() {
    const route = parseRoute();
    const previous = state.route;
    state.token += 1;
    stopRetry();
    state.route = route;
    if (previous.name === 'conv' && previous.id !== route.id) {
      tellLeft(previous.id);
      leaveReply(previous.id);
    }
    ui.app.dataset.route = route.name;
    voice.moved();
    if (route.name === 'conv') {
      if (!state.conv || state.conv.id !== route.id) {
        state.conv = null;
        state.base = null;
        state.edit = null;
      }
      if (previous.name !== 'conv' || previous.id !== route.id) {
        hideBanner();
        // "Saved" and "Not saved" belong to the visit they were said in.
        state.saved = { id: '', state: 'idle', message: '' };
      }
      renderMain({ resetSettings: true });
      loadConversation(route.id, state.token);
    } else {
      state.conv = null;
      state.base = null;
      state.edit = null;
      state.saved = { id: '', state: 'idle', message: '' };
      // On a phone the home route shows only the chat list, so its catalog can wait.
      if (route.name === 'new' || ui.main.offsetParent !== null) ensureCatalog(state.draft.runtime);
      reconcileDraft();
      renderMain();
      if (route.name === 'home') refreshList();
    }
    renderList();
    if (!coarse.matches) {
      if (route.name === 'new' && !state.draft.model && !ui.model.disabled) ui.model.focus();
      else if (route.name !== 'home') ui.composer.focus();
    }
  }

  // ---------- viewport (phone keyboard) ----------

  function fitViewport() {
    const viewport = window.visualViewport;
    const height = viewport ? viewport.height * viewport.scale : window.innerHeight;
    document.documentElement.style.setProperty('--app-height', `${Math.round(height)}px`);
    if (viewport && viewport.offsetTop > 0 && viewport.scale === 1) window.scrollTo(0, 0);
  }

  // ---------- wiring ----------

  function wire() {
    ui.form.addEventListener('submit', (event) => {
      event.preventDefault();
      submit();
    });
    ui.composer.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier || (!event.shiftKey && !event.altKey && !coarse.matches)) {
        event.preventDefault();
        submit();
      }
    });
    ui.composer.addEventListener('compositionstart', () => { state.composing = true; });
    ui.composer.addEventListener('compositionend', () => { state.composing = false; });
    ui.composer.addEventListener('input', () => {
      autoGrow();
      updateComposer();
    });
    ui.newChat.addEventListener('click', () => {
      if (location.hash === '#/new') onRoute();
      else location.hash = '#/new';
    });
    ui.runtime.addEventListener('change', onRuntimeChange);
    ui.effort.addEventListener('change', () => {
      state.draft.effort = ui.effort.value;
      state.draft.note = '';
      renderSetup();
      updateComposer();
    });
    ui.settingsEffort.addEventListener('change', () => {
      if (!state.edit) return;
      state.edit.effort = ui.settingsEffort.value;
      state.edit.note = '';
      persistSettings();
    });
    ui.thinking.addEventListener('click', toggleThinking);
    ui.remove.addEventListener('click', deleteChat);
    document.addEventListener('copy', copyWithoutThinking);
    ui.bannerClose.addEventListener('click', hideBanner);
    window.addEventListener('hashchange', onRoute);
    window.addEventListener('pagehide', () => {
      if (state.route.name === 'conv') tellLeft(state.route.id);
    });
    // The page is looked at again or the network is back. A stream or read from before may be
    // dead without having said so, so neither is waited for.
    const comeBack = () => {
      if (document.visibilityState !== 'visible') return;
      refreshList({ quiet: true });
      if (state.route.name === 'conv') recover(state.route.id);
    };
    document.addEventListener('visibilitychange', comeBack);
    window.addEventListener('online', comeBack);
    setInterval(pollList, LIST_MS);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', fitViewport);
    window.addEventListener('resize', fitViewport);
    window.addEventListener('resize', fitThinking);
    // The width where the chat list takes the message box off the screen; see app.css.
    window.matchMedia('(max-width: 719.98px)').addEventListener('change', () => {
      voice.moved();
      updateComposer();
    });
    fitViewport();
  }

  async function start() {
    try { state.hideThinking = localStorage.getItem(THINKING_KEY) === 'hidden'; } catch { /* storage unavailable */ }
    wire();
    // Saves this tab never saw confirmed, including one cut off by a reload, stay locked.
    for (const [id, pair] of Object.entries(storedUnconfirmed())) {
      if (!ID.test(id) || !pair || typeof pair.model !== 'string' || typeof pair.effort !== 'string') continue;
      state.unknown.set(id, { model: pair.model, effort: pair.effort, name: pair.name, from: pair.from, epoch: 0, message: '' });
      state.saving.add(id);
    }
    try {
      const body = await api('v1/runtimes');
      state.runtimes = (Array.isArray(body.runtimes) ? body.runtimes : []).map((runtime) => ({
        name: String(runtime.name),
        installed: runtime.installed === true,
      }));
    } catch (error) {
      showBanner(error.message);
    }
    setupForm();
    if (!state.runtimes.some((runtime) => runtime.installed) && state.runtimes.length) {
      showBanner('No backend is installed. Install and log in to Codex or Claude Code, then reload.');
    }
    await refreshList();
    onRoute();
  }

  start();
})();
