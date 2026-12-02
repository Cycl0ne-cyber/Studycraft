/* StudyCraft v2: home, projects, chat, design, content and live preview. */
(function () {
  'use strict';

  // =====================================================================
  // Helpers
  // =====================================================================
  const $ = (s, root) => (root || document).querySelector(s);
  const $$ = (s, root) => Array.from((root || document).querySelectorAll(s));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const arr = (v) => (Array.isArray(v) ? v : []);
  const str = (v) => (v == null ? '' : String(v));
  const uid = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n || 6)), (b) => b.toString(16).padStart(2, '0')).join('');
  const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : String(kid));
    }
    return el;
  }

  let toastTimer;
  function toast(msg, bad) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.toggle('bad', !!bad);
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), bad ? 6000 : 3000);
  }
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
  function merge(base, over) {
    const out = clone(base || {});
    for (const [k, v] of Object.entries(over || {})) {
      if (v === undefined) continue;
      out[k] = isObj(v) && isObj(out[k]) ? merge(out[k], v) : clone(v);
    }
    return out;
  }
  function ago(ms) {
    const s = (Date.now() - ms) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    if (s < 86400 * 7) return Math.round(s / 86400) + ' days ago';
    return new Date(ms).toLocaleDateString();
  }

  /** Tiny safe formatter for chat: **bold**, `code`, "- " lists, line breaks. */
  function md(text) {
    const box = h('div');
    let ul = null;
    str(text).split('\n').forEach((line) => {
      const m = /^\s*(?:[-•*]|\d+[.)])\s+(.*)$/.exec(line);
      if (m) { if (!ul) { ul = h('ul'); box.append(ul); } ul.append(inline(m[1], 'li')); }
      else { ul = null; if (line.trim()) box.append(inline(line, 'p')); }
    });
    return box;
  }
  function inline(s, tag) {
    const el = h(tag);
    s.split(/(\*\*[^*]+\*\*|`[^`]+`)/).forEach((part) => {
      if (/^\*\*[^*]+\*\*$/.test(part)) el.append(h('strong', { text: part.slice(2, -2) }));
      else if (/^`[^`]+`$/.test(part)) el.append(h('code', { text: part.slice(1, -1) }));
      else if (part) el.append(part);
    });
    return el;
  }

  async function api(method, url, body) {
    let res;
    try {
      res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      throw new Error("Can't reach StudyCraft. Is the StudyCraft window still open?");
    }
    let data = {};
    try { data = await res.json(); } catch (e) { /* ignore */ }
    if (!res.ok || data.error) { noticeGate(res.status, data); throw new Error(data.error || 'Something went wrong (' + res.status + ').'); }
    return data;
  }

  async function stream(url, body, onEvent, signal) {
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new Error("Can't reach StudyCraft. Is the StudyCraft window still open?");
    }
    if (!res.ok) {
      let data = {};
      try { data = await res.json(); } catch (e) { /* ignore */ }
      noticeGate(res.status, data);
      const err = new Error(data.error || 'Something went wrong (' + res.status + ').');
      err.limit = !!data.limit;
      throw err;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '', result = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.type === 'error') { const err = new Error(ev.message); err.code = ev.code; throw err; }
        if (ev.type === 'done') result = ev; else onEvent(ev);
      }
    }
    if (!result) throw new Error('The connection ended early. Please try again.');
    return result;
  }

  // =====================================================================
  // Choices
  // =====================================================================
  const EXAMPLES = [
    ['🧪 Biology test', 'I have a Year 9 biology test on photosynthesis next week. Flashcards for the key words, a quiz, and a matching game. Dark and purple please!'],
    ['🇫🇷 French vocab', 'French food and drink vocabulary for beginners, with words read aloud, flashcards and a speed round. Make it fun and colourful.'],
    ['📐 Maths formulas', 'GCSE circle theorems and area/volume formulas with formula practice and a timed practice test. Clean and simple.'],
    ['🏛️ History for my class', 'For my Year 8 class: causes of World War 1 (MAIN). Key notes, a quiz with an answer key for me, and a printable worksheet.'],
    ['🧠 Psychology terms', 'A-level psychology memory topic: key studies and terms, smart review for spaced repetition, and an ask-a-question helper.'],
  ];

  const TOOLS = [
    ['flashcards', '🃏', 'Flashcards', 'vocab'], ['quiz', '❓', 'Quiz', 'questions'], ['test', '⏱️', 'Practice test', 'questions'],
    ['match', '🧩', 'Match up', 'vocab'], ['crossword', '✏️', 'Crossword', 'vocab'], ['type', '⌨️', 'Type it', 'vocab'], ['speed', '⚡', 'Speed round', 'questions'],
    ['formulas', '📐', 'Formulas', 'formulas'], ['notes', '📝', 'Key notes', 'notes'], ['glossary', '🔎', 'Glossary', 'vocab'],
    ['review', '🧠', 'Smart review', 'vocab'], ['helper', '💡', 'Ask (offline helper)', 'notes'], ['print', '🖨️', 'Printable worksheet', 'questions'],
    ['gallery', '🖼️', 'My photos', 'photos'],
  ];
  const TOOL_DESC = {
    flashcards: 'Flip and sort cards', quiz: 'Instant feedback', test: 'Timed exam mode', match: 'Matching game', crossword: 'Made from your key words', type: 'Type the word',
    speed: '60-second challenge', formulas: 'Formula sheet + practice', notes: 'Revision summary', glossary: 'Searchable word list',
    review: 'Spaced repetition', helper: 'Answers from your notes', print: 'With answer key', gallery: 'Your uploaded photos',
  };

  const THEMES = [
    ['Violet night', '#7c3aed', '#22d3ee', '#0b0b1a'], ['Ocean', '#2563eb', '#06b6d4', '#f0f7ff'], ['Forest', '#15803d', '#eab308', '#f3f7ef'],
    ['Sunset', '#ea580c', '#db2777', '#fff7ed'], ['Candy', '#ec4899', '#8b5cf6', '#fdf2f8'], ['Deep space', '#38bdf8', '#f472b6', '#050816'],
    ['Mint', '#0d9488', '#f59e0b', '#effdf9'], ['Paper & ink', '#1f2937', '#b91c1c', '#faf7f0'], ['Neon lime', '#84cc16', '#a855f7', '#0a0f0a'],
  ];

  const OPTIONS = {
    mode: [['light', 'Light'], ['dark', 'Dark'], ['toggle', 'Switch'], ['auto', 'Match device']],
    font: [['modern', 'Modern'], ['rounded', 'Rounded'], ['serif', 'Serif'], ['mono', 'Techy'], ['hand', 'Handwritten'], ['dyslexia', 'Dyslexia-friendly']],
    corners: [['sharp', 'Sharp'], ['soft', 'Soft'], ['rounded', 'Rounded'], ['pill', 'Bubbly']],
    layout: [['tabs', 'Tabs'], ['sidebar', 'Side menu'], ['dashboard', 'Home tiles']],
    vibe: [['calm', 'Calm'], ['balanced', 'Balanced'], ['fun', 'Game-like']],
    motion: [['none', 'None'], ['smooth', 'Smooth'], ['lively', 'Lively']],
    textSize: [['normal', 'Normal'], ['large', 'Large'], ['xl', 'Extra large']],
  };
  const OPTION_LABELS = { mode: 'Light or dark', font: 'Font', corners: 'Corners', layout: 'Layout', vibe: 'Vibe', motion: 'Animation', textSize: 'Text size' };

  const SUGGESTIONS = ['Make it more fun 🎮', 'Add 5 harder questions', 'Add a crossword', 'Explain the trickiest word', 'Make the text bigger', 'Try a different colour scheme'];
  const SYMBOLS = '² ³ ⁿ √ π × ÷ ± ≤ ≥ ≠ ≈ ∞ ° Δ θ α β λ μ σ Σ ∫ → ⇌ ₀ ₁ ₂ ₃ ₙ ⁻¹ ½'.split(' ');

  function defaultConfig() {
    return {
      icon: '📘', tagline: '', welcome: '',
      theme: { primary: '#6d5efc', accent: '#22d3ee', bg: '#f6f5ff' },
      mode: 'toggle', font: 'rounded', corners: 'rounded', layout: 'tabs', vibe: 'balanced', motion: 'smooth', textSize: 'normal',
      tools: ['flashcards', 'quiz', 'test', 'match', 'formulas', 'notes', 'glossary', 'helper'],
      quizLength: 10, testMinutes: 15, confetti: true, sounds: false, speak: false, progress: true, showPhotos: false,
      teacher: { answerKey: false, studentName: false, instructions: '' },
    };
  }

  /** Keep config values valid whatever the AI (or an old project) sends. */
  function cleanConfig(c) {
    const d = defaultConfig();
    const out = merge(d, c || {});
    const hex = (v, f) => (/^#[0-9a-f]{6}$/i.test(str(v).trim()) ? str(v).trim() : f);
    out.theme = { primary: hex(out.theme.primary, d.theme.primary), accent: hex(out.theme.accent, d.theme.accent), bg: hex(out.theme.bg, d.theme.bg) };
    for (const k of Object.keys(OPTIONS)) if (!OPTIONS[k].some((o) => o[0] === out[k])) out[k] = d[k];
    out.tools = arr(out.tools).filter((t, i, a) => TOOLS.some((x) => x[0] === t) && a.indexOf(t) === i);
    out.quizLength = Math.min(100, Math.max(3, Math.round(Number(out.quizLength)) || 10));
    out.testMinutes = Math.min(180, Math.max(1, Math.round(Number(out.testMinutes)) || 15));
    for (const k of ['confetti', 'sounds', 'speak', 'progress', 'showPhotos']) out[k] = !!out[k];
    out.teacher = { answerKey: !!out.teacher.answerKey, studentName: !!out.teacher.studentName, instructions: str(out.teacher.instructions) };
    for (const k of ['icon', 'tagline', 'welcome']) out[k] = str(out[k]);
    out.icon = out.icon.trim() || '📘';
    delete out.title;
    return out;
  }

  // =====================================================================
  // AI status
  // =====================================================================
  let status = { ok: false, models: [] };
  async function checkStatus() {
    try { status = await (await fetch('/api/status')).json(); } catch (e) { status = { ok: false, reason: 'offline' }; }
    $$('[data-ai-pill]').forEach((pill) => {
      pill.className = 'ai-pill';
      if (status.ok && status.mock) { pill.classList.add('mock'); pill.textContent = 'Pretend AI (test mode)'; }
      else if (status.ok) { pill.classList.add('ok'); pill.textContent = 'AI ready · ' + status.model; pill.title = 'Using ' + status.model; }
      else { pill.classList.add('bad'); pill.textContent = status.reason === 'nokey' ? 'No API key' : 'AI not connected'; }
    });
    const banner = $('[data-key-banner]');
    banner.hidden = status.ok;
    banner.textContent = '';
    if (status.reason === 'nokey') {
      banner.append('🔑 Almost there! In the StudyCraft folder, open ', h('code', { text: 'gemini-key.txt' }), ', paste your key after ',
        h('code', { text: 'GEMINI_API_KEY=' }), ', save it, then refresh this page.');
    } else if (status.reason === 'offline') {
      banner.append("Can't reach StudyCraft. Double-click start.command in the StudyCraft folder, then refresh this page.");
    } else if (!status.ok) {
      banner.append('⚠️ ' + (status.message || 'The AI could not be reached.'));
    }
    if (P) renderDesign();
  }

  // =====================================================================
  // Photos & files (shared by both composers)
  // =====================================================================
  function readAsBase64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = () => reject(new Error('Could not read ' + file.name));
      r.readAsDataURL(file);
    });
  }
  async function shrinkImage(file, maxSide, quality) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale), ht = Math.round(bmp.height * scale);
    const c = document.createElement('canvas');
    c.width = w; c.height = ht;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, ht);
    ctx.drawImage(bmp, 0, 0, w, ht);
    if (bmp.close) bmp.close();
    return c.toDataURL('image/jpeg', quality).split(',')[1];
  }
  async function prepareFile(file) {
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const isImg = file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name);
    if (!isPdf && !isImg) throw new Error(file.name + " isn't a photo or PDF.");
    if (isPdf) {
      if (file.size > 18 * 1024 * 1024) throw new Error(file.name + ' is over 18 MB. Try a smaller PDF.');
      return { name: file.name, mime: 'application/pdf', data: await readAsBase64(file), siteOk: false };
    }
    try {
      const data = await shrinkImage(file, 2000, 0.86);
      return { name: file.name, mime: 'image/jpeg', data, thumb: 'data:image/jpeg;base64,' + data, siteOk: true };
    } catch (e) {
      if (file.size > 15 * 1024 * 1024) throw new Error(file.name + ' is too big. Try a smaller photo.');
      return { name: file.name, mime: /heif/i.test(file.name) ? 'image/heif' : 'image/heic', data: await readAsBase64(file), siteOk: false };
    }
  }
  async function uploadFiles(list) {
    const out = [];
    for (const f of list) {
      const res = await api('POST', '/api/projects/' + P.id + '/files', { mime: f.mime, data: f.data });
      const rec = { id: res.id, name: f.name, mime: f.mime, siteOk: f.siteOk, caption: '' };
      if (res.url) { P._fileUrls = P._fileUrls || {}; P._fileUrls[res.id] = res.url; }
      P.files.push(rec);
      out.push(rec);
    }
    return out;
  }

  /** Wires up a composer: auto-growing text box, Enter to send, attach/drop/paste files. */
  function makeComposer(form, onSend) {
    const text = $('textarea', form), row = $('[data-attach-row]', form), input = $('[data-file-input]', form);
    const files = [];
    const grow = () => { text.style.height = 'auto'; text.style.height = Math.min(text.scrollHeight, 220) + 'px'; };
    text.addEventListener('input', grow);
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
    form.addEventListener('submit', (e) => { e.preventDefault(); onSend(); });
    input.addEventListener('change', () => { add(input.files); input.value = ''; });
    form.addEventListener('dragover', (e) => { e.preventDefault(); form.classList.add('dragging'); });
    form.addEventListener('dragleave', (e) => { if (!form.contains(e.relatedTarget)) form.classList.remove('dragging'); });
    form.addEventListener('drop', (e) => { e.preventDefault(); form.classList.remove('dragging'); add(e.dataTransfer.files); });
    text.addEventListener('paste', (e) => {
      const fl = Array.from((e.clipboardData && e.clipboardData.files) || []).filter((f) => f.type.startsWith('image/'));
      if (fl.length) { e.preventDefault(); add(fl); }
    });
    async function add(list) {
      for (const file of Array.from(list || [])) {
        if (files.length >= 20) { toast('Up to 20 files at a time, please.', true); break; }
        const item = { name: file.name, busy: true };
        files.push(item); draw();
        try { Object.assign(item, await prepareFile(file), { busy: false }); }
        catch (e) { files.splice(files.indexOf(item), 1); toast(e.message, true); }
        draw();
      }
    }
    function draw() {
      row.textContent = '';
      files.forEach((f) => {
        const el = h('div', { class: 'att', title: f.name }, f.thumb ? null : (f.mime === 'application/pdf' ? '📄' : '🖼️'),
          f.thumb ? null : h('span', { class: 'name', text: f.name }),
          h('button', { class: 'x', type: 'button', 'aria-label': 'Remove ' + f.name, text: '✕', onclick: () => { files.splice(files.indexOf(f), 1); draw(); } }),
          f.busy ? h('div', { class: 'busy' }, h('div', { class: 'spinner' })) : null);
        if (f.thumb) el.style.backgroundImage = 'url(' + f.thumb + ')';
        row.append(el);
      });
    }
    return {
      get text() { return text.value; },
      set text(v) { text.value = v; grow(); },
      files,
      busy: () => files.some((f) => f.busy),
      clear() { text.value = ''; files.length = 0; draw(); grow(); },
      focus() { text.focus(); },
      add,
    };
  }

  // =====================================================================
  // Content helpers
  // =====================================================================
  function emptyContent() { return { warnings: [], notes: [], vocab: [], formulas: [], questions: [] }; }
  function normQuestion(q) {
    q = q || {};
    let type = ['multiple_choice', 'true_false', 'short_answer'].includes(q.type) ? q.type : 'short_answer';
    let choices = arr(q.choices).map(str).filter((c) => c.trim());
    let answer = str(q.answer).trim();
    let unsure = !!q.unsure;
    if (type === 'true_false') { choices = ['True', 'False']; answer = /^(t|true|yes)$/i.test(answer) ? 'True' : 'False'; }
    if (type === 'multiple_choice') {
      if (choices.length < 2) type = 'short_answer';
      else if (!choices.includes(answer)) {
        const m = choices.find((c) => c.trim().toLowerCase() === answer.toLowerCase());
        if (m) answer = m; else unsure = true;
      }
    }
    if (type === 'short_answer') choices = [];
    return { type, question: str(q.question), choices, answer, explanation: str(q.explanation), unsure };
  }
  const NORM = {
    notes: (n) => ({ heading: str(n.heading), text: str(n.text), unsure: !!n.unsure }),
    vocab: (v) => ({ term: str(v.term), definition: str(v.definition), example: str(v.example), unsure: !!v.unsure }),
    formulas: (f) => ({ name: str(f.name), formula: str(f.formula), meaning: str(f.meaning), unsure: !!f.unsure }),
    questions: normQuestion,
  };
  function normContent(r) {
    r = r || {};
    const c = { warnings: arr(r.warnings).map(str).filter(Boolean) };
    for (const k of Object.keys(NORM)) c[k] = arr(r[k]).filter(isObj).map(NORM[k]);
    return c;
  }
  function unsureCount() {
    if (!P || !P.content) return 0;
    return ['notes', 'vocab', 'formulas', 'questions'].reduce((n, k) => n + P.content[k].filter((x) => x.unsure).length, 0);
  }

  // =====================================================================
  // Project state + saving
  // =====================================================================
  let P = null;           // the open project
  let busy = false;       // an AI call is running
  let abortCtl = null;
  let live = null;        // the AI message being written right now

  function newProject(text, audience) {
    return {
      id: uid(6), title: 'New study site', created: Date.now(), updated: Date.now(),
      brief: { audience, subject: '', topic: '', level: '', language: 'English', description: text },
      files: [], content: null, config: defaultConfig(), customCss: '', plugins: {}, chat: [],
    };
  }

  let saving = Promise.resolve();
  const save = debounce(() => {
    if (!P) return;
    const snap = clone(P);
    // keep undo snapshots only for the latest changes, so the file stays small
    let kept = 0;
    for (let i = snap.chat.length - 1; i >= 0; i--) {
      if (snap.chat[i].before) { kept++; if (kept > 12) delete snap.chat[i].before; }
    }
    $('#saveState').textContent = 'Saving…';
    saving = api('PUT', '/api/projects/' + P.id, snap)
      .then(() => { $('#saveState').textContent = 'Saved'; })
      .catch(() => { $('#saveState').textContent = '⚠ Not saved'; });
  }, 700);

  function changed(opts) {
    save();
    if (!opts || opts.preview !== false) schedulePreview();
    refreshBits();
  }
  function refreshBits() {
    $('#downloadBtn').disabled = !P.content;
    const n = unsureCount();
    $('#unsureBadge').hidden = !n;
    $('#unsureBadge').textContent = '⚠ ' + n;
    $('#wsIcon').textContent = P.config.icon || '📘';
  }

  // =====================================================================
  // HOME
  // =====================================================================
  let homeComposer;
  let audience = 'student';
  try { audience = localStorage.getItem('studycraft-audience') || 'student'; } catch (e) { /* ignore */ }

  function initHome() {
    homeComposer = makeComposer($('#homeComposer'), createProject);
    const seg = $('#audienceSeg');
    const drawSeg = () => $$('button', seg).forEach((b) => { b.classList.toggle('on', b.dataset.v === audience); b.setAttribute('aria-checked', b.dataset.v === audience); });
    $$('button', seg).forEach((b) => b.addEventListener('click', () => { audience = b.dataset.v; try { localStorage.setItem('studycraft-audience', audience); } catch (e) { /* ignore */ } drawSeg(); }));
    drawSeg();
    const ex = $('#examples');
    EXAMPLES.forEach(([label, text]) => ex.append(h('button', { class: 'chip', type: 'button', text: label, onclick: () => {
      homeComposer.text = text;
      if (/class/i.test(label)) { audience = 'teacher'; drawSeg(); }
      homeComposer.focus();
    } })));
  }

  async function renderProjects() {
    let list = [];
    try { list = (await api('GET', '/api/projects')).projects; } catch (e) { /* offline: shown by status */ }
    const grid = $('#projectGrid');
    grid.textContent = '';
    $('#projectsSection').hidden = !list.length;
    $('#projectCount').textContent = list.length ? list.length + (list.length === 1 ? ' site' : ' sites') : '';
    list.forEach((p) => {
      const counts = [p.counts.vocab && p.counts.vocab + ' words', p.counts.questions && p.counts.questions + ' questions'].filter(Boolean).join(' · ');
      const card = h('div', { class: 'project-card', role: 'button', tabindex: '0', 'aria-label': 'Open ' + p.title, onclick: () => openProject(p.id),
        onkeydown: (e) => { if (e.key === 'Enter') openProject(p.id); } },
        h('div', { class: 'pc-art', style: 'background:linear-gradient(135deg,' + p.primary + ',' + p.accent + ')' }, h('span', { class: 'pc-icon', text: p.icon })),
        h('div', { class: 'pc-body' }, h('span', { class: 'pc-title', text: p.title }),
          h('span', { class: 'pc-meta', text: [p.subject, p.topic].filter(Boolean).join(' · ') || 'Study site' }),
          h('span', { class: 'pc-meta', text: (counts ? counts + ' · ' : '') + 'edited ' + ago(p.updated) })),
        h('button', { class: 'pc-del', type: 'button', title: 'Delete', 'aria-label': 'Delete ' + p.title, text: '🗑', onclick: async (e) => {
          e.stopPropagation();
          if (!confirm('Delete "' + p.title + '"? This removes it from StudyCraft for good (download it first if you want to keep it).')) return;
          await api('DELETE', '/api/projects/' + p.id).catch(() => null);
          renderProjects();
        } }));
      grid.append(card);
    });
  }

  async function createProject() {
    const text = homeComposer.text.trim();
    if (!text && !homeComposer.files.length) { toast('Describe what you\'re studying, or add a photo of your notes.', true); homeComposer.focus(); return; }
    if (homeComposer.busy()) { toast('Still preparing your photos, one moment…'); return; }
    if (!status.ok) { toast('The AI isn\'t connected yet. See the message at the top.', true); return; }
    const btn = $('#createBtn');
    btn.disabled = true;
    try {
      P = newProject(text, audience);
      await api('PUT', '/api/projects/' + P.id, P);
      const uploaded = await uploadFiles(homeComposer.files.slice());
      P.chat.push({ id: uid(4), role: 'user', text: text || 'Make a study site from my photos.', files: uploaded.map((f) => f.id) });
      homeComposer.clear();
      showWorkspace();
      await save();
      runExtract(text || 'Make a study site from these photos.', uploaded.map((f) => f.id));
    } catch (e) {
      toast(e.message, true);
    }
    btn.disabled = false;
  }

  // =====================================================================
  // WORKSPACE
  // =====================================================================
  let chatComposer;

  async function openProject(id) {
    try {
      P = await api('GET', '/api/projects/' + id);
    } catch (e) { toast(e.message, true); location.hash = ''; return; }
    P.config = cleanConfig(P.config);
    P.files = arr(P.files); P.chat = arr(P.chat); P.plugins = isObj(P.plugins) ? P.plugins : {};
    if (P.content) P.content = normContent(P.content);
    showWorkspace();
  }

  function showWorkspace() {
    $('#home').hidden = true;
    $('#gate').hidden = true;
    $('#admin').hidden = true;
    $('#workspace').hidden = false;
    if (location.hash !== '#/p/' + P.id) history.pushState(null, '', '#/p/' + P.id);
    document.title = P.title + ' · StudyCraft';
    $('#wsTitle').value = P.title;
    $('#saveState').textContent = '';
    lastRoute = '';
    setLeft('chat'); setRight('preview'); setMobile('chat');
    renderChat(); renderDesign(); renderContent();
    refreshBits();
    renderPreviewNow();
    setTimeout(() => chatComposer.focus(), 50);
  }

  function showHome() {
    if (abortCtl) abortCtl.abort();
    P = null;
    $('#workspace').hidden = true;
    $('#gate').hidden = true;
    $('#admin').hidden = true;
    $('#home').hidden = false;
    document.title = 'StudyCraft';
    $('#frameHolder').textContent = '';
    renderProjects();
  }

  function setLeft(which) {
    $$('.left-col .col-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.left === which));
    $('[data-panel-id=chat]').hidden = which !== 'chat';
    $('[data-panel-id=design]').hidden = which !== 'design';
  }
  function setRight(which) {
    $$('.right-col .col-tabs button[data-right]').forEach((b) => b.classList.toggle('on', b.dataset.right === which));
    $('[data-panel-id=preview]').hidden = which !== 'preview';
    $('[data-panel-id=content]').hidden = which !== 'content';
    $('#deviceSeg').hidden = which !== 'preview';
    $('#reloadPreview').hidden = which !== 'preview';
    $('#fullBtn').hidden = which !== 'preview';
  }
  function setMobile(which) {
    $('#wsGrid').dataset.show = which;
    $$('#mobileTabs button').forEach((b) => b.classList.toggle('on', b.dataset.panel === which));
    if (which === 'chat' || which === 'design') setLeft(which);
    else setRight(which);
  }
  function openTarget(t) {
    if (!t) return;
    const [where, tab] = t.split(':');
    if (where === 'content') { if (tab) contentTab = tab; renderContent(); setRight('content'); if (innerWidth <= 900) setMobile('content'); }
    if (where === 'design') { setLeft('design'); if (innerWidth <= 900) setMobile('design'); }
    if (where === 'preview') { setRight('preview'); if (innerWidth <= 900) setMobile('preview'); }
  }

  function initWorkspace() {
    chatComposer = makeComposer($('#chatComposer'), () => sendChat());
    $('#backHome').addEventListener('click', () => { history.pushState(null, '', '#'); showHome(); });
    $('#wsTitle').addEventListener('input', (e) => { P.title = e.target.value || 'Study site'; document.title = P.title + ' · StudyCraft'; changed(); });
    $$('.left-col .col-tabs button').forEach((b) => b.addEventListener('click', () => setLeft(b.dataset.left)));
    $$('.right-col .col-tabs button[data-right]').forEach((b) => b.addEventListener('click', () => { if (b.dataset.right === 'content') renderContent(); setRight(b.dataset.right); }));
    $$('#mobileTabs button').forEach((b) => b.addEventListener('click', () => { if (b.dataset.panel === 'content') renderContent(); setMobile(b.dataset.panel); }));
    $$('#deviceSeg button').forEach((b) => b.addEventListener('click', () => {
      $$('#deviceSeg button').forEach((x) => x.classList.toggle('on', x === b));
      $('#frameHolder').className = 'frame-holder ' + b.dataset.device;
    }));
    $('#reloadPreview').addEventListener('click', () => { lastRoute = ''; renderPreviewNow(); });
    $('#fullBtn').addEventListener('click', () => setFull(true));
    $('#exitFull').addEventListener('click', () => setFull(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setFull(false); });
    $('#downloadBtn').addEventListener('click', downloadZip);
    $('#fixBtn').addEventListener('click', () => sendChat('Something in the site shows an error. Please fix it.', lastError));
    const sug = $('#suggestChips');
    SUGGESTIONS.forEach((s) => sug.append(h('button', { class: 'chip', type: 'button', text: s, onclick: () => sendChat(s.replace(/ [^\w\s]+$/u, '')) })));
    window.addEventListener('message', onFrameMessage);
    window.addEventListener('popstate', route);
  }
  function setFull(on) { $('#stage').classList.toggle('fullscreen', on); $('#exitFull').hidden = !on; }

  // ---------------------------------------------------------------- chat
  function renderChat() {
    const log = $('#chatLog');
    log.textContent = '';
    if (!P.chat.length) log.append(h('div', { class: 'welcome-card' }, h('strong', { text: 'Chat with StudyCraft' }), 'Ask questions about your topic, or ask for any change to your site.'));
    lastUndoable = -1;
    P.chat.forEach((m, i) => { if (m.before && !m.undone) lastUndoable = i; });
    P.chat.forEach((m, i) => log.append(messageEl(m, i)));
    if (live) log.append(liveEl());
    $('#suggestChips').hidden = !P.content || busy;
    log.scrollTop = log.scrollHeight;
  }
  let lastUndoable = -1;
  function messageEl(m, i) {
    if (m.role === 'user') {
      return h('div', { class: 'msg user' }, h('div', null,
        m.files && m.files.length ? h('div', { class: 'msg-files' }, m.files.map((fid) => {
          const f = P.files.find((x) => x.id === fid);
          return f && f.siteOk ? h('img', { src: fileUrl(fid), alt: f.name }) : h('span', { text: '📄' });
        })) : null,
        m.text ? h('div', { class: 'bubble' }, md(m.text)) : null));
    }
    if (m.role === 'sys') return h('div', { class: 'msg sys', text: m.text });
    const isErr = m.role === 'err';
    return h('div', { class: 'msg ai' + (isErr ? ' err' : '') }, h('span', { class: 'avatar', text: isErr ? '!' : '✦' }),
      h('div', { class: 'bubble' }, md(m.text),
        isErr && m.retry ? h('button', { class: 'btn small retry-btn', type: 'button', text: '↻ Try again', disabled: busy, onclick: () => retry(i) }) : null,
        m.changes && m.changes.length ? h('div', { class: 'changes' },
          m.changes.map((c) => h('button', { class: 'change-chip', type: 'button', text: c.label, onclick: () => openTarget(c.target) })),
          m.undone ? h('span', { class: 'undone', text: 'Undone' }) : m.before && i === lastUndoable ? h('button', { class: 'undo-btn', type: 'button', text: '↶ Undo', disabled: busy, onclick: () => undo(i) }) : null) : null));
  }
  function liveEl() {
    return h('div', { class: 'msg ai', id: 'liveMsg' }, h('span', { class: 'avatar', text: '✦' }),
      h('div', { class: 'bubble' }, live.text ? md(live.text) : null,
        h('div', { class: 'msg-status' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), h('span', { text: live.status || 'Thinking…' }))));
  }
  function updateLive() {
    const old = $('#liveMsg');
    const log = $('#chatLog');
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    if (old) old.replaceWith(liveEl()); else log.append(liveEl());
    if (atBottom) log.scrollTop = log.scrollHeight;
  }
  function onAIEvent(ev) {
    if (!live) return;
    if (ev.type === 'start') live.status = 'Thinking…';
    if (ev.type === 'thought') live.status = ev.text;
    if (ev.type === 'status') live.status = ev.text;
    if (ev.type === 'reply') { live.text = ev.text; live.status = 'Writing…'; }
    updateLive();
    if (!P.content) $('#stageSub').textContent = live.status;
  }
  function setBusy(on) {
    busy = on;
    $('#sendBtn').disabled = on;
    $('#suggestChips').hidden = on || !P || !P.content;
    $$('.retry-btn, .undo-btn').forEach((b) => { b.disabled = on; });
    $$('[data-ai-btn]').forEach((b) => { b.disabled = on; });
  }

  function history10() {
    return P.chat.filter((m) => (m.role === 'user' || m.role === 'ai') && m.text).slice(-11, -1).map((m) => ({ role: m.role, text: m.text }));
  }

  async function sendChat(preset, siteError) {
    if (busy) return;
    const text = (preset != null ? preset : chatComposer.text).trim();
    const pending = preset != null ? [] : chatComposer.files.slice();
    if (!text && !pending.length) return;
    if (chatComposer.busy()) { toast('Still preparing your photos, one moment…'); return; }
    if (!status.ok) { toast('The AI isn\'t connected yet.', true); return; }
    let uploaded = [];
    try { uploaded = await uploadFiles(pending); } catch (e) { toast(e.message, true); return; }
    if (preset == null) chatComposer.clear();
    const fids = uploaded.map((f) => f.id);
    P.chat.push({ id: uid(4), role: 'user', text: text || 'Here are more photos. Please add their content.', files: fids });
    save();
    if (!P.content) return runExtract([P.brief.description, text].filter(Boolean).join('\n'), P.files.map((f) => f.id));
    runChat(text || 'Here are more photos. Please add their content to the site.', fids, siteError);
  }

  async function runExtract(message, fids) {
    setBusy(true);
    live = { text: '', status: 'Reading your request…' };
    renderChat();
    showStageEmpty(true, 'Building your study site…', fids.length ? 'Reading your photos' : 'Reading your request');
    abortCtl = new AbortController();
    try {
      const res = await stream('/api/extract', {
        projectId: P.id, brief: P.brief, message, fileIds: fids, fileNames: Object.fromEntries(P.files.map((f) => [f.id, f.name])),
        questionCount: 15, model: modelChoice(),
      }, onAIEvent, abortCtl.signal);
      gotUsage(res.usage);
      const r = res.result || {};
      P.content = normContent(r);
      P.title = str(r.title).trim() || P.title;
      for (const k of ['subject', 'topic', 'level']) if (r[k]) P.brief[k] = str(r[k]);
      const d = r.design || {};
      P.config = cleanConfig(merge(defaultConfig(), {
        icon: d.icon, tagline: d.tagline, welcome: d.welcome, theme: { primary: d.primary, accent: d.accent, bg: d.bg },
        mode: d.mode, font: d.font, corners: d.corners, layout: d.layout, vibe: d.vibe, motion: d.motion, textSize: d.textSize,
        tools: arr(d.tools).length ? d.tools : undefined, speak: d.speak, sounds: d.sounds, confetti: d.confetti,
        quizLength: d.quizLength, testMinutes: d.testMinutes,
        teacher: P.brief.audience === 'teacher' ? { answerKey: true, studentName: true } : undefined,
      }));
      const c = P.content;
      const changes = [];
      if (c.vocab.length) changes.push({ label: '📘 ' + c.vocab.length + ' words', target: 'content:vocab' });
      if (c.questions.length) changes.push({ label: '❓ ' + c.questions.length + ' questions', target: 'content:questions' });
      if (c.formulas.length) changes.push({ label: '📐 ' + c.formulas.length + ' formulas', target: 'content:formulas' });
      if (c.notes.length) changes.push({ label: '📝 ' + c.notes.length + ' notes', target: 'content:notes' });
      const n = unsureCount();
      if (n) changes.push({ label: '⚠ ' + n + ' to check', target: 'content:' + (['vocab', 'questions', 'formulas', 'notes'].find((k) => c[k].some((x) => x.unsure)) || 'vocab') });
      changes.push({ label: '🎨 Design', target: 'design' });
      P.chat.push({ id: uid(4), role: 'ai', text: str(r.reply) || 'Your study site is ready! Try it out, then tell me what to change.', changes });
      $('#wsTitle').value = P.title;
      document.title = P.title + ' · StudyCraft';
      live = null;
      renderChat(); renderDesign(); renderContent();
      changed({ preview: false });
      renderPreviewNow();
    } catch (e) {
      live = null;
      if (e.name === 'AbortError') { setBusy(false); return; }
      P.chat.push({ id: uid(4), role: 'err', text: e.message, retry: e.limit ? null : { kind: 'extract', message, fids } });
      renderChat();
      showStageEmpty(false, 'No site yet', 'Something went wrong. Check the chat and try again.');
      save();
    }
    setBusy(false);
    renderChat();
  }

  async function runChat(message, fids, siteError) {
    setBusy(true);
    live = { text: '', status: 'Thinking…' };
    renderChat();
    abortCtl = new AbortController();
    try {
      const res = await stream('/api/chat', {
        projectId: P.id, brief: P.brief, content: P.content, config: Object.assign({ title: P.title }, P.config),
        customCss: P.customCss, plugins: P.plugins, history: history10(), message, fileIds: fids,
        fileNames: Object.fromEntries(P.files.map((f) => [f.id, f.name])), siteError: siteError || '', model: modelChoice(),
      }, onAIEvent, abortCtl.signal);
      gotUsage(res.usage);
      const before = snapshot();
      const changes = applyActions(arr(res.actions));
      const msg = { id: uid(4), role: 'ai', text: str(res.reply) || (changes.length ? 'Done!' : '…'), changes };
      if (changes.length) msg.before = before;
      P.chat.push(msg);
      live = null;
      renderChat();
      if (changes.length) { renderDesign(); renderContent(); changed(); } else save();
    } catch (e) {
      live = null;
      if (e.name !== 'AbortError') {
        P.chat.push({ id: uid(4), role: 'err', text: e.message, retry: e.limit ? null : { kind: 'chat', message, fids, siteError } });
        save();
      }
    }
    setBusy(false);
    renderChat();
  }

  function retry(i) {
    const m = P.chat[i];
    if (!m || !m.retry || busy) return;
    P.chat.splice(i, 1);
    if (m.retry.kind === 'extract') runExtract(m.retry.message, m.retry.fids || []);
    else runChat(m.retry.message, m.retry.fids || [], m.retry.siteError);
  }

  function snapshot() { return clone({ title: P.title, content: P.content, config: P.config, customCss: P.customCss, plugins: P.plugins }); }
  function undo(i) {
    const m = P.chat[i];
    if (!m || !m.before || busy) return;
    Object.assign(P, clone(m.before));
    P.config = cleanConfig(P.config);
    m.undone = true;
    delete m.before;
    $('#wsTitle').value = P.title;
    renderChat(); renderDesign(); renderContent(); changed();
    toast('Undone.');
  }

  /** Apply the AI's changes. Returns chips describing what changed. */
  function applyActions(actions) {
    const out = [];
    const SECTION = { vocab: ['word', 'words'], questions: ['question', 'questions'], formulas: ['formula', 'formulas'], notes: ['note', 'notes'] };
    const lbl = (n, s) => n + ' ' + SECTION[s][n === 1 ? 0 : 1];
    for (const a of actions) {
      try {
        const sec = a.section;
        if (a.type === 'config' && isObj(a.set)) {
          const set = clone(a.set);
          if (typeof set.title === 'string' && set.title.trim()) { P.title = set.title.trim(); $('#wsTitle').value = P.title; }
          delete set.title;
          if (set.theme && !isObj(set.theme)) delete set.theme;
          P.config = cleanConfig(merge(P.config, set));
          const keys = Object.keys(a.set);
          const what = keys.includes('theme') ? '🎨 New colours' : keys.includes('tools') ? '🧰 Tools changed' : '🎨 Design updated';
          out.push({ label: what, target: 'design' });
        } else if (a.type === 'add' && SECTION[sec]) {
          const items = arr(a.items).filter(isObj).map(NORM[sec]);
          P.content[sec].push(...items);
          if (items.length) out.push({ label: '➕ ' + lbl(items.length, sec), target: 'content:' + sec });
        } else if (a.type === 'edit' && SECTION[sec] && P.content[sec][Number(a.index)] && isObj(a.set)) {
          const idx = Number(a.index);
          P.content[sec][idx] = NORM[sec](Object.assign({}, P.content[sec][idx], a.set, { unsure: false }));
          out.push({ label: '✏️ Edited ' + SECTION[sec][0] + ' ' + (idx + 1), target: 'content:' + sec });
        } else if (a.type === 'remove' && SECTION[sec]) {
          const idx = new Set(arr(a.indexes).map(Number));
          const before = P.content[sec].length;
          P.content[sec] = P.content[sec].filter((_, i) => !idx.has(i));
          const n = before - P.content[sec].length;
          if (n) out.push({ label: '➖ Removed ' + lbl(n, sec), target: 'content:' + sec });
        } else if (a.type === 'replace_content' && isObj(a.content)) {
          const keep = P.content.warnings;
          P.content = normContent(Object.assign({}, P.content, a.content));
          P.content.warnings = keep;
          out.push({ label: '📝 Content rewritten', target: 'content' });
        } else if (a.type === 'css' && typeof a.css === 'string') {
          P.customCss = a.css;
          out.push({ label: '✨ Custom style', target: 'preview' });
        } else if (a.type === 'plugin' && a.id && typeof a.code === 'string') {
          const id = str(a.id).replace(/[^a-z0-9-]/gi, '-').toLowerCase();
          const isNew = !(id in P.plugins);
          P.plugins[id] = a.code;
          out.push({ label: (isNew ? '🧩 New: ' : '🧩 Updated: ') + id.replace(/-/g, ' '), target: 'preview' });
        } else if (a.type === 'remove_plugin' && a.id in P.plugins) {
          delete P.plugins[a.id];
          out.push({ label: '🧩 Removed ' + str(a.id).replace(/-/g, ' '), target: 'preview' });
        }
      } catch (e) { console.warn('Skipped a change', a, e); }
    }
    return out;
  }

  function modelChoice() { try { return localStorage.getItem('studycraft-model') || ''; } catch (e) { return ''; } }

  // ---------------------------------------------------------------- design panel
  function renderDesign() {
    if (!P) return;
    const box = $('#designPanel');
    const scroll = box.scrollTop;
    box.textContent = '';
    const c = P.config;
    const set = (fn) => { fn(); P.config = cleanConfig(P.config); changed(); renderDesign(); };
    const field = (label, input) => h('label', { class: 'field' }, h('span', { text: label }), input);
    const textIn = (val, oninput, attrs) => { const i = h('input', Object.assign({ type: 'text', value: val }, attrs || {})); i.addEventListener('input', () => { oninput(i.value); changed(); }); return i; };
    const toggle = (label, on, flip) => h('div', { class: 'toggle-row' + (on ? ' on' : ''), role: 'switch', tabindex: '0', 'aria-checked': on ? 'true' : 'false',
      onclick: () => set(flip), onkeydown: (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); set(flip); } } }, h('span', { text: label }), h('span', { class: 'switch' }));

    if (!P.content) {
      box.append(h('div', { class: 'welcome-card' }, h('strong', { text: 'Design options appear here' }), 'once your study site is built.'));
      return;
    }

    // Home page
    const welcome = h('textarea', { rows: 2, value: c.welcome, placeholder: 'A friendly line for the home page' });
    welcome.addEventListener('input', () => { c.welcome = welcome.value; changed(); });
    box.append(h('div', { class: 'd-section' }, h('h3', { text: '🏠 Home page' }),
      h('div', { class: 'grid-2' }, field('Icon (emoji)', textIn(c.icon, (v) => { c.icon = v || '📘'; }, { maxlength: 4 })),
        field('Tagline', textIn(c.tagline, (v) => { c.tagline = v; }, { placeholder: 'e.g. Ace your test' }))),
      field('Welcome message', welcome)));

    // Tools
    const content = P.content;
    const photos = P.files.filter((f) => f.siteOk).length;
    const tools = h('div', { class: 'tool-list' }, TOOLS.map(([id, ico, name, needs]) => {
      const on = c.tools.includes(id);
      const have = needs === 'photos' ? photos : needs === 'notes' ? content.notes.length + content.vocab.length : content[needs].length;
      return h('button', { class: 'tool-row' + (on ? ' on' : ' off'), type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false',
        onclick: () => set(() => { c.tools = on ? c.tools.filter((x) => x !== id) : c.tools.concat(id); if (id === 'gallery' && !on) c.showPhotos = true; }) },
        h('span', { class: 'ti', text: ico }),
        h('span', { class: 'tn' }, h('strong', { text: name }), h('small', { text: have ? TOOL_DESC[id] : (needs === 'photos' ? 'Add photos in the chat first' : 'Needs ' + needs + ' (none yet)') })),
        h('span', { class: 'switch' }));
    }), Object.keys(P.plugins).map((id) => h('div', { class: 'tool-row custom on' }, h('span', { class: 'ti', text: '🧩' }),
      h('span', { class: 'tn' }, h('strong', { text: id.replace(/-/g, ' ') }), h('small', { text: 'Made for you by the AI' })),
      h('button', { class: 'del-btn', type: 'button', title: 'Remove', 'aria-label': 'Remove ' + id, text: '🗑', onclick: () => {
        if (!confirm('Remove the "' + id.replace(/-/g, ' ') + '" tool?')) return;
        delete P.plugins[id]; changed(); renderDesign();
      } }))));
    box.append(h('div', { class: 'd-section' }, h('h3', null, '🧰 Study tools ', h('small', { text: 'tap to turn on or off' })), tools));

    // Colours
    const themes = h('div', { class: 'themes' }, THEMES.map(([name, p, a, bg]) => {
      const on = c.theme.primary === p && c.theme.accent === a && c.theme.bg === bg;
      return h('button', { class: 'theme' + (on ? ' on' : ''), type: 'button', 'aria-pressed': on ? 'true' : 'false', onclick: () => set(() => {
        c.theme = { primary: p, accent: a, bg };
        const dark = parseInt(bg.slice(1, 3), 16) < 60;
        if (dark && c.mode === 'light') c.mode = 'toggle';
        if (!dark && c.mode === 'dark') c.mode = 'toggle';
      }) }, h('span', { class: 'sw' }, h('span', { style: 'background:' + bg }), h('span', { style: 'background:' + p }), h('span', { style: 'background:' + a })), name);
    }));
    const pick = (label, key) => {
      const i = h('input', { type: 'color', value: c.theme[key], 'aria-label': label });
      i.addEventListener('input', () => { c.theme[key] = i.value; changed(); });
      i.addEventListener('change', () => renderDesign());
      return field(label, i);
    };
    box.append(h('div', { class: 'd-section' }, h('h3', { text: '🎨 Colours' }), themes,
      h('div', { class: 'colors' }, pick('Main', 'primary'), pick('Accent', 'accent'), pick('Background', 'bg'))));

    // Look
    box.append(h('div', { class: 'd-section' }, h('h3', { text: '✨ Look & feel' }), Object.keys(OPTIONS).map((key) =>
      h('div', { class: 'opt-group' }, h('span', { text: OPTION_LABELS[key] }), h('div', { class: 'opts', role: 'radiogroup', 'aria-label': OPTION_LABELS[key] },
        OPTIONS[key].map(([v, label]) => h('button', { class: 'opt' + (c[key] === v ? ' on' : ''), type: 'button', role: 'radio', 'aria-checked': c[key] === v ? 'true' : 'false', text: label,
          onclick: () => set(() => { c[key] = v; }) })))))));

    // Extras
    const num = (label, key, min, max) => {
      const i = h('input', { type: 'number', min, max, value: c[key] });
      i.addEventListener('change', () => { const n = Math.round(Number(i.value)); if (n >= min && n <= max) { c[key] = n; changed(); } else i.value = c[key]; });
      return field(label, i);
    };
    box.append(h('div', { class: 'd-section' }, h('h3', { text: '⚙️ Extras' }),
      h('div', { class: 'grid-2' }, num('Questions per quiz', 'quizLength', 3, 100), num('Test timer (minutes)', 'testMinutes', 1, 180)),
      toggle('🎉 Celebrations (confetti)', c.confetti, () => { c.confetti = !c.confetti; }),
      toggle('🔊 Sound effects', c.sounds, () => { c.sounds = !c.sounds; }),
      toggle('🗣️ Read words aloud', c.speak, () => { c.speak = !c.speak; }),
      toggle('📈 Progress, streaks & scores', c.progress, () => { c.progress = !c.progress; }),
      toggle('🖼️ Show my photos in the site', c.showPhotos, () => { c.showPhotos = !c.showPhotos; if (c.showPhotos && !c.tools.includes('gallery')) c.tools.push('gallery'); })));

    // Teacher
    const instr = h('textarea', { rows: 2, value: c.teacher.instructions, placeholder: 'e.g. Get 80% on the quiz before Friday' });
    instr.addEventListener('input', () => { c.teacher.instructions = instr.value; changed(); });
    box.append(h('div', { class: 'd-section' }, h('h3', { text: '🍎 For teachers' }),
      toggle('Hidden answer key button', c.teacher.answerKey, () => { c.teacher.answerKey = !c.teacher.answerKey; }),
      toggle('Students type their name on results', c.teacher.studentName, () => { c.teacher.studentName = !c.teacher.studentName; }),
      field('Instructions on the home page', instr)));

    // Custom code + advanced
    if (P.customCss.trim()) {
      box.append(h('div', { class: 'd-section' }, h('h3', { text: '🧩 Custom style' }),
        h('p', { class: 'hint-text', text: 'The AI added some extra styling for you.' }),
        h('button', { class: 'btn small danger', type: 'button', text: 'Remove custom style', onclick: () => { if (confirm('Remove the extra styling the AI added?')) { P.customCss = ''; changed(); renderDesign(); } } })));
    }
    const sel = h('select', { 'aria-label': 'AI model' }, h('option', { value: '', text: 'Automatic' + (status.model ? ' (' + status.model + ')' : '') }),
      arr(status.models).map((m) => h('option', { value: m, text: m, selected: modelChoice() === m })));
    sel.addEventListener('change', () => { try { localStorage.setItem('studycraft-model', sel.value); } catch (e) { /* ignore */ } });
    box.append(h('div', { class: 'd-section' }, h('h3', { text: '🔧 Advanced' }), field('AI model', sel),
      h('p', { class: 'hint-text', text: 'Automatic picks a fast model and switches to others if one is busy or out of free requests.' })));
    box.scrollTop = scroll;
  }

  // ---------------------------------------------------------------- content panel
  let contentTab = 'vocab';
  function renderContent() {
    if (!P) return;
    const box = $('#contentPanel');
    const scroll = box.scrollTop;
    box.textContent = '';
    if (!P.content) { box.append(h('div', { class: 'welcome-card' }, h('strong', { text: 'Your study content appears here' }), 'so you can check every word, formula and answer.')); return; }
    const c = P.content;
    const n = unsureCount();
    box.append(h('div', { class: 'c-toolbar' },
      h('div', null, h('strong', { text: 'Check your content' }), h('div', { class: 'muted', style: 'font-size:.85rem', text: 'This is exactly what your site teaches. Fix anything that\'s wrong.' })),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn small', type: 'button', 'data-ai-btn': '1', disabled: busy, text: '🔍 Double-check with AI', onclick: doubleCheck })));
    if (c.warnings.length || n) {
      box.append(h('div', { class: 'notice warn' }, h('strong', { text: n ? '👀 ' + n + (n === 1 ? ' item needs' : ' items need') + ' a quick check (marked below).' : '👀 Good to know:' }),
        c.warnings.length ? h('ul', null, c.warnings.map((w) => h('li', { text: w }))) : null,
        c.warnings.length ? h('button', { class: 'btn small ghost', type: 'button', text: 'Hide these notes', style: 'margin-top:6px', onclick: () => { c.warnings = []; changed({ preview: false }); renderContent(); } }) : null));
    }
    box.append(h('div', { id: 'checkResults' }));
    const tabs = [['vocab', 'Words'], ['questions', 'Questions'], ['formulas', 'Formulas'], ['notes', 'Notes'], ['photos', 'Photos']];
    box.append(h('div', { class: 'c-tabs', role: 'tablist' }, tabs.map(([k, label]) => h('button', { class: contentTab === k ? 'on' : '', type: 'button', role: 'tab',
      onclick: () => { contentTab = k; renderContent(); } }, label, h('span', { class: 'count', text: k === 'photos' ? P.files.length : c[k].length }),
      k !== 'photos' && c[k].some((x) => x.unsure) ? ' ⚠' : null))));
    const panel = h('div');
    box.append(panel);
    ({ vocab: editVocab, questions: editQuestions, formulas: editFormulas, notes: editNotes, photos: editPhotos })[contentTab](panel);
    box.scrollTop = scroll;
  }

  const contentChanged = debounce(() => changed(), 500);
  function bind(input, item, key) { input.addEventListener('input', () => { item[key] = input.value; contentChanged(); }); return input; }
  function unsureBits(item) {
    if (!item.unsure) return [];
    return [h('span', { class: 'unsure-tag', text: '⚠ Check this' }),
      h('button', { class: 'ok-btn', type: 'button', text: '✓ Looks right', onclick: () => { item.unsure = false; changed({ preview: false }); renderContent(); } })];
  }
  function delBtn(list, i, label) {
    return h('button', { class: 'del-btn', type: 'button', title: 'Delete', 'aria-label': 'Delete ' + label, text: '🗑', onclick: () => { list.splice(i, 1); changed(); renderContent(); } });
  }
  function addBtn(label, list, make) {
    return h('button', { class: 'btn small', type: 'button', text: label, onclick: () => {
      list.push(make()); changed({ preview: false }); renderContent();
      const items = $$('#contentPanel .item'); const last = items[items.length - 1];
      if (last) { last.classList.add('flash'); last.scrollIntoView({ behavior: 'smooth', block: 'center' }); const f = $('input, textarea', last); if (f) f.focus({ preventScroll: true }); }
    } });
  }
  function head(i, item, list, label, extra) {
    return h('div', { class: 'item-head' }, h('span', { class: 'num', text: i + 1 + '.' }), extra || null, unsureBits(item), h('span', { class: 'grow' }), delBtn(list, i, label + ' ' + (i + 1)));
  }

  function editVocab(p) {
    const list = P.content.vocab;
    p.append(h('div', { class: 'panel-tools' }, addBtn('+ Add word', list, () => NORM.vocab({})),
      h('button', { class: 'btn small ghost', type: 'button', text: 'Sort A–Z', onclick: () => { list.sort((a, b) => a.term.localeCompare(b.term)); changed(); renderContent(); } })));
    if (!list.length) p.append(h('div', { class: 'empty', text: 'No words yet. Add some, or ask the AI in the chat.' }));
    list.forEach((v, i) => p.append(h('div', { class: 'item' + (v.unsure ? ' unsure' : '') }, head(i, v, list, 'word'),
      h('div', { class: 'item-row' },
        h('label', { class: 'mini' }, 'Word', bind(h('input', { type: 'text', value: v.term }), v, 'term')),
        h('label', { class: 'mini' }, 'Meaning', bind(h('textarea', { rows: 2, value: v.definition }), v, 'definition'))),
      h('label', { class: 'mini' }, 'Example (optional)', bind(h('input', { type: 'text', value: v.example }), v, 'example')))));
  }
  function editFormulas(p) {
    const list = P.content.formulas;
    let last = null;
    p.append(h('div', { class: 'panel-tools' }, addBtn('+ Add formula', list, () => NORM.formulas({}))));
    p.append(h('div', { class: 'chips symbols', 'aria-label': 'Insert a maths symbol' }, SYMBOLS.map((s) => h('button', { class: 'chip', type: 'button', text: s, onmousedown: (e) => e.preventDefault(), onclick: () => {
      if (!last) { toast('Click in a formula box first, then pick a symbol.'); return; }
      const a = last.selectionStart, b = last.selectionEnd;
      last.value = last.value.slice(0, a) + s + last.value.slice(b);
      last.setSelectionRange(a + s.length, a + s.length);
      last.dispatchEvent(new Event('input')); last.focus();
    } }))));
    if (!list.length) p.append(h('div', { class: 'empty', text: 'No formulas. That\'s fine if your topic doesn\'t have any.' }));
    list.forEach((f, i) => {
      const fi = bind(h('input', { type: 'text', class: 'formula-input', value: f.formula }), f, 'formula');
      fi.addEventListener('focus', () => { last = fi; });
      p.append(h('div', { class: 'item' + (f.unsure ? ' unsure' : '') }, head(i, f, list, 'formula'),
        h('div', { class: 'item-row' }, h('label', { class: 'mini' }, 'Name', bind(h('input', { type: 'text', value: f.name }), f, 'name')), h('label', { class: 'mini' }, 'Formula', fi)),
        h('label', { class: 'mini' }, 'What the symbols mean', bind(h('textarea', { rows: 2, value: f.meaning }), f, 'meaning'))));
    });
  }
  function editNotes(p) {
    const list = P.content.notes;
    p.append(h('div', { class: 'panel-tools' }, addBtn('+ Add section', list, () => NORM.notes({}))));
    if (!list.length) p.append(h('div', { class: 'empty', text: 'No notes yet.' }));
    list.forEach((n, i) => p.append(h('div', { class: 'item' + (n.unsure ? ' unsure' : '') }, head(i, n, list, 'section'),
      h('label', { class: 'mini' }, 'Heading', bind(h('input', { type: 'text', value: n.heading }), n, 'heading')),
      h('label', { class: 'mini' }, 'Notes (use "- " for bullet points)', bind(h('textarea', { rows: 4, value: n.text }), n, 'text')))));
  }
  function editQuestions(p) {
    const list = P.content.questions;
    const count = h('select', { class: 'q-type', 'aria-label': 'How many' }, [5, 10].map((n) => h('option', { value: n, text: n })));
    p.append(h('div', { class: 'panel-tools' },
      addBtn('+ Add question', list, () => ({ type: 'multiple_choice', question: '', choices: ['', '', '', ''], answer: '', explanation: '', unsure: false })),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn small ghost', type: 'button', 'data-ai-btn': '1', disabled: busy, text: '✨ Make more', onclick: () => moreQuestions(Number(count.value)) }), count));
    if (!list.length) p.append(h('div', { class: 'empty', text: 'No questions yet. Add your own, or let the AI make some.' }));
    list.forEach((q, i) => p.append(questionEditor(q, i, list)));
  }
  function questionEditor(q, i, list) {
    const type = h('select', { class: 'q-type', 'aria-label': 'Question type' },
      h('option', { value: 'multiple_choice', text: 'Multiple choice', selected: q.type === 'multiple_choice' }),
      h('option', { value: 'true_false', text: 'True / false', selected: q.type === 'true_false' }),
      h('option', { value: 'short_answer', text: 'Short answer', selected: q.type === 'short_answer' }));
    type.addEventListener('change', () => {
      const t = type.value;
      if (t === 'true_false') { q.choices = ['True', 'False']; if (q.answer !== 'True' && q.answer !== 'False') q.answer = 'True'; }
      if (t === 'multiple_choice' && q.type !== 'multiple_choice') q.choices = q.answer ? [q.answer, '', '', ''] : ['', '', '', ''];
      if (t === 'short_answer') q.choices = [];
      q.type = t; changed(); renderContent();
    });
    let answerArea;
    if (q.type === 'multiple_choice') {
      const name = 'q' + i + '-' + uid(3);
      const valid = q.answer.trim() && q.choices.includes(q.answer);
      answerArea = h('div', { class: 'choices' }, h('span', { class: 'mini muted', style: 'font-size:.72rem;font-weight:650', text: 'Choices (tick the correct one)' }),
        q.choices.map((c, j) => {
          const radio = h('input', { type: 'radio', name, checked: valid && c === q.answer, 'aria-label': 'Mark choice ' + (j + 1) + ' correct' });
          const text = h('input', { type: 'text', value: c, 'aria-label': 'Choice ' + (j + 1) });
          radio.addEventListener('change', () => { q.answer = q.choices[j]; changed(); renderContent(); });
          text.addEventListener('input', () => { if (radio.checked) q.answer = text.value; q.choices[j] = text.value; contentChanged(); });
          return h('div', { class: 'choice' + (valid && c === q.answer ? ' correct' : '') }, radio, text,
            h('button', { class: 'del-btn', type: 'button', text: '✕', 'aria-label': 'Remove choice ' + (j + 1), onclick: () => { if (q.choices[j] === q.answer) q.answer = ''; q.choices.splice(j, 1); changed(); renderContent(); } }));
        }),
        q.choices.length < 6 ? h('button', { class: 'btn small ghost', type: 'button', text: '+ choice', style: 'justify-self:start', onclick: () => { q.choices.push(''); renderContent(); } }) : null,
        valid ? null : h('span', { class: 'unsure-tag', text: 'Tick which choice is correct' }));
    } else if (q.type === 'true_false') {
      const sel = h('select', { 'aria-label': 'Correct answer' }, h('option', { text: 'True', selected: q.answer === 'True' }), h('option', { text: 'False', selected: q.answer === 'False' }));
      sel.addEventListener('change', () => { q.answer = sel.value; changed(); });
      answerArea = h('label', { class: 'mini' }, 'Correct answer', sel);
    } else {
      answerArea = h('label', { class: 'mini' }, 'Correct answer (separate alternatives with " / ")', bind(h('input', { type: 'text', value: q.answer }), q, 'answer'));
    }
    return h('div', { class: 'item' + (q.unsure ? ' unsure' : ''), 'data-q': i }, head(i, q, list, 'question', type),
      h('label', { class: 'mini' }, 'Question', bind(h('textarea', { rows: 2, value: q.question }), q, 'question')),
      answerArea,
      h('label', { class: 'mini' }, 'Explanation (shown after answering)', bind(h('textarea', { rows: 2, value: q.explanation }), q, 'explanation')));
  }
  function editPhotos(p) {
    p.append(h('div', { class: 'panel-tools' },
      h('span', { class: 'muted', style: 'font-size:.88rem', text: 'Add more photos in the chat (📎) and the AI will read them in.' })));
    if (!P.files.length) { p.append(h('div', { class: 'empty', text: 'No photos yet.' })); return; }
    p.append(h('div', { class: 'toggle-row' + (P.config.showPhotos ? ' on' : ''), role: 'switch', tabindex: '0', 'aria-checked': String(P.config.showPhotos), onclick: () => {
      P.config.showPhotos = !P.config.showPhotos;
      if (P.config.showPhotos && !P.config.tools.includes('gallery')) P.config.tools.push('gallery');
      changed(); renderContent(); renderDesign();
    } }, h('span', { text: '🖼️ Show these photos in the site' }), h('span', { class: 'switch' })));
    p.append(h('div', { class: 'photo-grid' }, P.files.map((f) => {
      const pic = h('div', { class: 'pic' }, f.siteOk ? null : (f.mime === 'application/pdf' ? '📄' : '🖼️'));
      if (f.siteOk) pic.style.backgroundImage = 'url("' + fileUrl(f.id) + '")';
      const cap = h('input', { type: 'text', value: f.caption || '', placeholder: f.siteOk ? 'Caption' : f.name, 'aria-label': 'Caption for ' + f.name, disabled: !f.siteOk });
      cap.addEventListener('input', () => { f.caption = cap.value; contentChanged(); });
      return h('div', { class: 'photo', title: f.name }, pic, cap);
    })));
  }

  async function moreQuestions(count) {
    if (busy) return;
    setBusy(true);
    toast('Writing ' + count + ' new questions…');
    try {
      const res = await stream('/api/more', { projectId: P.id, brief: P.brief, content: P.content, count, model: modelChoice(),
        fileIds: P.files.map((f) => f.id) }, (ev) => { if (ev.type === 'status') toast('⏳ ' + ev.text); });
      gotUsage(res.usage);
      const added = arr(res.result.questions).map(normQuestion);
      P.content.questions.push(...added);
      contentTab = 'questions';
      changed(); renderContent();
      $$('#contentPanel .item').slice(-added.length).forEach((el) => el.classList.add('flash'));
      toast('Added ' + added.length + ' questions. Give them a quick check.');
    } catch (e) { toast(e.message, true); }
    setBusy(false);
  }

  async function doubleCheck() {
    if (busy) return;
    setBusy(true);
    const box = $('#checkResults');
    const sub = h('p', { class: 'muted', style: 'margin:2px 0 0', text: 'Comparing every item with your materials. About 20–60 seconds.' });
    box.textContent = '';
    box.append(h('div', { class: 'notice' }, h('div', { style: 'display:flex;gap:12px;align-items:center' }, h('div', { class: 'spinner' }), h('div', null, h('strong', { text: 'Double-checking…' }), sub))));
    try {
      const res = await stream('/api/check', { projectId: P.id, brief: P.brief, content: P.content, model: modelChoice(), fileIds: P.files.map((f) => f.id) },
        (ev) => { if (ev.type === 'thought' || ev.type === 'status') sub.textContent = (ev.type === 'thought' ? '💭 ' : '⏳ ') + ev.text; });
      gotUsage(res.usage);
      renderCheck(res.result);
    } catch (e) { box.textContent = ''; toast(e.message, true); }
    setBusy(false);
  }
  const FIELD_OK = ['term', 'definition', 'example', 'name', 'formula', 'meaning', 'question', 'answer', 'explanation', 'heading', 'text'];
  function renderCheck(r) {
    const box = $('#checkResults');
    if (!box) return;
    box.textContent = '';
    const list = arr(r && r.changes).filter((c) => P.content[c.section] && P.content[c.section][c.index] && FIELD_OK.includes(c.field) && typeof c.new === 'string');
    if (!list.length) { box.append(h('div', { class: 'notice good' }, h('strong', { text: '✅ All good! ' }), str(r && r.summary) || 'No mistakes found.')); return; }
    const rows = [];
    const apply = (c, row) => {
      const item = P.content[c.section][c.index];
      item[c.field] = c.new;
      if (c.section === 'questions') Object.assign(item, normQuestion(Object.assign({}, item, { unsure: false })));
      item.unsure = false;
      row.classList.add('applied');
      const b = $('button', row); if (b) { b.disabled = true; b.textContent = 'Applied ✓'; }
    };
    list.forEach((c) => {
      const row = h('div', { class: 'change' },
        h('div', null, h('div', { class: 'where', text: c.section + ' ' + (c.index + 1) + ' · ' + c.field }), h('div', { text: str(c.problem) }),
          h('div', null, h('del', { text: str(c.old) }), ' → ', h('ins', { text: c.new }))),
        h('button', { class: 'btn small', type: 'button', text: 'Apply', onclick: () => { apply(c, row); changed(); } }));
      rows.push([c, row]);
    });
    box.append(h('div', { class: 'notice warn' },
      h('div', { style: 'display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap' }, h('strong', { text: '🔍 ' + (str(r.summary) || 'Suggested fixes') }),
        h('span', null, h('button', { class: 'btn small primary', type: 'button', text: 'Apply all', onclick: () => { rows.forEach(([c, row]) => { if (!row.classList.contains('applied')) apply(c, row); }); changed(); renderContent(); toast('Fixes applied.'); } }),
          ' ', h('button', { class: 'btn small ghost', type: 'button', text: 'Dismiss', onclick: () => { box.textContent = ''; } }))),
      rows.map(([, row]) => row)));
  }

  // ---------------------------------------------------------------- preview
  let engine = null;
  let lastRoute = '';
  let lastError = '';
  function loadEngine() {
    if (!engine) {
      engine = Promise.all(['index.html', 'style.css', 'engine.js'].map((f) => fetch('/engine/' + f + '?v=' + Date.now()).then((r) => r.text())))
        .then(([html, css, js]) => ({ html, css, js }));
    }
    return engine;
  }
  function sitePhotos() {
    if (!P.config.showPhotos) return [];
    return P.files.filter((f) => f.siteOk).map((f, i) => ({ fid: f.id, caption: f.caption || '', path: 'images/photo-' + (i + 1) + '.jpg' }));
  }
  function dataJs(mode) {
    const c = P.content || emptyContent();
    const strip = (list, keys) => list.map((x) => Object.fromEntries(keys.map((k) => [k, Array.isArray(x[k]) ? x[k].slice() : x[k]])));
    const data = {
      title: P.title, subject: P.brief.subject, topic: P.brief.topic, level: P.brief.level, audience: P.brief.audience, language: P.brief.language || 'English',
      notes: strip(c.notes, ['heading', 'text']), vocab: strip(c.vocab, ['term', 'definition', 'example']),
      formulas: strip(c.formulas, ['name', 'formula', 'meaning']), questions: strip(c.questions, ['type', 'question', 'choices', 'answer', 'explanation']),
      images: sitePhotos().map((ph) => ({ src: mode === 'preview' ? (photoData[ph.fid] || '') : ph.path, caption: ph.caption })),
    };
    const cfg = Object.assign({ title: P.title }, P.config);
    const esc = (o) => JSON.stringify(o, null, 2).replace(/<\/(script)/gi, '<\\/$1');
    return '/* Study content and settings for this site. You can edit this in any text editor. Made with StudyCraft. */\n' +
      'window.STUDY_DATA = ' + esc(data) + ';\n\nwindow.SITE_CONFIG = ' + esc(cfg) + ';\n';
  }
  function customJs() {
    const ids = Object.keys(P.plugins);
    if (!ids.length) return '/* Extra tools made for this site go here. */\n';
    return ids.map((id) => '/* ---- ' + id + ' ---- */\n(function () {\n  try {\n' + P.plugins[id] + '\n  } catch (e) { setTimeout(function () { throw e; }); }\n})();\n').join('\n');
  }
  const SHIM = '<script>(function(){function mem(){var m={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null},setItem:function(k,v){m[k]=String(v)},removeItem:function(k){delete m[k]},clear:function(){m={}},key:function(i){return Object.keys(m)[i]||null},get length(){return Object.keys(m).length}}}' +
    '["localStorage","sessionStorage"].forEach(function(n){try{window[n].getItem("x")}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(e2){}}});' +
    'function send(msg){try{parent.postMessage({__studycraft:"error",message:String(msg)},"*")}catch(e){}}' +
    'window.addEventListener("error",function(e){send(e.message||"Unknown error")});' +
    'window.addEventListener("unhandledrejection",function(e){send((e.reason&&e.reason.message)||e.reason||"Unhandled promise error")});' +
    'document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");if(!a)return;var h=a.getAttribute("href")||"";if(h&&h.charAt(0)!=="#"&&!/^(javascript:|mailto:)/i.test(h)){a.target="_blank"}},true);' +
    '})();<\/script>';
  function assemble(eng) {
    const files = { 'style.css': eng.css, 'custom.css': P.customCss || '', 'data.js': dataJs('preview'), 'engine.js': eng.js, 'custom.js': customJs() };
    const esc = (s) => s.replace(/<\/script/gi, '<\\/script');
    let html = eng.html.replace(/<link\b[^>]*href="([\w.-]+\.css)"[^>]*>/g, (m, n) => (n in files ? '<style>\n' + files[n].replace(/<\/style/gi, '<\\/style') + '\n</style>' : m));
    html = html.replace(/<script src="([\w.-]+\.js)"><\/script>/g, (m, n) => (n in files ? '<script>\n' + esc(files[n]) + '\n<\/script>' : m));
    const start = '<script>window.__START_ROUTE=' + JSON.stringify(lastRoute || '') + ';<\/script>';
    return html.replace(/<head>/i, '<head>' + SHIM + start);
  }
  function showStageEmpty(spinning, title, sub) {
    const el = $('#stageEmpty');
    el.hidden = false;
    el.classList.toggle('idle', !spinning);
    $('#stageTitle').textContent = title;
    $('#stageSub').textContent = sub || '';
  }
  // The sandboxed preview can't load images by link, so photos go in as data.
  const photoData = {};
  async function loadPhotoData() {
    await Promise.all(sitePhotos().filter((ph) => !photoData[ph.fid]).map(async (ph) => {
      try {
        const blob = await (await fetch(fileUrl(ph.fid))).blob();
        photoData[ph.fid] = await new Promise((resolve) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.readAsDataURL(blob); });
      } catch (e) { /* leave it out */ }
    }));
  }
  let previewTimer;
  function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(renderPreviewNow, 250); }
  async function renderPreviewNow() {
    if (!P) return;
    const holder = $('#frameHolder');
    if (!P.content) {
      holder.textContent = '';
      if (busy) showStageEmpty(true, 'Building your study site…', live ? live.status : '');
      else showStageEmpty(false, 'No site yet', 'Describe your site in the chat to build it.');
      return;
    }
    $('#stageEmpty').hidden = true;
    $('#errorStrip').hidden = true;
    lastError = '';
    const eng = await loadEngine();
    await loadPhotoData();
    if (!P) return;
    const old = $$('iframe', holder);
    const f = h('iframe', { title: 'Preview of your study site', sandbox: 'allow-scripts allow-modals allow-forms allow-popups', class: 'loading' });
    const swap = () => { f.classList.remove('loading'); old.forEach((o) => o.remove()); };
    f.addEventListener('load', swap, { once: true });
    setTimeout(swap, 2500);
    f.srcdoc = assemble(eng);
    holder.append(f);
  }
  function onFrameMessage(e) {
    const frames = $$('#frameHolder iframe');
    if (!e.data || !frames.some((f) => f.contentWindow === e.source)) return;
    if (e.data.__studycraft === 'route') lastRoute = str(e.data.route);
    if (e.data.__studycraft === 'error' && e.source === frames[frames.length - 1].contentWindow) {
      lastError = str(e.data.message).slice(0, 300);
      $('#errorText').textContent = lastError;
      $('#errorStrip').hidden = false;
    }
  }

  // ---------------------------------------------------------------- download
  async function downloadZip() {
    if (!P || !P.content) return;
    const btn = $('#downloadBtn');
    btn.disabled = true;
    try {
      await saving;
      const res = await fetch('/api/zip', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: P.id, name: P.title, dataJs: dataJs('site'), customCss: P.customCss, customJs: customJs(),
          images: sitePhotos().map((ph) => ({ fid: ph.fid, path: ph.path })) }),
      });
      if (!res.ok) throw new Error('Could not make the zip (' + res.status + ').');
      const blob = await res.blob();
      const m = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '');
      const a = h('a', { href: URL.createObjectURL(blob), download: m ? m[1] : 'study-site.zip' });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast('Downloaded! Unzip it and double-click index.html.');
    } catch (e) {
      toast(/fetch/i.test(e.message) ? "Can't reach StudyCraft. Is the StudyCraft window still open?" : e.message, true);
    }
    btn.disabled = false;
  }

  // =====================================================================
  // ACCOUNTS (online mode only; on your own computer there's no sign-in)
  // =====================================================================
  let me = { mode: 'local' };
  let gateMode = 'signin';
  let gateKind = 'username';
  let gateMsg = null;

  function fileUrl(fid) {
    return (P && P._fileUrls && P._fileUrls[fid]) || '/api/projects/' + P.id + '/files/' + fid;
  }

  function noticeGate(statusCode, data) {
    if (me.mode !== 'cloud') return;
    if (statusCode === 401 && data && data.auth) { me.user = null; showGate('signin'); }
    else if (statusCode === 403 && data && data.invite) { if (me.user) me.user.approved = false; showGate('invite'); }
  }

  function gotUsage(u) {
    if (!u || me.mode !== 'cloud') return;
    me.usage = u;
    renderUserMenus();
  }

  async function loadMe() {
    try { me = await (await fetch('/api/me')).json(); } catch (e) { me = { mode: 'local' }; }
  }

  async function initAccount() {
    // Coming back from Google sign-in or a password-reset email: the tokens are in the address
    const frag = new URLSearchParams(location.hash.replace(/^#/, ''));
    let recovery = false;
    if (frag.get('access_token')) {
      recovery = frag.get('type') === 'recovery';
      history.replaceState(null, '', location.pathname);
      try {
        await api('POST', '/api/auth/session', { access_token: frag.get('access_token'), refresh_token: frag.get('refresh_token') || '' });
      } catch (e) { gateMsg = ['bad', e.message]; }
    } else if (frag.get('error_description')) {
      history.replaceState(null, '', location.pathname);
      gateMsg = ['bad', frag.get('error_description').replace(/\+/g, ' ')];
    }
    await loadMe();
    renderUserMenus();
    if (recovery && me.user) { gateMode = 'reset'; showGate('reset'); }
    window.addEventListener('hashchange', route);
    $('#adminBack').addEventListener('click', () => { location.hash = ''; });
    $('#adminRefresh').addEventListener('click', showAdmin);
  }

  function showGate(mode) {
    if (mode) gateMode = mode;
    if (me.user && me.user.disabled) gateMode = 'paused';
    else if (me.user && !me.user.approved && gateMode !== 'reset') gateMode = 'invite';
    ['#home', '#workspace', '#admin'].forEach((s) => { $(s).hidden = true; });
    $('#gate').hidden = false;
    document.title = 'Sign in · StudyCraft';
    renderGate();
  }

  const GOOGLE_SVG = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

  function renderGate() {
    const box = $('#gateCard');
    box.textContent = '';
    const card = { append: (...kids) => box.append(...kids.filter(Boolean)) };
    const msg = h('div', { class: 'gate-msg ' + (gateMsg ? gateMsg[0] : ''), role: 'alert', text: gateMsg ? gateMsg[1] : '' });
    msg.hidden = !gateMsg;
    gateMsg = null;
    const input = (label, attrs) => h('label', { class: 'field' }, h('span', { text: label }), h('input', attrs));
    const submitBtn = (label) => h('button', { class: 'btn primary wide', type: 'submit', text: label });
    const run = (fn) => async (e) => {
      e.preventDefault();
      const b = $('button[type=submit]', box);
      if (b) b.disabled = true;
      try { await fn(new FormData(e.target)); }
      catch (err) { msg.className = 'gate-msg bad'; msg.textContent = err.message; msg.hidden = false; }
      if (b) b.disabled = false;
    };
    const signedIn = async () => { await loadMe(); renderUserMenus(); if (me.user && me.user.approved) { location.hash = ''; route(); checkStatus(); } else showGate(); };

    if (gateMode === 'signin' || gateMode === 'signup') {
      const up = gateMode === 'signup';
      const kindSeg = h('div', { class: 'seg', role: 'tablist' }, [['username', 'Username'], ['email', 'Email']].map(([k, label]) =>
        h('button', { type: 'button', class: gateKind === k ? 'on' : '', role: 'tab', text: label, onclick: () => { gateKind = k; renderGate(); } })));
      const form = h('form', { onsubmit: run(async (fd) => {
        const body = { kind: gateKind, ident: fd.get('ident'), password: fd.get('password'), code: fd.get('code') };
        await api('POST', '/api/auth/' + (up ? 'signup' : 'login'), body);
        await signedIn();
      }) },
        kindSeg,
        gateKind === 'username'
          ? input('Username', { name: 'ident', required: true, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', placeholder: up ? 'e.g. maya_b (no real name needed)' : '' })
          : input('Email', { name: 'ident', type: 'email', required: true, autocomplete: 'email' }),
        input('Password', { name: 'password', type: 'password', required: true, minlength: up ? '8' : null, autocomplete: up ? 'new-password' : 'current-password', placeholder: up ? 'At least 8 characters' : '' }),
        up && me.inviteRequired ? input('Invite code', { name: 'code', autocapitalize: 'characters', placeholder: 'From your teacher or whoever invited you' }) : null,
        submitBtn(up ? 'Create my account' : 'Sign in'));
      card.append(h('h1', { text: up ? 'Create your account' : 'Welcome back' }),
        h('p', { class: 'lead', text: up ? 'Make study websites from your notes with AI.' : 'Sign in to keep building your study sites.' }),
        msg, form,
        me.google ? h('div', { class: 'divider', text: 'or' }) : null,
        me.google ? h('button', { class: 'btn google-btn', type: 'button', html: null, onclick: () => {
          location.href = me.supabaseUrl + '/auth/v1/authorize?provider=google&redirect_to=' + encodeURIComponent(location.origin + '/');
        } }) : null,
        h('div', { class: 'gate-links' },
          h('button', { class: 'link', type: 'button', text: up ? 'I already have an account' : 'New here? Create an account', onclick: () => { gateMode = up ? 'signin' : 'signup'; renderGate(); } }),
          !up ? h('button', { class: 'link', type: 'button', text: 'Forgot password?', onclick: () => { gateMode = 'forgot'; renderGate(); } }) : null));
      const g = $('.google-btn', box);
      if (g) g.innerHTML = GOOGLE_SVG + '<span>Continue with Google</span>';
      const first = $('input', box); if (first) first.focus();
      return;
    }

    if (gateMode === 'forgot') {
      card.append(h('h1', { text: 'Forgot your password?' }), msg,
        h('p', { class: 'lead', text: 'If you signed up with an email, we\'ll send you a link to choose a new password. If you use a username, ask the person who runs StudyCraft to reset it for you.' }),
        h('form', { onsubmit: run(async (fd) => {
          await api('POST', '/api/auth/forgot', { email: fd.get('email') });
          gateMsg = ['good', 'If that email has an account, a reset link is on its way. Check your inbox (and spam).'];
          gateMode = 'signin'; gateKind = 'email'; renderGate();
        }) }, input('Email', { name: 'email', type: 'email', required: true, autocomplete: 'email' }), submitBtn('Send reset link')),
        h('div', { class: 'gate-links' }, h('button', { class: 'link', type: 'button', text: '← Back to sign in', onclick: () => { gateMode = 'signin'; renderGate(); } })));
      return;
    }

    if (gateMode === 'reset') {
      card.append(h('h1', { text: 'Choose a new password' }), msg,
        h('form', { onsubmit: run(async (fd) => {
          if (fd.get('p1') !== fd.get('p2')) throw new Error('The two passwords don\'t match.');
          await api('POST', '/api/auth/password', { password: fd.get('p1') });
          toast('Password changed.');
          gateMode = 'signin';
          await signedIn();
        }) },
          input('New password', { name: 'p1', type: 'password', required: true, minlength: '8', autocomplete: 'new-password' }),
          input('Type it again', { name: 'p2', type: 'password', required: true, minlength: '8', autocomplete: 'new-password' }),
          submitBtn('Save new password')),
        me.user && me.user.approved ? h('div', { class: 'gate-links' }, h('button', { class: 'link', type: 'button', text: '← Back', onclick: () => { location.hash = ''; route(); } })) : null);
      return;
    }

    if (gateMode === 'paused') {
      card.append(h('h1', { text: 'Account paused' }), h('p', { class: 'lead', text: 'Your account has been paused. Please ask the person who runs StudyCraft.' }),
        h('button', { class: 'btn wide', type: 'button', text: 'Sign out', onclick: signOut }));
      return;
    }

    // invite code (e.g. after signing in with Google)
    card.append(h('h1', { text: 'Almost in! 🎉' }),
      h('p', { class: 'lead', text: 'StudyCraft is invite-only for now. Type the invite code you were given.' }), msg,
      h('form', { onsubmit: run(async (fd) => { await api('POST', '/api/auth/redeem', { code: fd.get('code') }); await signedIn(); }) },
        input('Invite code', { name: 'code', required: true, autocapitalize: 'characters' }), submitBtn('Continue')),
      h('div', { class: 'gate-links' }, h('span', { class: 'muted', text: 'Signed in as ' + ((me.user && (me.user.email || me.user.name)) || '') }),
        h('button', { class: 'link', type: 'button', text: 'Sign out', onclick: signOut })));
  }

  async function signOut() {
    try { await api('POST', '/api/auth/logout', {}); } catch (e) { /* ignore */ }
    P = null;
    me.user = null;
    location.hash = '';
    gateMode = 'signin';
    showGate();
  }

  function renderUserMenus() {
    $$('[data-user-menu]').forEach((box) => {
      box.hidden = me.mode !== 'cloud' || !me.user;
      box.textContent = '';
      if (box.hidden) return;
      const u = me.user, usage = me.usage || { used: 0, limit: 0 };
      const left = usage.limit ? Math.max(0, usage.limit - usage.used) : null;
      const btnEl = h('button', { class: 'user-btn', type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false' },
        h('span', { class: 'av', text: (u.name || '?').charAt(0).toUpperCase() }),
        h('span', { class: 'nm', text: u.name }),
        left != null ? h('span', { class: 'left', title: 'AI messages left today', text: '✦ ' + left }) : null);
      let pop = null;
      const close = () => { if (pop) { pop.remove(); pop = null; btnEl.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', outside, true); } };
      const outside = (e) => { if (!box.contains(e.target)) close(); };
      btnEl.addEventListener('click', () => {
        if (pop) return close();
        pop = h('div', { class: 'user-pop', role: 'menu' },
          h('div', { class: 'who' }, h('strong', { text: u.name }), h('small', { text: u.kind === 'google' ? 'Google account' : u.kind === 'email' ? u.email : 'Username account' }),
            usage.limit ? h('div', null, h('small', { text: left + ' of ' + usage.limit + ' AI messages left today' }),
              h('div', { class: 'meter' }, h('span', { style: 'width:' + Math.round(left / usage.limit * 100) + '%' }))) : h('small', { text: u.admin ? ' · Admin (no daily limit)' : '' })),
          u.admin ? h('button', { type: 'button', role: 'menuitem', text: '🛠 Admin', onclick: () => { close(); location.hash = '#/admin'; } }) : null,
          u.kind !== 'google' ? h('button', { type: 'button', role: 'menuitem', text: '🔑 Change password', onclick: () => { close(); showGate('reset'); } }) : null,
          h('button', { type: 'button', role: 'menuitem', text: '↪ Sign out', onclick: () => { close(); signOut(); } }));
        box.append(pop);
        btnEl.setAttribute('aria-expanded', 'true');
        document.addEventListener('click', outside, true);
      });
      box.append(btnEl);
    });
    const hint = $('#chatHint');
    if (hint) {
      const usage = me.usage;
      hint.textContent = me.mode === 'cloud' && usage && usage.limit
        ? Math.max(0, usage.limit - usage.used) + ' of ' + usage.limit + ' AI messages left today · design changes are free'
        : 'Enter to send · Shift+Enter for a new line';
    }
  }

  // ---------------------------------------------------------------- admin
  let adminSort = 'new';
  let adminSearch = '';
  const adminOpen = new Set();

  async function showAdmin() {
    ['#home', '#workspace', '#gate'].forEach((s) => { $(s).hidden = true; });
    $('#admin').hidden = false;
    document.title = 'Admin · StudyCraft';
    const main = $('#adminMain');
    if (!main.firstChild) main.append(h('div', { class: 'a-card' }, h('div', { class: 'spinner' })));
    let d;
    try { d = await api('GET', '/api/admin/overview'); } catch (e) { main.textContent = ''; main.append(h('div', { class: 'a-card', text: e.message })); return; }
    const scroll = window.scrollY;
    main.textContent = '';
    const fmt = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '–');
    const ago2 = (iso) => (iso ? ago(new Date(iso).getTime()) : 'never');
    const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

    // ---- summary cards
    const todayPct = d.totalLimit ? Math.min(100, Math.round(d.todayTotal / d.totalLimit * 100)) : 0;
    main.append(h('div', { class: 'admin-stats' },
      stat('👥', d.users.length, 'people', d.newThisWeek ? '+' + d.newThisWeek + ' joined this week' : 'nobody new this week'),
      stat('🟢', d.activeToday, 'used the AI today', d.activeWeek + ' this week'),
      stat('✦', d.todayTotal, 'AI messages today', 'of ' + d.totalLimit + ' allowed for everyone', todayPct),
      stat('📅', d.weekTotal, 'AI messages this week', d.allTimeTotal + ' all time'),
      stat('📚', d.totals.sites, plural(d.totals.sites, 'study site').replace(/^\d+ /, ''), d.totals.words + ' words · ' + d.totals.questions + ' questions'),
      stat('🎟️', d.invites.reduce((n, i) => n + i.uses_left, 0), 'invite uses left', d.inviteRequired ? 'invite code needed to join' : 'anyone can join')));

    // ---- chart + AI status
    main.append(h('div', { class: 'admin-split' }, usageChart(d.daily, d.dailyLimit), aiStatus(d.ai || {})));

    // ---- invites
    const form = h('form', { class: 'invite-form', onsubmit: async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      try { const r = await api('POST', '/api/admin/invites', { code: fd.get('code'), uses: fd.get('uses'), note: fd.get('note') }); toast('Created invite code ' + r.code); showAdmin(); }
      catch (err) { toast(err.message, true); }
    } },
      h('label', { class: 'field' }, h('span', { text: 'Code (leave blank for random)' }), h('input', { name: 'code', placeholder: 'e.g. BIO-9B', autocapitalize: 'characters' })),
      h('label', { class: 'field' }, h('span', { text: 'Uses' }), h('input', { name: 'uses', type: 'number', min: '1', max: '1000', value: '30' })),
      h('label', { class: 'field' }, h('span', { text: 'Note (who it\'s for)' }), h('input', { name: 'note', placeholder: 'e.g. Year 9B biology' })),
      h('button', { class: 'btn primary', type: 'submit', text: '+ Create code' }));
    main.append(h('section', { class: 'a-card' }, h('h2', { text: '🎟️ Invite codes' }),
      d.invites.length ? h('div', { class: 'table-scroll' }, h('table', { class: 'a-table' },
        h('thead', null, h('tr', null, ['Code', 'Joined with it', 'Uses left', 'Note', 'Made', ''].map((t) => h('th', { text: t })))),
        h('tbody', null, d.invites.map((i) => h('tr', null,
          h('td', null, h('span', { class: 'code', text: i.code })),
          h('td', { text: i.joined ? plural(i.joined, 'person').replace('persons', 'people') : '–' }),
          h('td', null, h('span', { class: 'tag ' + (i.uses_left > 0 ? 'good' : 'bad'), text: i.uses_left > 0 ? String(i.uses_left) : 'Used up' })),
          h('td', { text: i.note || '' }), h('td', { text: fmt(i.created_at) }),
          h('td', null, h('div', { class: 'acts' },
            h('button', { class: 'btn small', type: 'button', text: 'Copy', onclick: () => { navigator.clipboard.writeText(i.code).then(() => toast('Copied ' + i.code)).catch(() => toast(i.code)); } }),
            h('button', { class: 'btn small danger', type: 'button', text: 'Delete', onclick: async () => {
              if (!confirm('Delete invite code ' + i.code + '? People who already joined keep their accounts.')) return;
              await api('DELETE', '/api/admin/invites/' + encodeURIComponent(i.code)).catch((e) => toast(e.message, true));
              showAdmin();
            } }))))))))
        : h('p', { class: 'muted', text: 'No invite codes yet.' }),
      form));

    // ---- people
    const act = async (u, action, extra) => {
      try { await api('POST', '/api/admin/users/' + u.id, Object.assign({ action }, extra || {})); toast('Done.'); showAdmin(); }
      catch (e) { toast(e.message, true); }
    };
    const tbody = h('tbody');
    const drawPeople = () => {
      tbody.textContent = '';
      const q = adminSearch.trim().toLowerCase();
      let list = d.users.filter((u) => !q || (u.name + ' ' + u.email + ' ' + u.code).toLowerCase().includes(q));
      const by = { new: (a, b) => (b.created > a.created ? 1 : -1), active: (a, b) => b.week - a.week || b.allTime - a.allTime,
        sites: (a, b) => b.projects - a.projects, name: (a, b) => a.name.localeCompare(b.name), seen: (a, b) => ((b.lastSeen || '') > (a.lastSeen || '') ? 1 : -1) };
      list = list.slice().sort(by[adminSort]);
      if (!list.length) tbody.append(h('tr', null, h('td', { colspan: '10', class: 'muted', text: q ? 'Nobody matches "' + adminSearch + '".' : 'Nobody has joined yet.' })));
      list.forEach((u) => {
        const open = adminOpen.has(u.id);
        const toggle = () => { if (open) adminOpen.delete(u.id); else adminOpen.add(u.id); drawPeople(); };
        tbody.append(h('tr', { class: 'person' + (open ? ' open' : '') },
          h('td', null, h('button', { class: 'expand', type: 'button', 'aria-expanded': open ? 'true' : 'false', 'aria-label': 'Show details for ' + u.name, text: open ? '▾' : '▸', onclick: toggle })),
          h('td', null, h('strong', { text: u.name }), u.email && u.email !== u.name ? h('div', { class: 'sub', text: u.email }) : null),
          h('td', { text: { username: 'Username', email: 'Email', google: 'Google' }[u.kind] }),
          h('td', null, u.code ? h('span', { class: 'code small', text: u.code }) : h('span', { class: 'muted', text: '–' })),
          h('td', { class: 'num' }, u.admin ? '∞' : h('span', null, String(u.today), h('span', { class: 'muted', text: ' / ' + d.dailyLimit }))),
          h('td', { class: 'num', text: String(u.week) }),
          h('td', { class: 'num', text: String(u.allTime) }),
          h('td', { class: 'num', text: String(u.projects) }),
          h('td', { text: ago2(u.lastSeen), title: u.lastSeen ? new Date(u.lastSeen).toLocaleString() : '' }),
          h('td', null, u.admin ? h('span', { class: 'tag good', text: 'Admin' }) : u.disabled ? h('span', { class: 'tag bad', text: 'Paused' }) :
            !u.approved ? h('span', { class: 'tag warn', text: 'Needs code' }) : h('span', { class: 'tag', text: 'Active' }))));
        if (open) {
          tbody.append(h('tr', { class: 'person-detail' }, h('td', { colspan: '10' }, h('div', { class: 'detail' },
            h('div', { class: 'facts' },
              fact('Joined', u.created ? new Date(u.created).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '–'),
              fact('Last signed in', u.lastSeen ? new Date(u.lastSeen).toLocaleString() : 'never'),
              fact('Last used the AI', u.lastAi ? new Date(u.lastAi).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) : 'never'),
              fact('Days they used the AI', String(u.daysActive)),
              fact('AI messages', u.admin ? 'no limit (admin)' : u.today + ' today · ' + u.week + ' this week · ' + u.allTime + ' all time')),
            h('div', { class: 'their-sites' }, h('h3', { text: u.projects ? 'Their study sites (' + u.projects + ')' : 'No study sites yet' }),
              u.sites.map((s) => h('div', { class: 'site-row' }, h('span', { class: 'site-ico', text: s.icon }),
                h('div', null, h('strong', { text: s.title }),
                  h('div', { class: 'sub', text: [[s.subject, s.topic].filter(Boolean).join(' · '),
                    [s.counts.vocab && s.counts.vocab + ' words', s.counts.questions && s.counts.questions + ' questions'].filter(Boolean).join(', '),
                    'edited ' + ago2(s.updated)].filter(Boolean).join(' — ') }))))),
            u.admin ? null : h('div', { class: 'acts left' },
              !u.approved ? h('button', { class: 'btn small', type: 'button', text: 'Let in without a code', onclick: () => act(u, 'approve') }) : null,
              u.kind !== 'google' ? h('button', { class: 'btn small', type: 'button', text: '🔑 Reset password', onclick: () => {
                const pw = prompt('New password for ' + u.name + ' (at least 8 characters). Tell them what it is. Their other sign-ins will end.');
                if (pw) act(u, 'password', { password: pw });
              } }) : null,
              h('button', { class: 'btn small ' + (u.disabled ? '' : 'danger'), type: 'button', text: u.disabled ? 'Unpause' : 'Pause account', onclick: () => {
                if (!u.disabled && !confirm('Pause ' + u.name + '? They won\'t be able to use StudyCraft until you unpause them.')) return;
                act(u, u.disabled ? 'enable' : 'disable');
              } }))))));
        }
      });
    };
    const search = h('input', { type: 'search', class: 'input', placeholder: 'Search people or codes…', value: adminSearch, 'aria-label': 'Search people' });
    search.addEventListener('input', () => { adminSearch = search.value; drawPeople(); });
    const sortSel = h('select', { class: 'input', 'aria-label': 'Sort people' },
      [['new', 'Newest first'], ['active', 'Most active this week'], ['seen', 'Recently signed in'], ['sites', 'Most study sites'], ['name', 'Name A–Z']]
        .map(([v, t]) => h('option', { value: v, text: t, selected: adminSort === v })));
    sortSel.addEventListener('change', () => { adminSort = sortSel.value; drawPeople(); });
    main.append(h('section', { class: 'a-card' },
      h('div', { class: 'card-head' }, h('h2', { text: '👥 People (' + d.users.length + ')' }), h('div', { class: 'tools' }, search, sortSel)),
      h('div', { class: 'table-scroll' }, h('table', { class: 'a-table people' },
        h('thead', null, h('tr', null, ['', 'Name', 'Sign-in', 'Joined with', 'AI today', '7 days', 'All time', 'Sites', 'Last seen', 'Status']
          .map((t, i) => h('th', { class: i >= 4 && i <= 7 ? 'num' : null, text: t })))),
        tbody)),
      h('p', { class: 'hint-text', text: 'Click ▸ to see someone\'s study sites and manage their account. Day totals reset at midnight UTC.' })));
    drawPeople();
    window.scrollTo(0, scroll);

    function stat(ico, v, l, sub, pct) {
      return h('div', { class: 'a-card a-stat' }, h('div', { class: 'top' }, h('span', { class: 'ico', text: ico }), h('span', { class: 'v', text: String(v) })),
        h('div', { class: 'l', text: l }), pct != null ? h('div', { class: 'meter' }, h('span', { style: 'width:' + pct + '%' })) : null,
        sub ? h('div', { class: 'sub', text: sub }) : null);
    }
    function fact(k, v) { return h('div', { class: 'fact' }, h('span', { text: k }), h('strong', { text: v })); }
  }

  /** 14-day bar chart of AI messages (single series, so no legend; hover shows each day). */
  function usageChart(days, perPerson) {
    const max = Math.max(1, ...days.map((x) => x.count));
    const top = Math.max(4, Math.ceil(max / 4) * 4);
    const tip = h('div', { class: 'chart-tip', role: 'status' });
    tip.hidden = true;
    const label = (iso, long) => new Date(iso + 'T12:00:00').toLocaleDateString(undefined, long ? { weekday: 'long', day: 'numeric', month: 'long' } : { day: 'numeric', month: 'short' });
    const bars = h('div', { class: 'bars' }, days.map((x, i) => {
      const col = h('div', { class: 'bar-col' + (i === days.length - 1 ? ' today' : ''), tabindex: '0', 'aria-label': label(x.day, true) + ': ' + x.count + ' AI messages' },
        h('div', { class: 'cbar', style: 'height:' + (x.count ? Math.max(2, x.count / top * 100) : 0) + '%' }));
      const show = () => {
        tip.textContent = '';
        tip.append(h('strong', { text: String(x.count) }), ' AI message' + (x.count === 1 ? '' : 's'), h('span', { text: label(x.day, true) }));
        tip.hidden = false;
        const box = col.getBoundingClientRect(), parent = bars.getBoundingClientRect();
        tip.style.left = Math.min(parent.width - 150, Math.max(0, box.left - parent.left + box.width / 2 - 75)) + 'px';
      };
      col.addEventListener('mouseenter', show); col.addEventListener('focus', show);
      col.addEventListener('mouseleave', () => { tip.hidden = true; }); col.addEventListener('blur', () => { tip.hidden = true; });
      return col;
    }));
    const total = days.reduce((n, x) => n + x.count, 0);
    return h('section', { class: 'a-card chart-card' },
      h('div', { class: 'card-head' }, h('h2', { text: '📈 AI messages per day' }), h('span', { class: 'muted', text: 'last 14 days · ' + total + ' total' })),
      h('div', { class: 'chart', role: 'img', 'aria-label': 'AI messages per day for the last 14 days: ' + days.map((x) => label(x.day) + ' ' + x.count).join(', ') },
        h('div', { class: 'gridlines' }, [top, top / 2, 0].map((v) => h('div', { class: 'gl' }, h('span', { text: String(v) })))),
        bars, tip),
      h('div', { class: 'x-labels' }, days.map((x, i) => h('span', { text: i % 2 === (days.length - 1) % 2 ? (i === days.length - 1 ? 'Today' : label(x.day)) : '' }))));
  }

  function aiStatus(ai) {
    const card = h('section', { class: 'a-card ai-card' }, h('h2', { text: '🤖 AI status' }));
    if (!ai.ok) { card.append(h('p', { class: 'muted', text: ai.message || 'Unknown.' })); return card; }
    const resting = {};
    (ai.resting || []).forEach((r) => { resting[r.model] = r; });
    card.append(h('p', { class: 'ai-now' }, 'Using ', h('strong', { text: ai.model })));
    if (ai.chain && ai.chain.length > 1) {
      card.append(h('div', { class: 'sub', text: 'If a model is busy or out of free requests, StudyCraft moves down this list:' }));
      card.append(h('ol', { class: 'chain' }, ai.chain.map((m) => {
        const r = resting[m];
        return h('li', null, h('span', { class: 'dot ' + (r ? (r.why === 'busy' ? 'warn' : 'bad') : 'good'), 'aria-hidden': 'true' }), h('span', { class: 'm', text: m }),
          h('span', { class: 'why', text: r ? (r.why === 'busy' ? 'busy · retry in ' + r.minutes + ' min' : r.why + (r.minutes < 600 ? ' · back in ' + (r.minutes >= 60 ? Math.round(r.minutes / 60) + ' h' : r.minutes + ' min') : '')) : 'ready' }));
      })));
    }
    card.append(h('p', { class: 'sub', text: 'Server awake since ' + new Date(ai.since).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) +
      '. On the free plan it sleeps after 15 quiet minutes, which also resets this list.' }));
    return card;
  }

  // =====================================================================
  // Start
  // =====================================================================
  function route() {
    if (me.mode === 'cloud' && (!me.user || !me.user.approved || me.user.disabled)) return showGate();
    if (location.hash === '#/admin' && me.user && me.user.admin && me.mode === 'cloud') return showAdmin();
    $('#gate').hidden = true;
    $('#admin').hidden = true;
    const m = /^#\/p\/([a-z0-9]+)$/.exec(location.hash);
    if (m) { if (!P || P.id !== m[1]) openProject(m[1]); else { $('#workspace').hidden = false; $('#home').hidden = true; } }
    else if (P) showHome();
    else { $('#home').hidden = false; $('#workspace').hidden = true; renderProjects(); }
  }
  initHome();
  initWorkspace();
  initAccount().then(() => { checkStatus(); route(); loadEngine(); });
})();
