// Browser UI for the local agent server. Plain script, no build step, no dependencies.
//
// Every request is a relative URL on the address the page was opened from. All text
// from the server is written with textContent or text nodes, never parsed as markup.
// A message is sent at most once: nothing here retries a turn request.
'use strict';

(() => {
  const POLL_MS = 2000;
  const PREFS_KEY = 'agent-ui.new-chat';
  const BACKEND_LABELS = { 'claude-code-local': 'Claude Code', 'codex-local': 'Codex' };
  const ENDED = { failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted' };
  const ID = /^[0-9a-f]{32}$/;

  const $ = (id) => document.getElementById(id);
  const ui = {
    app: $('app'), sessionList: $('session-list'), sessionEmpty: $('session-empty'),
    newChat: $('new-chat'), title: $('main-title'), sub: $('main-sub'),
    setup: $('setup'), runtime: $('runtime-select'), model: $('model-input'), effort: $('effort-select'),
    settings: $('settings'), backend: $('settings-backend'), settingsModel: $('settings-model'),
    settingsEffort: $('settings-effort'), settingsSave: $('settings-save'), settingsHint: $('settings-hint'),
    banner: $('banner'), bannerText: $('banner-text'), bannerClose: $('banner-close'),
    thread: $('thread'), form: $('composer-form'), composer: $('composer'), send: $('send'),
  };
  const coarse = window.matchMedia('(pointer: coarse)');

  const state = {
    runtimes: [],
    conversations: [],
    route: { name: 'home' },
    token: 0,             // bumps on every navigation; stale async results are dropped
    conv: null,           // the open conversation as last read
    base: null,           // {id, model, effort} last written into the settings fields
    streams: new Map(),   // conversation id -> {turn, userText, text, model, effort}
    pollTimer: 0,
    creating: false,
    saving: false,
    hintTimer: 0,
  };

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

  function savePrefs(runtime, model, effort) {
    const prefs = loadPrefs();
    prefs.runtime = runtime;
    prefs.models = { ...(prefs.models || {}), [runtime]: model };
    prefs.efforts = { ...(prefs.efforts || {}), [runtime]: effort };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
  }

  function fillSelect(select, values, labelOf, selected) {
    select.replaceChildren(...values.map((value) => el('option', { value }, labelOf ? labelOf(value) : value)));
    if (values.includes(selected)) select.value = selected;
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

  async function request(path, body) {
    const options = { cache: 'no-store' };
    if (body !== undefined) {
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    try {
      return await fetch(path, options);
    } catch {
      throw new ApiError(0, 'network', 'Cannot reach the agent server. Check that it is still running.');
    }
  }

  async function api(path, body) {
    const response = await request(path, body);
    if (!response.ok) throw await errorFrom(response);
    return response.json();
  }

  async function readEvents(response, onEvent) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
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
    const keys = ['id', 'runtime', 'model', 'effort', 'created_at', 'preview'];
    const picked = {};
    for (const key of keys) if (meta[key] !== undefined) picked[key] = meta[key];
    if (index < 0) state.conversations.push(picked);
    else state.conversations[index] = { ...state.conversations[index], ...picked };
  }

  async function refreshList() {
    try {
      const body = await api('v1/conversations');
      state.conversations = Array.isArray(body.conversations) ? body.conversations : [];
      renderList();
    } catch (error) {
      showBanner(error.message);
    }
  }

  function stopPoll() {
    clearTimeout(state.pollTimer);
    state.pollTimer = 0;
  }

  function schedulePoll(id, token) {
    stopPoll();
    if (token !== state.token || !state.conv || state.conv.id !== id) return;
    if (state.streams.has(id) || !isRunning(state.conv)) return;
    state.pollTimer = setTimeout(() => {
      if (token === state.token) loadConversation(id, token, { quiet: true });
    }, POLL_MS);
  }

  async function loadConversation(id, token = state.token, { quiet = false } = {}) {
    const wasRunning = isRunning(state.conv);
    let data;
    try {
      data = await api(`v1/conversations/${id}`);
    } catch (error) {
      if (token !== state.token) return;
      if (error.status === 404) {
        showBanner('This chat no longer exists.');
        return;
      }
      if (!quiet) showBanner(error.message);
      // Reading is safe to repeat; keep watching a running turn after a dropped connection.
      if (state.conv && state.conv.id === id && isRunning(state.conv)) {
        state.pollTimer = setTimeout(() => token === state.token && loadConversation(id, token, { quiet: true }), POLL_MS);
      }
      return;
    }
    if (token !== state.token) return;
    const fresh = !state.conv || state.conv.id !== id || !state.base || state.base.id !== id;
    state.conv = data;
    mergeListItem(data);
    renderMain({ resetSettings: fresh });
    renderList();
    if (wasRunning && !isRunning(data)) refreshList();
    schedulePoll(id, token);
  }

  // ---------- sending ----------

  function canSend() {
    if (!ui.composer.value.trim()) return false;
    const route = state.route.name;
    if (route === 'home' || route === 'new') {
      const runtime = runtimeInfo(ui.runtime.value);
      return !state.creating && !!runtime && runtime.installed && !!ui.model.value.trim() && !!ui.effort.value;
    }
    const conv = state.conv;
    if (!conv || isRunning(conv) || state.saving) return false;
    return !!ui.settingsModel.value.trim();
  }

  async function submit() {
    if (!canSend()) return;
    hideBanner();
    const text = ui.composer.value;
    if (state.route.name === 'conv') {
      const conv = state.conv;
      if (settingsDirty() && !(await saveSettings())) return;
      if (!viewing(conv.id) || isRunning(state.conv)) return;
      startTurn(conv.id, text);
      return;
    }
    const runtime = ui.runtime.value;
    const model = ui.model.value.trim();
    const effort = ui.effort.value;
    state.creating = true;
    updateComposer();
    let meta;
    try {
      meta = await api('v1/conversations', { runtime, model, effort });
    } catch (error) {
      showBanner(error.message);
      return;
    } finally {
      state.creating = false;
      updateComposer();
    }
    savePrefs(runtime, model, effort);
    mergeListItem(meta);
    state.conv = { ...meta, next_actor: 'user', messages: [], turns: [] };
    state.base = null;
    startTurn(meta.id, text);
    location.hash = `#/c/${meta.id}`;
  }

  async function startTurn(id, text) {
    const conv = state.conv && state.conv.id === id ? state.conv : null;
    const stream = {
      turn: null, userText: text, text: '',
      model: conv ? conv.model : null, effort: conv ? conv.effort : null,
    };
    state.streams.set(id, stream);
    stopPoll();
    ui.composer.value = '';
    autoGrow();
    if (viewing(id)) renderMain({ scroll: true });
    renderList();

    let response;
    try {
      response = await request(`v1/conversations/${id}/turns`, { text });
      if (!response.ok) throw await errorFrom(response);
    } catch (error) {
      // Nothing started, so the text goes back to the composer for the user to decide.
      state.streams.delete(id);
      if (viewing(id) && !ui.composer.value) {
        ui.composer.value = text;
        autoGrow();
      }
      showBanner(error.message);
      finishStream(id);
      return;
    }

    try {
      await readEvents(response, (name, data) => {
        if (name === 'turn_started') {
          stream.turn = data.turn;
          if (viewing(id)) renderMain({ scroll: true });
        } else if (name === 'text' && typeof data.text === 'string') {
          stream.text += data.text;
          if (viewing(id)) appendStreamText(data.text);
        }
      });
    } catch {
      // The connection dropped; the turn keeps running on the server and is read back below.
    }
    state.streams.delete(id);
    finishStream(id);
  }

  function finishStream(id) {
    renderList();
    if (viewing(id)) loadConversation(id);
    else updateComposer();
    refreshList();
  }

  function appendStreamText(text) {
    const bubble = ui.thread.querySelector('[data-stream]');
    if (!bubble) return;
    const stick = nearBottom();
    bubble.removeAttribute('data-empty');
    bubble.append(text);
    if (stick) scrollToBottom();
  }

  async function cancelTurn(id, button) {
    button.disabled = true;
    try {
      await api(`v1/conversations/${id}/cancel`, {});
    } catch (error) {
      button.disabled = false;
      showBanner(error.message);
      return;
    }
    if (viewing(id) && !state.streams.has(id)) loadConversation(id);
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

  // ---------- settings ----------

  function settingsDirty() {
    const base = state.base;
    if (!base || !state.conv || base.id !== state.conv.id) return false;
    return ui.settingsModel.value.trim() !== base.model || ui.settingsEffort.value !== base.effort;
  }

  function syncSettings(conv) {
    const runtime = runtimeInfo(conv.runtime);
    const efforts = runtime ? [...runtime.efforts] : [];
    if (conv.effort && !efforts.includes(conv.effort)) efforts.push(conv.effort);
    fillSelect(ui.settingsEffort, efforts, null, conv.effort);
    ui.settingsModel.value = conv.model || '';
    state.base = { id: conv.id, model: conv.model || '', effort: conv.effort || '' };
  }

  async function saveSettings() {
    const conv = state.conv;
    const model = ui.settingsModel.value.trim();
    const effort = ui.settingsEffort.value;
    if (!model) {
      showBanner('Enter a model name.');
      return false;
    }
    state.saving = true;
    updateSettings();
    try {
      const meta = await api(`v1/conversations/${conv.id}/settings`, { model, effort });
      mergeListItem(meta);
      if (state.conv && state.conv.id === conv.id) {
        state.conv.model = meta.model;
        state.conv.effort = meta.effort;
        state.base = { id: conv.id, model: meta.model, effort: meta.effort };
        ui.settingsModel.value = meta.model;
        ui.settingsEffort.value = meta.effort;
        flashHint('Saved. Your next message uses these settings.');
      }
      renderList();
      return true;
    } catch (error) {
      showBanner(error.message);
      if (error.code === 'turn_in_progress' && viewing(conv.id)) loadConversation(conv.id);
      return false;
    } finally {
      state.saving = false;
      updateSettings();
      updateComposer();
    }
  }

  function flashHint(text) {
    clearTimeout(state.hintTimer);
    ui.settingsHint.dataset.flash = text;
    updateSettings();
    state.hintTimer = setTimeout(() => {
      delete ui.settingsHint.dataset.flash;
      updateSettings();
    }, 4000);
  }

  function updateSettings() {
    const conv = state.conv;
    if (!conv) return;
    const running = isRunning(conv);
    const dirty = settingsDirty();
    ui.settingsModel.disabled = running || state.saving;
    ui.settingsEffort.disabled = running || state.saving;
    ui.settingsSave.disabled = running || state.saving || !dirty || !ui.settingsModel.value.trim();
    let hint = '';
    if (running) hint = 'Model and effort are locked while a reply is running.';
    else if (dirty) hint = 'Unsaved changes apply to your next message. Save now, or they are saved when you send.';
    else if (ui.settingsHint.dataset.flash) hint = ui.settingsHint.dataset.flash;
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
    onRuntimeChange();
  }

  function onRuntimeChange() {
    const prefs = loadPrefs();
    const runtime = runtimeInfo(ui.runtime.value);
    const efforts = runtime ? [...runtime.efforts] : [];
    const previous = ui.effort.value;
    const wanted = [(prefs.efforts || {})[ui.runtime.value], previous, 'medium', efforts[0]]
      .find((value) => efforts.includes(value));
    fillSelect(ui.effort, efforts, null, wanted);
    ui.model.value = runtime ? ((prefs.models || {})[runtime.name] || '') : '';
    updateComposer();
  }

  // ---------- rendering ----------

  function renderList() {
    const items = [...state.conversations].sort((a, b) =>
      String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id)));
    ui.sessionEmpty.hidden = items.length > 0;
    ui.sessionList.replaceChildren(...items.map((item) => {
      const current = viewing(item.id);
      const running = state.streams.has(item.id) || (current && isRunning(state.conv));
      return el('li', null, el('a', {
        class: 'session-item', testid: 'session-item', href: `#/c/${item.id}`,
        'aria-current': current ? 'page' : null,
      },
      el('span', { class: 'session-top' },
        el('span', { class: 'session-backend', text: backendLabel(item.runtime) }),
        running ? el('span', { class: 'pill', text: 'Running' }) : null,
        el('time', { class: 'session-time', datetime: item.created_at, text: formatTime(item.created_at) })),
      el('span', { class: 'session-settings', text: `${item.model} · ${item.effort} effort` }),
      el('span', { class: 'session-preview', text: item.preview || 'No messages yet' })));
    }));
  }

  function renderMain({ resetSettings = false, scroll = false } = {}) {
    const route = state.route.name;
    const isNew = route === 'home' || route === 'new';
    ui.setup.hidden = !isNew;
    ui.settings.hidden = isNew || !state.conv;
    ui.newChat.setAttribute('aria-pressed', String(route === 'new'));
    if (isNew) {
      ui.title.textContent = 'New chat';
      ui.sub.textContent = 'Choose a backend, model and effort, then send your first message.';
      ui.thread.replaceChildren(el('div', { class: 'empty' },
        el('p', { text: 'Your conversation will appear here.' })));
      updateComposer();
      return;
    }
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
    if (resetSettings || !settingsDirty()) syncSettings(conv);
    renderThread(conv, resetSettings || scroll);
    updateSettings();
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
    if (!exchanges.length) {
      ui.thread.replaceChildren(el('div', { class: 'empty' }, el('p', { text: 'No messages yet. Say hello.' })));
      return;
    }
    ui.thread.replaceChildren(...exchanges.map((exchange) => renderExchange(conv, exchange)));
    if (stick) scrollToBottom();
  }

  function settingsLabel(exchange) {
    const info = exchange.info;
    let model = info ? info.model : null;
    let effort = info ? info.effort : null;
    if (!model && !effort && exchange.live) {
      model = exchange.live.model;
      effort = exchange.live.effort;
    }
    if (model || effort) return [model, effort ? `${effort} effort` : null].filter(Boolean).join(' · ');
    if (info) return 'Not launched';
    return '';
  }

  function message(role, text, extra) {
    return el('div', { class: `message ${role}`, testid: 'message', 'data-role': role, ...extra },
      el('span', { class: 'sr-only', text: role === 'user' ? 'You: ' : 'Reply: ' }),
      text);
  }

  function renderExchange(conv, exchange) {
    const status = exchange.user.status;
    const node = el('article', { class: 'exchange', 'data-turn': exchange.turn ?? 'pending', 'data-status': status });
    const label = settingsLabel(exchange);
    node.append(el('p', { class: 'turn-settings', testid: 'turn-settings', text: label }));
    node.append(message('user', exchange.user.text));
    if (exchange.assistant) {
      node.append(message('assistant', exchange.assistant.text));
    } else if (status === 'running') {
      if (exchange.live) {
        const text = exchange.live.text;
        node.append(message('assistant', text || null, { 'data-stream': '', 'data-empty': text ? null : '' }));
      }
      const started = !exchange.live || exchange.live.turn !== null;
      node.append(el('div', { class: 'running', testid: 'running', role: 'status' },
        el('span', { class: 'dots', 'aria-hidden': 'true' }, el('span'), el('span'), el('span')),
        el('span', { class: 'running-text', text: started ? 'Working on a reply…' : 'Sending…' }),
        started ? el('button', {
          type: 'button', class: 'button subtle',
          onclick: (event) => cancelTurn(conv.id, event.currentTarget),
        }, 'Stop') : null));
    } else if (ENDED[status]) {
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
    stopPoll();
    state.route = route;
    ui.app.dataset.route = route.name;
    if (route.name === 'conv') {
      if (!state.conv || state.conv.id !== route.id) {
        state.conv = null;
        state.base = null;
      }
      if (previous.name !== 'conv' || previous.id !== route.id) hideBanner();
      renderMain({ resetSettings: true });
      loadConversation(route.id, state.token);
    } else {
      state.conv = null;
      state.base = null;
      renderMain();
      if (route.name === 'home') refreshList();
    }
    renderList();
    if (!coarse.matches) {
      if (route.name === 'new' && !ui.model.value.trim()) ui.model.focus();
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
    ui.composer.addEventListener('input', () => {
      autoGrow();
      updateComposer();
    });
    ui.newChat.addEventListener('click', () => {
      if (location.hash === '#/new') onRoute();
      else location.hash = '#/new';
    });
    ui.runtime.addEventListener('change', onRuntimeChange);
    ui.model.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        ui.composer.focus();
      }
    });
    for (const control of [ui.model, ui.effort]) {
      control.addEventListener('input', updateComposer);
      control.addEventListener('change', updateComposer);
    }
    for (const control of [ui.settingsModel, ui.settingsEffort]) {
      const refresh = () => {
        updateSettings();
        updateComposer();
      };
      control.addEventListener('input', refresh);
      control.addEventListener('change', refresh);
    }
    ui.settingsModel.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !ui.settingsSave.disabled) {
        event.preventDefault();
        saveSettings();
      }
    });
    ui.settingsSave.addEventListener('click', () => saveSettings());
    ui.bannerClose.addEventListener('click', hideBanner);
    window.addEventListener('hashchange', onRoute);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      refreshList();
      const route = state.route;
      if (route.name === 'conv' && !state.streams.has(route.id)) loadConversation(route.id, state.token, { quiet: true });
    });
    if (window.visualViewport) window.visualViewport.addEventListener('resize', fitViewport);
    window.addEventListener('resize', fitViewport);
    fitViewport();
  }

  async function start() {
    wire();
    try {
      const body = await api('v1/runtimes');
      state.runtimes = (Array.isArray(body.runtimes) ? body.runtimes : []).map((runtime) => ({
        name: String(runtime.name),
        efforts: Array.isArray(runtime.efforts) ? runtime.efforts.map(String) : [],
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
