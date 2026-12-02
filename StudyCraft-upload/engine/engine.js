/* StudyCraft study-site engine.
   Reads window.STUDY_DATA (the content) and window.SITE_CONFIG (the look and tools).
   Extra tools can be added from custom.js with StudySite.addTool({...}). Works offline. */
(function () {
  'use strict';

  // ===================================================================
  // Config + data
  // ===================================================================
  var DEFAULTS = {
    title: '', tagline: '', welcome: '', icon: '📘',
    theme: { primary: '#6d5efc', accent: '#22d3ee', bg: '#f6f5ff' },
    mode: 'toggle', font: 'rounded', corners: 'rounded', layout: 'tabs', vibe: 'balanced', motion: 'smooth', textSize: 'normal',
    tools: ['flashcards', 'quiz', 'test', 'match', 'type', 'formulas', 'notes', 'glossary', 'helper'],
    quizLength: 10, testMinutes: 15, confetti: true, sounds: false, speak: false, progress: true, showPhotos: false,
    teacher: { answerKey: false, studentName: false, instructions: '' },
  };

  function isObj(o) { return o && typeof o === 'object' && !Array.isArray(o); }
  function merge(base, over) {
    var out = {};
    Object.keys(base).forEach(function (k) { out[k] = isObj(base[k]) ? merge(base[k], {}) : base[k]; });
    Object.keys(over || {}).forEach(function (k) {
      var v = over[k];
      if (v === undefined || v === null) return;
      out[k] = isObj(v) && isObj(out[k]) ? merge(out[k], v) : v;
    });
    return out;
  }
  function str(v) { return v == null ? '' : String(v); }
  function arr(v) { return Array.isArray(v) ? v : []; }

  var RAW = window.STUDY_DATA || {};
  var C = merge(DEFAULTS, window.SITE_CONFIG || {});
  var D = {
    title: str(RAW.title), subject: str(RAW.subject), topic: str(RAW.topic), level: str(RAW.level),
    audience: str(RAW.audience), language: str(RAW.language) || 'English',
    notes: arr(RAW.notes).map(function (n) { return { heading: str(n.heading), text: str(n.text) }; }).filter(function (n) { return n.heading || n.text; }),
    vocab: arr(RAW.vocab).map(function (v) { return { term: str(v.term), definition: str(v.definition), example: str(v.example) }; }).filter(function (v) { return v.term && v.definition; }),
    formulas: arr(RAW.formulas).map(function (f) { return { name: str(f.name), formula: str(f.formula), meaning: str(f.meaning) }; }).filter(function (f) { return f.formula; }),
    questions: arr(RAW.questions).map(function (q) {
      var type = ['multiple_choice', 'true_false', 'short_answer'].indexOf(q.type) >= 0 ? q.type : 'short_answer';
      var choices = arr(q.choices).map(str).filter(Boolean);
      if (type === 'true_false') choices = ['True', 'False'];
      if (type === 'multiple_choice' && choices.length < 2) type = 'short_answer';
      return { type: type, question: str(q.question), choices: type === 'short_answer' ? [] : choices, answer: str(q.answer), explanation: str(q.explanation) };
    }).filter(function (q) { return q.question && q.answer; }),
    images: arr(RAW.images).map(function (i) { return { src: str(i.src), caption: str(i.caption) }; }).filter(function (i) { return i.src; }),
  };
  var TITLE = C.title || D.title || D.topic || 'Study site';

  // ===================================================================
  // Helpers
  // ===================================================================
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'html') node.innerHTML = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else if (k === 'value' || k === 'checked' || k === 'disabled') node[k] = v;
        else node.setAttribute(k, v === true ? '' : v);
      });
    }
    for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }
  function append(node, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { append(node, k); }); return; }
    node.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  function shuffle(a) {
    a = a.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function norm(s) {
    return str(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }
  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 9;
    var prev = [], cur, i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur = [i];
      for (j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[b.length];
  }
  /** 'yes' | 'close' (small typo) | 'no' */
  function checkAnswer(given, answer) {
    var g = norm(given);
    if (!g) return 'no';
    var options = str(answer).split(/\s*(?:\/|;|\bor\b)\s*/i).concat([answer]).map(norm).filter(Boolean);
    for (var i = 0; i < options.length; i++) {
      if (g === options[i]) return 'yes';
      if (options[i].replace(/^(the|a|an) /, '') === g.replace(/^(the|a|an) /, '')) return 'yes';
    }
    for (i = 0; i < options.length; i++) if (options[i].length > 4 && lev(g, options[i]) <= (options[i].length > 9 ? 2 : 1)) return 'close';
    return 'no';
  }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
  function today(offset) {
    var d = new Date(); d.setDate(d.getDate() + (offset || 0));
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function fmtTime(s) { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  /** Light formatting for notes: **bold**, line breaks, bullet lines. */
  function richText(text) {
    var box = el('div', { class: 'rich' });
    var list = null;
    str(text).split(/\n+/).forEach(function (line) {
      var bullet = /^\s*([-•*]|\d+[.)])\s+/.test(line);
      var clean = line.replace(/^\s*([-•*]|\d+[.)])\s+/, '');
      var node = el(bullet ? 'li' : 'p');
      clean.split(/(\*\*[^*]+\*\*)/).forEach(function (part) {
        if (/^\*\*[^*]+\*\*$/.test(part)) node.appendChild(el('strong', { text: part.slice(2, -2) }));
        else if (part) node.appendChild(document.createTextNode(part));
      });
      if (bullet) { if (!list) { list = el('ul'); box.appendChild(list); } list.appendChild(node); }
      else if (clean.trim()) { list = null; box.appendChild(node); }
    });
    return box;
  }
  function highlight(text, words) {
    var frag = document.createDocumentFragment();
    var w = words.filter(function (x) { return x.length > 1; }).map(function (x) { return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); });
    if (!w.length) { frag.appendChild(document.createTextNode(text)); return frag; }
    var re = new RegExp('(' + w.join('|') + ')', 'gi');
    str(text).split(re).forEach(function (part, i) {
      frag.appendChild(i % 2 ? el('mark', { text: part }) : document.createTextNode(part));
    });
    return frag;
  }

  // ===================================================================
  // Saved progress (works without storage too)
  // ===================================================================
  var KEY = 'studysite:' + norm(TITLE).replace(/ /g, '-').slice(0, 60);
  var S = {};
  try { S = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { S = {}; }
  ['best', 'known', 'review', 'read', 'plugin'].forEach(function (k) { if (!isObj(S[k])) S[k] = {}; });
  S.xp = Number(S.xp) || 0;
  if (!isObj(S.streak)) S.streak = { day: '', count: 0 };
  function persist() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* storage blocked */ } }
  function touchStreak() {
    var t = today();
    if (S.streak.day === t) return;
    S.streak.count = S.streak.day === today(-1) ? S.streak.count + 1 : 1;
    S.streak.day = t;
    persist(); updateStats();
  }
  function level(xp) { return Math.floor(Math.sqrt(xp / 60)) + 1; }
  function addXP(n) {
    var before = level(S.xp);
    S.xp += n; persist(); updateStats();
    if (C.vibe === 'fun' && level(S.xp) > before) { toast('⭐ Level up! You reached level ' + level(S.xp)); celebrate(); }
  }
  function recordScore(id, got, max) {
    var pct = max ? Math.round(got / max * 100) : 0;
    if (!(id in S.best) || pct > S.best[id]) S.best[id] = pct;
    S.xp += got * 10; touchStreak(); persist(); updateStats();
    return pct;
  }

  // ===================================================================
  // Theme
  // ===================================================================
  function rgb(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(str(hex).trim());
    var n = m ? parseInt(m[1], 16) : 0x6d5efc;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function hex(c) { return '#' + c.map(function (v) { return Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0'); }).join(''); }
  function mix(a, b, t) { var x = rgb(a), y = rgb(b); return hex([0, 1, 2].map(function (i) { return x[i] + (y[i] - x[i]) * t; })); }
  function lum(h) {
    var c = rgb(h).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function isDark() {
    if (C.mode === 'dark') return true;
    if (C.mode === 'light') return false;
    if (C.mode === 'toggle' && typeof S.dark === 'boolean') return S.dark;
    if (C.mode === 'toggle' && lum(C.theme.bg) < 0.2) return true;
    return !!(mq && mq.matches);
  }
  var FONTS = {
    modern: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    rounded: 'ui-rounded, "SF Pro Rounded", "Nunito", "Varela Round", system-ui, -apple-system, "Segoe UI", sans-serif',
    serif: 'ui-serif, "Iowan Old Style", Georgia, "Times New Roman", serif',
    mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    hand: '"Chalkboard SE", "Comic Sans MS", "Marker Felt", "Segoe Print", cursive',
    dyslexia: 'Verdana, Tahoma, "Trebuchet MS", sans-serif',
  };
  function applyTheme() {
    var dark = isDark(), p = C.theme.primary, a = C.theme.accent, bg = C.theme.bg;
    var bgIsDark = lum(bg) < 0.2;
    if (dark && !bgIsDark) bg = mix('#0b0b13', p, 0.07);
    if (!dark && bgIsDark) bg = mix('#fafafe', p, 0.05);
    var ink = dark ? '#f3f2fa' : '#16151f';
    var vars = {
      '--p': p, '--a': a, '--bg': bg, '--ink': ink,
      '--p-ink': lum(p) > 0.42 ? '#121218' : '#ffffff',
      '--a-ink': lum(a) > 0.42 ? '#121218' : '#ffffff',
      '--surface': dark ? mix(bg, '#ffffff', 0.055) : mix(bg, '#ffffff', 0.82),
      '--surface-2': dark ? mix(bg, '#ffffff', 0.1) : mix(bg, '#000000', 0.025),
      '--line': dark ? mix(bg, '#ffffff', 0.13) : mix(bg, '#000000', 0.09),
      '--muted': dark ? mix(ink, bg, 0.38) : mix(ink, bg, 0.42),
      '--p-text': dark ? (lum(p) < 0.18 ? mix(p, '#ffffff', 0.45) : p) : (lum(p) > 0.4 ? mix(p, '#000000', 0.35) : p),
      '--radius': { sharp: '3px', soft: '9px', rounded: '18px', pill: '28px' }[C.corners] || '18px',
      '--font': C.font === 'mono' || C.font === 'hand' ? FONTS.modern : (FONTS[C.font] || FONTS.rounded),
      '--font-head': FONTS[C.font] || FONTS.rounded,
      '--fs': { normal: '16px', large: '18px', xl: '20px' }[C.textSize] || '16px',
    };
    var root = document.documentElement;
    Object.keys(vars).forEach(function (k) { root.style.setProperty(k, vars[k]); });
    var b = document.body;
    b.className = b.className.replace(/\b(dark|light|layout-\S+|motion-\S+|vibe-\S+|font-\S+)\b/g, '').trim();
    b.classList.add(dark ? 'dark' : 'light', 'layout-' + C.layout, 'motion-' + C.motion, 'vibe-' + C.vibe, 'font-' + C.font);
    root.style.colorScheme = dark ? 'dark' : 'light';
    var meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.setAttribute('content', bg);
  }

  // ===================================================================
  // Effects: toast, confetti, sound, speech, modal
  // ===================================================================
  var toastTimer;
  function toast(msg) {
    var t = document.querySelector('.toast') || document.body.appendChild(el('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }));
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function celebrate() {
    if (!C.confetti || reduced || C.motion === 'none') return;
    var cv = el('canvas', { class: 'confetti', 'aria-hidden': 'true' });
    document.body.appendChild(cv);
    var ctx = cv.getContext('2d'), W = cv.width = innerWidth, H = cv.height = innerHeight;
    var colors = [C.theme.primary, C.theme.accent, '#ffd166', '#ff6b9a', '#7ae582'];
    var bits = [];
    for (var i = 0; i < 160; i++) {
      bits.push({ x: W / 2 + (Math.random() - 0.5) * W * 0.3, y: H * 0.35, vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 14 - 4,
        s: 5 + Math.random() * 6, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, c: colors[i % colors.length] });
    }
    var start = performance.now();
    (function frame(now) {
      var t = now - start;
      ctx.clearRect(0, 0, W, H);
      bits.forEach(function (b) {
        b.vy += 0.35; b.vx *= 0.99; b.x += b.vx; b.y += b.vy; b.r += b.vr;
        ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.r); ctx.globalAlpha = Math.max(0, 1 - t / 2600);
        ctx.fillStyle = b.c; ctx.fillRect(-b.s / 2, -b.s / 4, b.s, b.s / 2); ctx.restore();
      });
      if (t < 2600) requestAnimationFrame(frame); else cv.remove();
    })(start);
  }
  var audio = null;
  function sound(kind) {
    if (!C.sounds || S.muted) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      var notes = { right: [660, 880], wrong: [220, 180], done: [523, 659, 784, 1047], click: [520] }[kind] || [440];
      notes.forEach(function (f, i) {
        var o = audio.createOscillator(), g = audio.createGain(), t0 = audio.currentTime + i * 0.09;
        o.type = kind === 'wrong' ? 'sawtooth' : 'sine';
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(kind === 'wrong' ? 0.05 : 0.12, t0 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
        o.connect(g); g.connect(audio.destination); o.start(t0); o.stop(t0 + 0.2);
      });
    } catch (e) { /* no audio */ }
  }
  var LANGS = { english: 'en', french: 'fr', spanish: 'es', german: 'de', italian: 'it', portuguese: 'pt', chinese: 'zh', mandarin: 'zh', japanese: 'ja', korean: 'ko', latin: 'it', dutch: 'nl', russian: 'ru', arabic: 'ar', welsh: 'cy', irish: 'ga', hindi: 'hi', polish: 'pl', turkish: 'tr' };
  var canSpeak = 'speechSynthesis' in window;
  function speak(text, lang) {
    if (!canSpeak) return;
    try {
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      var l = lang || LANGS[(D.subject + ' ' + D.language).toLowerCase().split(/\s+/).filter(function (w) { return LANGS[w] && w !== 'english'; })[0]] || LANGS[D.language.toLowerCase()];
      if (l) u.lang = l;
      speechSynthesis.speak(u);
    } catch (e) { /* ignore */ }
  }
  function speakBtn(text) {
    if (!C.speak || !canSpeak) return null;
    return el('button', { class: 'icon-btn speak', type: 'button', title: 'Read aloud', 'aria-label': 'Read aloud: ' + text, text: '🔊',
      onclick: function (e) { e.stopPropagation(); speak(text); } });
  }
  function modal(title, body) {
    var back = el('div', { class: 'modal-back', onclick: function (e) { if (e.target === back) close(); } });
    var closeBtn = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', text: '✕', onclick: close });
    var box = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      el('div', { class: 'modal-head' }, el('h2', { text: title }), closeBtn), el('div', { class: 'modal-body' }, body));
    back.appendChild(box);
    document.body.appendChild(back);
    function esc(e) { if (e.key === 'Escape') close(); }
    function close() { back.remove(); document.removeEventListener('keydown', esc); }
    document.addEventListener('keydown', esc);
    closeBtn.focus();
    return close;
  }

  // ===================================================================
  // Building blocks
  // ===================================================================
  function btn(label, cls, onclick, attrs) {
    return el('button', Object.assign({ class: 'btn ' + (cls || ''), type: 'button', onclick: onclick }, attrs || {}), label);
  }
  function pageHead(title, sub, actions) {
    return el('div', { class: 'page-head' },
      el('div', null, el('h1', { tabindex: '-1', text: title }), sub ? el('p', { class: 'page-sub', text: sub }) : null),
      actions ? el('div', { class: 'page-actions' }, actions) : null);
  }
  function bar(pct) { var b = el('div', { class: 'bar' }, el('span')); b.firstChild.style.width = Math.max(0, Math.min(100, pct)) + '%'; return b; }
  function empty(msg) { return el('div', { class: 'empty card' }, el('div', { class: 'empty-ico', text: '🗂️' }), el('p', { text: msg })); }
  function nameField() {
    if (!C.teacher.studentName) return null;
    var input = el('input', { type: 'text', class: 'input', placeholder: 'Type your name', value: S.name || '', 'aria-label': 'Your name' });
    input.addEventListener('input', function () { S.name = input.value; persist(); });
    return el('label', { class: 'name-field' }, el('span', { text: 'Your name' }), input);
  }
  function stamp() {
    if (!C.teacher.studentName) return null;
    return el('p', { class: 'stamp' }, (S.name ? S.name + ' · ' : '') + new Date().toLocaleString());
  }
  function resultCard(pct, got, max, extra) {
    var msg = pct >= 90 ? ['Outstanding! 🏆', 'You really know this.'] : pct >= 75 ? ['Great work! 🌟', 'Nearly there. Review the few you missed.'] :
      pct >= 50 ? ['Good effort 💪', 'Go over the ones you missed, then try again.'] : ['Keep going 🌱', 'Every try helps it stick. Review and have another go.'];
    if (pct >= 80) { celebrate(); sound('done'); }
    return el('div', { class: 'result card' },
      el('div', { class: 'result-ring', style: '--pct:' + pct }, el('span', { text: pct + '%' })),
      el('div', null, el('h2', { text: msg[0] }), el('p', { class: 'result-msg', text: 'You scored ' + got + ' out of ' + max + '. ' + msg[1] }), stamp(), extra || null));
  }
  function reviewList(items) {
    if (!items.length) return null;
    return el('div', { class: 'review-list' }, items.map(function (it) {
      return el('div', { class: 'review-item ' + (it.ok ? 'ok' : 'no') },
        el('div', { class: 'review-q' }, el('span', { class: 'mark', text: it.ok ? '✓' : '✗' }), it.q.question),
        !it.ok ? el('div', { class: 'review-a' }, it.given ? el('span', { class: 'given', text: 'Your answer: ' + it.given }) : el('span', { class: 'given', text: 'No answer' }),
          el('span', { class: 'correct', text: 'Answer: ' + it.q.answer })) : null,
        it.q.explanation ? el('p', { class: 'explain', text: it.q.explanation }) : null);
    }));
  }

  // ===================================================================
  // Tools
  // ===================================================================
  var TOOLS = {};
  var PLUGINS = [];
  function tool(def) { TOOLS[def.id] = def; }

  tool({ id: 'home', name: 'Home', icon: '🏠', has: function () { return true; }, render: renderHome });
  tool({ id: 'flashcards', name: 'Flashcards', icon: '🃏', desc: 'Flip, sort and master every key word.', has: function () { return D.vocab.length > 0; }, render: renderFlashcards });
  tool({ id: 'quiz', name: 'Quiz', icon: '❓', desc: 'Instant feedback with explanations.', has: function () { return D.questions.length > 0; }, render: renderQuiz });
  tool({ id: 'test', name: 'Practice test', icon: '⏱️', desc: 'Timed exam mode with a marked results page.', has: function () { return D.questions.length > 0; }, render: renderTest });
  tool({ id: 'match', name: 'Match up', icon: '🧩', desc: 'Pair words with meanings against the clock.', has: function () { return D.vocab.length >= 3; }, render: renderMatch });
  tool({ id: 'type', name: 'Type it', icon: '⌨️', desc: 'Read the meaning, type the word.', has: function () { return D.vocab.length > 0; }, render: renderType });
  tool({ id: 'speed', name: 'Speed round', icon: '⚡', desc: '60 seconds. How many can you get?', has: function () { return speedPool().length >= 3; }, render: renderSpeed });
  tool({ id: 'crossword', name: 'Crossword', icon: '✏️', desc: 'Solve a crossword made from your key words.', has: function () { return crosswordWords().length >= 3; }, render: renderCrossword });
  tool({ id: 'formulas', name: 'Formulas', icon: '📐', desc: 'Formula sheet plus cover-and-recall practice.', has: function () { return D.formulas.length > 0; }, render: renderFormulas });
  tool({ id: 'notes', name: 'Key notes', icon: '📝', desc: 'A clear summary to read and revise.', has: function () { return D.notes.length > 0; }, render: renderNotes });
  tool({ id: 'glossary', name: 'Glossary', icon: '🔎', desc: 'Search every word instantly.', has: function () { return D.vocab.length > 0; }, render: renderGlossary });
  tool({ id: 'review', name: 'Smart review', icon: '🧠', desc: 'Spaced repetition: tricky cards come back sooner.', has: function () { return D.vocab.length > 0; }, render: renderReview });
  tool({ id: 'helper', name: 'Ask', icon: '💡', desc: 'Ask a question. Answers come from your notes.', has: function () { return D.notes.length + D.vocab.length + D.formulas.length > 0; }, render: renderHelper });
  tool({ id: 'print', name: 'Worksheet', icon: '🖨️', desc: 'Printable questions with an answer key.', has: function () { return D.questions.length > 0; }, render: renderPrint });
  tool({ id: 'gallery', name: 'Photos', icon: '🖼️', desc: 'Your original notes and diagrams.', has: function () { return C.showPhotos && D.images.length > 0; }, render: renderGallery });

  function enabled() {
    var list = ['home'];
    arr(C.tools).forEach(function (id) { if (TOOLS[id] && !TOOLS[id].plugin && list.indexOf(id) < 0 && TOOLS[id].has()) list.push(id); });
    if (C.showPhotos && TOOLS.gallery.has() && list.indexOf('gallery') < 0) list.push('gallery');
    PLUGINS.forEach(function (id) { if (list.indexOf(id) < 0 && (!TOOLS[id].has || TOOLS[id].has())) list.push(id); });
    return list;
  }

  // ---------------- Home ----------------
  function renderHome(v) {
    var tools = enabled().filter(function (id) { return id !== 'home'; });
    var counts = [];
    if (D.vocab.length) counts.push(plural(D.vocab.length, 'word'));
    if (D.questions.length) counts.push(plural(D.questions.length, 'question'));
    if (D.formulas.length) counts.push(plural(D.formulas.length, 'formula').replace('formulas', 'formulas'));
    if (D.notes.length) counts.push(plural(D.notes.length, 'note section'));
    var welcome = C.welcome || ('Everything you need for ' + (D.topic || TITLE) + ', in one place. Pick a tool and start, and your progress saves as you go.');

    v.appendChild(el('section', { class: 'hero' },
      el('div', { class: 'hero-art', 'aria-hidden': 'true' }, el('span', { class: 'hero-icon', text: C.icon }), el('i'), el('i'), el('i')),
      el('div', { class: 'hero-body' },
        el('p', { class: 'eyebrow', text: [D.subject, D.level].filter(Boolean).join(' · ') || 'Study site' }),
        el('h1', { tabindex: '-1', text: TITLE }),
        C.tagline ? el('p', { class: 'tagline', text: C.tagline }) : null,
        el('p', { class: 'lead', text: welcome }),
        el('div', { class: 'chips' }, counts.map(function (c) { return el('span', { class: 'chip', text: c }); })),
        tools.length ? el('div', { class: 'hero-actions' },
          btn('Start studying →', 'btn-primary btn-lg', function () { go(tools[0]); }),
          tools.indexOf('quiz') >= 0 && tools[0] !== 'quiz' ? btn('Quick quiz', 'btn-ghost btn-lg', function () { go('quiz'); }) : null) : null)));

    if (str(C.teacher.instructions).trim()) {
      v.appendChild(el('div', { class: 'banner card' }, el('span', { class: 'banner-ico', text: '📌' }), el('div', null, el('strong', { text: 'From your teacher' }), el('p', { text: C.teacher.instructions }))));
    }

    if (tools.indexOf('helper') >= 0) {
      var q = el('input', { type: 'search', class: 'input', placeholder: 'Ask anything, e.g. "what does ' + (D.vocab[0] ? D.vocab[0].term.toLowerCase() : 'this') + ' mean?"', 'aria-label': 'Ask the study helper' });
      var form = el('form', { class: 'ask-box card', onsubmit: function (e) { e.preventDefault(); if (q.value.trim()) go('helper', { q: q.value.trim() }); } },
        el('span', { class: 'ask-ico', text: '💡' }), q, el('button', { class: 'btn btn-primary', type: 'submit', text: 'Ask' }));
      v.appendChild(form);
    }

    if (C.progress) {
      var known = D.vocab.filter(function (x) { return S.known[x.term]; }).length;
      var bestQuiz = Math.max.apply(null, [S.best.quiz || 0, S.best.test || 0]);
      var stats = [
        D.vocab.length ? stat('🎯', Math.round(known / D.vocab.length * 100) + '%', 'Words mastered', known / D.vocab.length * 100, known + ' of ' + D.vocab.length) : null,
        stat('🔥', String(S.streak.count || 0), 'Day streak', null, S.streak.day === today() ? 'Studied today ✓' : 'Study today to keep it going'),
        D.questions.length ? stat('🏅', (('quiz' in S.best) || ('test' in S.best) ? bestQuiz + '%' : '–'), 'Best quiz score', bestQuiz) : null,
        C.vibe === 'fun' ? stat('⭐', 'Lv ' + level(S.xp), S.xp + ' XP', ((S.xp - Math.pow(level(S.xp) - 1, 2) * 60) / (Math.pow(level(S.xp), 2) * 60 - Math.pow(level(S.xp) - 1, 2) * 60)) * 100) : null,
      ].filter(Boolean);
      v.appendChild(el('section', { class: 'stats' }, stats));
    }

    if (tools.length) {
      v.appendChild(el('h2', { class: 'section-title', text: 'Study tools' }));
      v.appendChild(el('section', { class: 'tiles' }, tools.map(function (id, i) {
        var t = TOOLS[id];
        var best = id in S.best ? 'Best: ' + S.best[id] + '%' : null;
        if (id === 'flashcards' && D.vocab.length) best = D.vocab.filter(function (x) { return S.known[x.term]; }).length + '/' + D.vocab.length + ' known';
        if (id === 'review') best = dueCards().length + ' due today';
        return el('button', { class: 'tile', type: 'button', style: '--i:' + i, onclick: function () { go(id); } },
          el('span', { class: 'tile-ico', text: t.icon || '✨' }),
          el('span', { class: 'tile-name', text: t.name }),
          el('span', { class: 'tile-desc', text: t.desc || t.description || '' }),
          best ? el('span', { class: 'tile-meta', text: best }) : null);
      })));
    }
  }
  function stat(ico, val, label, pct, sub) {
    return el('div', { class: 'stat card' }, el('div', { class: 'stat-top' }, el('span', { class: 'stat-ico', text: ico }), el('span', { class: 'stat-val', text: val })),
      el('div', { class: 'stat-label', text: label }), pct != null ? bar(pct) : null, sub ? el('div', { class: 'stat-sub', text: sub }) : null);
  }

  // ---------------- Flashcards ----------------
  function renderFlashcards(v) {
    var filter = 'all', order = D.vocab.map(function (_, i) { return i; }), pos = 0, flipped = false;
    var deckFn = function () { return order.filter(function (i) { return filter === 'all' || !S.known[D.vocab[i].term]; }); };
    var deck = deckFn();
    var seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Which cards' });
    var counter = el('span', { class: 'muted' }), knownTxt = el('span', { class: 'muted' }), progress = el('div');
    var front = el('div', { class: 'face front' }), back = el('div', { class: 'face back' });
    var card = el('button', { class: 'flashcard', type: 'button', 'aria-live': 'polite', onclick: flip }, el('div', { class: 'flash-inner' }, front, back));
    var stage = el('div', { class: 'fc-stage' });

    function segBtns() {
      seg.textContent = '';
      var learning = D.vocab.filter(function (x) { return !S.known[x.term]; }).length;
      [['all', 'All (' + D.vocab.length + ')'], ['learning', 'Still learning (' + learning + ')']].forEach(function (o) {
        seg.appendChild(el('button', { type: 'button', class: filter === o[0] ? 'on' : '', text: o[1], onclick: function () { filter = o[0]; deck = deckFn(); pos = 0; flipped = false; segBtns(); show(); } }));
      });
    }
    function show() {
      stage.textContent = '';
      if (!deck.length) {
        stage.appendChild(el('div', { class: 'card done-card' }, el('div', { class: 'big-emoji', text: '🎉' }), el('h2', { text: 'You know every card!' }),
          el('p', { class: 'muted', text: 'Try the quiz, or start the deck again to keep it fresh.' }),
          el('div', { class: 'row center' }, btn('Show all cards', 'btn-primary', function () { filter = 'all'; deck = deckFn(); pos = 0; segBtns(); show(); }))));
        return;
      }
      if (pos >= deck.length) {
        var learning = D.vocab.filter(function (x) { return !S.known[x.term]; }).length;
        touchStreak();
        if (learning === 0) celebrate();
        stage.appendChild(el('div', { class: 'card done-card' }, el('div', { class: 'big-emoji', text: learning ? '💪' : '🏆' }),
          el('h2', { text: 'Round complete!' }),
          el('p', { class: 'muted', text: 'You know ' + (D.vocab.length - learning) + ' of ' + D.vocab.length + ' words.' }),
          el('div', { class: 'row center' },
            learning ? btn('Practise the ' + learning + ' still learning', 'btn-primary', function () { filter = 'learning'; deck = deckFn(); pos = 0; segBtns(); show(); }) : null,
            btn('Start again', 'btn-ghost', function () { pos = 0; deck = deckFn(); show(); }))));
        segBtns();
        return;
      }
      var item = D.vocab[deck[pos]];
      flipped = false;
      card.classList.remove('flipped');
      front.textContent = ''; back.textContent = '';
      front.appendChild(el('span', { class: 'face-label', text: 'Word' }));
      front.appendChild(el('span', { class: 'face-term', text: item.term }));
      front.appendChild(el('span', { class: 'face-hint', text: 'Tap to flip' }));
      back.appendChild(el('span', { class: 'face-label', text: 'Meaning' }));
      back.appendChild(el('span', { class: 'face-def', text: item.definition }));
      if (item.example) back.appendChild(el('span', { class: 'face-ex', text: item.example }));
      if (S.known[item.term]) front.appendChild(el('span', { class: 'known-tag', text: '✓ Known' }));
      counter.textContent = 'Card ' + (pos + 1) + ' of ' + deck.length;
      var known = D.vocab.filter(function (x) { return S.known[x.term]; }).length;
      knownTxt.textContent = known + ' known';
      progress.textContent = '';
      progress.appendChild(bar((pos) / deck.length * 100));
      stage.appendChild(el('div', { class: 'fc-meta' }, counter, knownTxt));
      stage.appendChild(progress);
      stage.appendChild(card);
      var extras = el('div', { class: 'fc-extras' }, speakBtn(item.term + '. ' + item.definition),
        TOOLS.helper.has() && enabled().indexOf('helper') >= 0 ? el('button', { class: 'link-btn', type: 'button', text: '💡 Explain more', onclick: function () { go('helper', { q: item.term }); } }) : null);
      stage.appendChild(extras);
      stage.appendChild(el('div', { class: 'fc-controls' },
        el('button', { class: 'icon-btn round', type: 'button', 'aria-label': 'Previous card', text: '←', onclick: function () { if (pos > 0) { pos--; show(); } } }),
        btn('Still learning', 'btn-ghost', function () { mark(false); }),
        btn('Know it ✓', 'btn-primary', function () { mark(true); }),
        el('button', { class: 'icon-btn round', type: 'button', 'aria-label': 'Next card', text: '→', onclick: function () { pos++; show(); } })));
    }
    function flip() { flipped = !flipped; card.classList.toggle('flipped', flipped); sound('click'); }
    function mark(knowIt) {
      var item = D.vocab[deck[pos]];
      if (knowIt) { if (!S.known[item.term]) addXP(3); S.known[item.term] = true; sound('right'); }
      else { delete S.known[item.term]; }
      persist(); pos++; show();
    }
    function key(e) {
      if (/INPUT|TEXTAREA|SELECT/.test((e.target || {}).tagName || '')) return;
      if (e.key === ' ' || e.key === 'Enter') { if (e.target === card) return; e.preventDefault(); flip(); }
      else if (e.key === 'ArrowRight') { pos++; show(); }
      else if (e.key === 'ArrowLeft' && pos > 0) { pos--; show(); }
    }
    v.appendChild(pageHead('Flashcards', 'Tap the card (or press Space) to flip. Use ← → to move.',
      [seg, btn('🔀 Shuffle', 'btn-ghost btn-sm', function () { order = shuffle(order); deck = deckFn(); pos = 0; show(); })]));
    v.appendChild(stage);
    segBtns(); show();
    document.addEventListener('keydown', key);
    return function () { document.removeEventListener('keydown', key); };
  }

  // ---------------- Quiz ----------------
  function renderQuiz(v) {
    v.appendChild(pageHead('Quiz', 'One question at a time, with instant feedback.'));
    var box = el('div', { class: 'quiz-box' });
    v.appendChild(box);
    run(shuffle(D.questions).slice(0, Math.min(Number(C.quizLength) || 10, D.questions.length)));

    function run(list) {
      var i = 0, got = 0, streak = 0, log = [];
      next();
      function next() {
        box.textContent = '';
        if (i >= list.length) return finish();
        var q = list[i];
        var feedback = el('div', { class: 'feedback', 'aria-live': 'polite' });
        var nextBtn = btn(i + 1 < list.length ? 'Next question →' : 'See my score →', 'btn-primary next-btn', function () { i++; next(); });
        nextBtn.hidden = true;
        var answerArea;
        function done(ok, given, close) {
          log.push({ q: q, ok: ok, given: given });
          if (ok) { got++; streak++; addXP(5); sound('right'); } else { streak = 0; sound('wrong'); }
          feedback.className = 'feedback ' + (ok ? 'good' : 'bad');
          feedback.appendChild(el('strong', { text: ok ? (close ? '✓ Correct (check the spelling: ' + q.answer + ')' : pick(['✓ Correct!', '✓ Nailed it!', '✓ Spot on!'])) : '✗ Not quite. The answer is: ' + q.answer }));
          if (ok && streak >= 3 && C.vibe !== 'calm') feedback.appendChild(el('span', { class: 'streak', text: ' 🔥 ' + streak + ' in a row' }));
          if (q.explanation) feedback.appendChild(el('p', { class: 'explain', text: q.explanation }));
          nextBtn.hidden = false; nextBtn.focus();
          score.textContent = 'Score: ' + got;
        }
        if (q.type === 'short_answer') {
          var input = el('input', { type: 'text', class: 'input', placeholder: 'Type your answer', 'aria-label': 'Your answer', autocomplete: 'off' });
          var submit;
          var check = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Check' });
          answerArea = el('form', { class: 'short-row', onsubmit: function (e) { e.preventDefault(); submit(); } }, input, check);
          setTimeout(function () { input.focus(); }, 30);
          submit = function () {
            if (!input.value.trim() || check.disabled) return;
            var r = checkAnswer(input.value, q.answer);
            input.disabled = true; check.disabled = true;
            input.classList.add(r === 'no' ? 'wrong' : 'right');
            done(r !== 'no', input.value, r === 'close');
          };
        } else {
          var opts = q.type === 'true_false' ? ['True', 'False'] : shuffle(q.choices);
          answerArea = el('div', { class: 'options' }, opts.map(function (o, k) {
            return el('button', { class: 'option', type: 'button', onclick: function (e) {
              var b = e.currentTarget, ok = o === q.answer;
              Array.prototype.forEach.call(answerArea.children, function (x) {
                x.disabled = true;
                if (x.dataset.v === q.answer) x.classList.add('correct');
                else if (x !== b) x.classList.add('dim');
              });
              if (!ok) b.classList.add('wrong');
              done(ok, o);
            }, 'data-v': o }, el('span', { class: 'opt-key', text: q.type === 'true_false' ? (o === 'True' ? '✓' : '✗') : String.fromCharCode(65 + k) }), el('span', { text: o }));
          }));
        }
        var score = el('span', { class: 'muted', text: 'Score: ' + got });
        box.appendChild(el('div', { class: 'q-card card' },
          el('div', { class: 'q-meta' }, el('span', { text: 'Question ' + (i + 1) + ' of ' + list.length }), score),
          bar(i / list.length * 100),
          el('span', { class: 'badge', text: { multiple_choice: 'Multiple choice', true_false: 'True or false', short_answer: 'Short answer' }[q.type] }),
          el('h2', { class: 'q-text', text: q.question }), speakBtn(q.question),
          answerArea, feedback, el('div', { class: 'row end' }, nextBtn)));
      }
      function finish() {
        var pct = recordScore('quiz', got, list.length);
        var missed = log.filter(function (x) { return !x.ok; });
        box.appendChild(resultCard(pct, got, list.length, nameField()));
        box.appendChild(el('div', { class: 'row center gap' },
          missed.length ? btn('Retry the ' + missed.length + ' I missed', 'btn-primary', function () { run(shuffle(missed.map(function (m) { return m.q; }))); }) : null,
          btn('New quiz', missed.length ? 'btn-ghost' : 'btn-primary', function () { run(shuffle(D.questions).slice(0, Math.min(Number(C.quizLength) || 10, D.questions.length))); })));
        if (log.length) { box.appendChild(el('h3', { class: 'section-title', text: 'Review' })); box.appendChild(reviewList(log)); }
      }
    }
  }
  function pick(list) { return list[Math.floor(Math.random() * list.length)]; }

  // ---------------- Practice test ----------------
  function renderTest(v) {
    var timer = null;
    var list = D.questions.slice(0, 40);
    var minutes = Math.max(1, Number(C.testMinutes) || 15);
    function intro() {
      v.textContent = '';
      v.appendChild(pageHead('Practice test', 'Exam conditions: no hints until you hand it in.'));
      v.appendChild(el('div', { class: 'card intro-card' },
        el('div', { class: 'big-emoji', text: '⏱️' }),
        el('h2', { text: plural(list.length, 'question') + ' · ' + minutes + ' minutes' }),
        el('p', { class: 'muted', text: 'Answer everything, then hand it in to see your mark. It hands itself in when time runs out.' }),
        'test' in S.best ? el('p', { class: 'chip', text: 'Your best: ' + S.best.test + '%' }) : null,
        nameField(),
        btn('Start the test', 'btn-primary btn-lg', start)));
    }
    function start() {
      v.textContent = '';
      var qs = shuffle(list), answers = {}, left = minutes * 60, t0 = Date.now();
      var timeEl = el('strong', { class: 'time', text: fmtTime(left) }), answeredEl = el('span', { class: 'muted' });
      var warn = el('div', { class: 'warn-box', hidden: true });
      var submitBtn = btn('Hand it in', 'btn-primary', function () {
        var unanswered = qs.length - Object.keys(answers).filter(function (k) { return str(answers[k]).trim(); }).length;
        if (unanswered && warn.hidden) {
          warn.hidden = false; warn.textContent = '';
          warn.appendChild(el('span', { text: plural(unanswered, 'question') + ' still blank. Hand in anyway?' }));
          warn.appendChild(btn('Yes, hand it in', 'btn-sm btn-primary', function () { finish(false); }));
          warn.appendChild(btn('Keep going', 'btn-sm btn-ghost', function () { warn.hidden = true; }));
          return;
        }
        finish(false);
      });
      function count() { answeredEl.textContent = Object.keys(answers).filter(function (k) { return str(answers[k]).trim(); }).length + ' / ' + qs.length + ' answered'; }
      v.appendChild(el('div', { class: 'timer-bar card' }, el('span', { text: '⏱️' }), timeEl, answeredEl, el('span', { class: 'spacer' }), submitBtn));
      v.appendChild(warn);
      qs.forEach(function (q, n) {
        var body;
        if (q.type === 'short_answer') {
          var inp = el('input', { type: 'text', class: 'input', placeholder: 'Your answer', 'aria-label': 'Answer to question ' + (n + 1), autocomplete: 'off' });
          inp.addEventListener('input', function () { answers[n] = inp.value; count(); });
          body = inp;
        } else {
          var name = 'tq' + n;
          body = el('div', { class: 'options compact', role: 'radiogroup' }, (q.type === 'true_false' ? ['True', 'False'] : shuffle(q.choices)).map(function (o) {
            var r = el('input', { type: 'radio', name: name, value: o });
            r.addEventListener('change', function () { answers[n] = o; count(); });
            return el('label', { class: 'option radio' }, r, el('span', { text: o }));
          }));
        }
        v.appendChild(el('div', { class: 'test-q card' }, el('div', { class: 'q-meta' }, el('span', { text: 'Question ' + (n + 1) })), el('h3', { class: 'q-text', text: q.question }), body));
      });
      v.appendChild(el('div', { class: 'row end' }, btn('Hand it in', 'btn-primary btn-lg', function () { submitBtn.click(); window.scrollTo({ top: 0, behavior: 'smooth' }); })));
      count();
      timer = setInterval(function () {
        left = minutes * 60 - (Date.now() - t0) / 1000;
        timeEl.textContent = fmtTime(left);
        timeEl.classList.toggle('low', left < 60);
        if (left <= 0) finish(true);
      }, 500);
      function finish(timeUp) {
        clearInterval(timer); timer = null;
        var log = qs.map(function (q, n) {
          var given = str(answers[n]);
          var ok = q.type === 'short_answer' ? checkAnswer(given, q.answer) !== 'no' : given === q.answer;
          return { q: q, ok: ok, given: given };
        });
        var got = log.filter(function (x) { return x.ok; }).length;
        var pct = recordScore('test', got, qs.length);
        var used = Math.min(minutes * 60, (Date.now() - t0) / 1000);
        v.textContent = '';
        v.appendChild(pageHead(timeUp ? "Time's up!" : 'Test results', 'Time used: ' + fmtTime(used) + ' of ' + minutes + ':00',
          [btn('🖨️ Print', 'btn-ghost btn-sm', function () { window.print(); }), btn('Try again', 'btn-primary btn-sm', intro)]));
        v.appendChild(resultCard(pct, got, qs.length, el('p', { class: 'grade', text: 'Grade: ' + (pct >= 90 ? 'Excellent' : pct >= 75 ? 'Great' : pct >= 60 ? 'Good' : pct >= 40 ? 'Getting there' : 'Keep practising') })));
        v.appendChild(reviewList(log));
      }
    }
    intro();
    return function () { if (timer) clearInterval(timer); };
  }

  // ---------------- Match up ----------------
  function renderMatch(v) {
    var timer = null;
    function intro() {
      v.textContent = '';
      v.appendChild(pageHead('Match up', 'Pair each word with its meaning as fast as you can.'));
      v.appendChild(el('div', { class: 'card intro-card' }, el('div', { class: 'big-emoji', text: '🧩' }),
        el('h2', { text: 'Rounds of 6 pairs' }),
        el('p', { class: 'muted', text: 'Tap a word, then tap its meaning. Wrong pairs add a 3-second penalty.' }),
        S.best.matchTime ? el('p', { class: 'chip', text: 'Best time: ' + fmtTime(S.best.matchTime) }) : null,
        btn('Start', 'btn-primary btn-lg', play)));
    }
    function play() {
      var all = shuffle(D.vocab).slice(0, 24), rounds = [];
      for (var i = 0; i < all.length; i += 6) rounds.push(all.slice(i, i + 6));
      if (rounds.length > 1 && rounds[rounds.length - 1].length < 3) { var last = rounds.pop(); rounds[rounds.length - 1] = rounds[rounds.length - 1].concat(last); }
      var r = 0, mistakes = 0, t0 = Date.now(), matched = 0;
      var clock = el('strong', { class: 'time' }), info = el('span', { class: 'muted' });
      timer = setInterval(function () { clock.textContent = fmtTime((Date.now() - t0) / 1000 + mistakes * 3); }, 250);
      round();
      function round() {
        v.textContent = '';
        var pairs = rounds[r], left = shuffle(pairs), right = shuffle(pairs), sel = null, done = 0;
        info.textContent = 'Round ' + (r + 1) + ' of ' + rounds.length + ' · ' + plural(mistakes, 'mistake');
        v.appendChild(pageHead('Match up', null, [el('span', { class: 'pill' }, '⏱️ ', clock), info]));
        var colA = el('div', { class: 'match-col' }), colB = el('div', { class: 'match-col' });
        function pickItem(b) {
          if (b.classList.contains('matched')) return;
          if (!sel || sel.dataset.side === b.dataset.side) {
            if (sel) sel.classList.remove('sel');
            sel = b; b.classList.add('sel'); return;
          }
          if (sel.dataset.term === b.dataset.term) {
            [sel, b].forEach(function (x) { x.classList.remove('sel'); x.classList.add('matched'); x.disabled = true; });
            sel = null; done++; matched++; sound('right');
            if (done === pairs.length) setTimeout(function () { r++; if (r < rounds.length) round(); else finish(); }, 450);
          } else {
            mistakes++; sound('wrong');
            info.textContent = 'Round ' + (r + 1) + ' of ' + rounds.length + ' · ' + plural(mistakes, 'mistake');
            var a = sel; a.classList.remove('sel'); sel = null;
            [a, b].forEach(function (x) { x.classList.add('shake'); setTimeout(function () { x.classList.remove('shake'); }, 450); });
          }
        }
        left.forEach(function (p) { colA.appendChild(el('button', { class: 'match-item term', type: 'button', 'data-term': p.term, 'data-side': 'a', text: p.term, onclick: function (e) { pickItem(e.currentTarget); } })); });
        right.forEach(function (p) {
          var d = p.definition.length > 110 ? p.definition.slice(0, 107) + '…' : p.definition;
          colB.appendChild(el('button', { class: 'match-item def', type: 'button', 'data-term': p.term, 'data-side': 'b', title: p.definition, text: d, onclick: function (e) { pickItem(e.currentTarget); } }));
        });
        v.appendChild(el('div', { class: 'match-grid' }, colA, colB));
      }
      function finish() {
        clearInterval(timer); timer = null;
        var total = Math.round((Date.now() - t0) / 1000 + mistakes * 3);
        var best = !S.best.matchTime || total < S.best.matchTime;
        if (best) S.best.matchTime = total;
        recordScore('match', matched, matched + mistakes);
        v.textContent = '';
        v.appendChild(pageHead('Match up', null));
        if (best) celebrate();
        v.appendChild(el('div', { class: 'card intro-card' }, el('div', { class: 'big-emoji', text: best ? '🏆' : '🧩' }),
          el('h2', { text: (best ? 'New best time! ' : 'Done! ') + fmtTime(total) }),
          el('p', { class: 'muted', text: plural(matched, 'pair') + ' matched with ' + plural(mistakes, 'mistake') + '.' }),
          el('div', { class: 'row center' }, btn('Play again', 'btn-primary', play), btn('Back', 'btn-ghost', intro))));
      }
    }
    intro();
    return function () { if (timer) clearInterval(timer); };
  }

  // ---------------- Type it ----------------
  function renderType(v) {
    v.appendChild(pageHead('Type it', 'Read the meaning and type the word. Hints are there if you need them.'));
    var box = el('div');
    v.appendChild(box);
    start();
    function start() {
      var list = shuffle(D.vocab).slice(0, Math.min(Number(C.quizLength) || 10, D.vocab.length)), i = 0, got = 0;
      next();
      function next() {
        box.textContent = '';
        if (i >= list.length) {
          var pct = recordScore('type', got, list.length);
          box.appendChild(resultCard(pct, got, list.length));
          box.appendChild(el('div', { class: 'row center' }, btn('Go again', 'btn-primary', start)));
          return;
        }
        var item = list[i], hints = 0, answered = false;
        var re = new RegExp(item.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        var input = el('input', { type: 'text', class: 'input big', placeholder: 'Type the word', 'aria-label': 'The word', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
        var hintEl = el('div', { class: 'hint-letters', 'aria-live': 'polite' });
        var feedback = el('div', { class: 'feedback', 'aria-live': 'polite' });
        var nextBtn = btn(i + 1 < list.length ? 'Next →' : 'See my score →', 'btn-primary', function () { i++; next(); });
        nextBtn.hidden = true;
        function showHint() {
          hints = Math.min(item.term.length, hints + 1);
          hintEl.textContent = item.term.split('').map(function (ch, k) { return k < hints || ch === ' ' ? ch : '_'; }).join(' ');
        }
        function check() {
          if (answered || !input.value.trim()) return;
          answered = true;
          var r = checkAnswer(input.value, item.term), ok = r !== 'no';
          if (ok) { got++; addXP(hints ? 2 : 5); sound('right'); } else sound('wrong');
          input.disabled = true;
          input.classList.add(ok ? 'right' : 'wrong');
          feedback.className = 'feedback ' + (ok ? 'good' : 'bad');
          feedback.appendChild(el('strong', { text: ok ? (r === 'close' ? '✓ Close enough! It\'s spelled: ' + item.term : '✓ Correct!') : '✗ It was: ' + item.term }));
          nextBtn.hidden = false; nextBtn.focus();
        }
        box.appendChild(el('div', { class: 'card q-card' },
          el('div', { class: 'q-meta' }, el('span', { text: (i + 1) + ' of ' + list.length }), el('span', { text: 'Score: ' + got })),
          bar(i / list.length * 100),
          el('span', { class: 'badge', text: 'What\'s the word?' }),
          el('h2', { class: 'q-text', text: item.definition }),
          item.example ? el('p', { class: 'muted example', text: '"' + item.example.replace(re, '_____') + '"' }) : null,
          hintEl,
          el('form', { class: 'short-row', onsubmit: function (e) { e.preventDefault(); check(); } }, input, el('button', { class: 'btn btn-primary', type: 'submit', text: 'Check' })),
          el('div', { class: 'row' }, btn('💡 Hint', 'btn-ghost btn-sm', showHint), btn('Skip', 'btn-ghost btn-sm', function () { if (!answered) { input.value = ''; answered = true; input.disabled = true; feedback.className = 'feedback bad'; feedback.appendChild(el('strong', { text: 'It was: ' + item.term })); nextBtn.hidden = false; nextBtn.focus(); } })),
          feedback, el('div', { class: 'row end' }, nextBtn)));
        setTimeout(function () { input.focus(); }, 30);
      }
    }
  }

  // ---------------- Speed round ----------------
  function speedPool() {
    var pool = D.questions.filter(function (q) { return q.type !== 'short_answer'; }).map(function (q) { return { question: q.question, choices: q.type === 'true_false' ? ['True', 'False'] : q.choices, answer: q.answer }; });
    if (D.vocab.length >= 4) {
      D.vocab.forEach(function (v) {
        var others = shuffle(D.vocab.filter(function (x) { return x.term !== v.term; })).slice(0, 3).map(function (x) { return x.term; });
        pool.push({ question: 'Which word means: "' + v.definition + '"', choices: others.concat([v.term]), answer: v.term });
      });
    }
    return pool;
  }
  function renderSpeed(v) {
    var timer = null;
    function intro() {
      v.textContent = '';
      v.appendChild(pageHead('Speed round', 'As many as you can in 60 seconds. Go with your gut!'));
      v.appendChild(el('div', { class: 'card intro-card' }, el('div', { class: 'big-emoji', text: '⚡' }),
        el('h2', { text: '60 seconds on the clock' }),
        el('p', { class: 'muted', text: 'Right answers in a row build a combo.' }),
        S.best.speedScore ? el('p', { class: 'chip', text: 'High score: ' + S.best.speedScore }) : null,
        btn('Go!', 'btn-primary btn-lg', play)));
    }
    function play() {
      var pool = shuffle(speedPool()), i = 0, pts = 0, right = 0, tries = 0, combo = 0, t0 = Date.now();
      v.textContent = '';
      var clock = el('strong', { class: 'time', text: '1:00' }), ptsEl = el('strong', { text: '0' }), comboEl = el('span', { class: 'combo' });
      var area = el('div', { class: 'speed-area' });
      v.appendChild(el('div', { class: 'timer-bar card' }, el('span', { text: '⚡' }), clock, el('span', { class: 'spacer' }), comboEl, el('span', { class: 'muted', text: 'Points' }), ptsEl));
      v.appendChild(area);
      timer = setInterval(function () {
        var left = 60 - (Date.now() - t0) / 1000;
        clock.textContent = fmtTime(left);
        clock.classList.toggle('low', left < 10);
        if (left <= 0) finish();
      }, 200);
      show();
      function show() {
        if (i >= pool.length) { pool = shuffle(pool); i = 0; }
        var q = pool[i];
        area.textContent = '';
        area.appendChild(el('div', { class: 'card q-card speed-card' }, el('h2', { class: 'q-text', text: q.question }),
          el('div', { class: 'options' }, shuffle(q.choices).map(function (o) {
            return el('button', { class: 'option', type: 'button', text: o, onclick: function () {
              tries++;
              if (o === q.answer) { right++; combo++; pts += combo >= 3 ? 2 : 1; sound('right'); area.firstChild.classList.add('flash-good'); }
              else { combo = 0; sound('wrong'); area.firstChild.classList.add('flash-bad'); }
              ptsEl.textContent = pts;
              comboEl.textContent = combo >= 3 ? '🔥 Combo ×2' : '';
              i++; setTimeout(show, 160);
            } });
          }))));
      }
      function finish() {
        clearInterval(timer); timer = null;
        var best = !S.best.speedScore || pts > S.best.speedScore;
        if (best) S.best.speedScore = pts;
        recordScore('speed', right, Math.max(1, tries));
        v.textContent = '';
        v.appendChild(pageHead('Speed round', null));
        if (best && pts) celebrate();
        v.appendChild(el('div', { class: 'card intro-card' }, el('div', { class: 'big-emoji', text: best && pts ? '🏆' : '⚡' }),
          el('h2', { text: (best && pts ? 'New high score: ' : 'You scored ') + pts }),
          el('p', { class: 'muted', text: right + ' right out of ' + tries + ' tries.' }),
          el('div', { class: 'row center' }, btn('Play again', 'btn-primary', play), btn('Back', 'btn-ghost', intro))));
      }
    }
    intro();
    return function () { if (timer) clearInterval(timer); };
  }

  // ---------------- Crossword ----------------
  function crosswordWords() {
    return D.vocab.map(function (x) {
      var answer = x.term.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z]/g, '');
      var parts = x.term.trim().split(/[\s-]+/).map(function (p) { return p.replace(/[^A-Za-zÀ-ɏ]/g, '').length; }).filter(Boolean);
      return { answer: answer, clue: x.definition, term: x.term, pattern: parts.join(', ') };
    }).filter(function (w) { return w.answer.length >= 3 && w.answer.length <= 14; });
  }
  /** Lays words on a grid so they cross. Returns { words: [{answer, clue, row, col, dir, num}], rows, cols }. */
  function buildCrossword(list) {
    var best = null;
    for (var attempt = 0; attempt < 40; attempt++) {
      var words = attempt === 0 ? list.slice().sort(function (a, b) { return b.answer.length - a.answer.length; }) : shuffle(list);
      var grid = {}, placed = [];
      var key = function (r, c) { return r + ',' + c; };
      var fits = function (w, r, c, dir) {
        var dr = dir === 'down' ? 1 : 0, dc = dir === 'across' ? 1 : 0, hits = 0;
        if (grid[key(r - dr, c - dc)] || grid[key(r + dr * w.length, c + dc * w.length)]) return -1;
        for (var i = 0; i < w.length; i++) {
          var rr = r + dr * i, cc = c + dc * i, cell = grid[key(rr, cc)];
          if (cell) { if (cell.ch !== w[i] || cell[dir]) return -1; hits++; }
          else if (grid[key(rr + dc, cc + dr)] || grid[key(rr - dc, cc - dr)]) return -1;
        }
        return hits;
      };
      var put = function (w, r, c, dir) {
        var dr = dir === 'down' ? 1 : 0, dc = dir === 'across' ? 1 : 0;
        for (var i = 0; i < w.answer.length; i++) {
          var k = key(r + dr * i, c + dc * i);
          grid[k] = grid[k] || { ch: w.answer[i] };
          grid[k][dir] = true;
        }
        placed.push({ answer: w.answer, clue: w.clue, pattern: w.pattern, term: w.term, row: r, col: c, dir: dir });
      };
      words.slice(0, 14).forEach(function (w, n) {
        if (n === 0) { put(w, 0, 0, 'across'); return; }
        var options = [];
        placed.forEach(function (p) {
          for (var i = 0; i < p.answer.length; i++) {
            for (var j = 0; j < w.answer.length; j++) {
              if (p.answer[i] !== w.answer[j]) continue;
              var dir = p.dir === 'across' ? 'down' : 'across';
              var r = p.dir === 'across' ? p.row - j : p.row + i;
              var c = p.dir === 'across' ? p.col + i : p.col - j;
              var hits = fits(w.answer, r, c, dir);
              if (hits > 0) options.push({ r: r, c: c, dir: dir, hits: hits });
            }
          }
        });
        if (!options.length) return;
        options.sort(function (a, b) { return b.hits - a.hits || Math.random() - 0.5; });
        put(w, options[0].r, options[0].c, options[0].dir);
      });
      var rs = Object.keys(grid).map(function (k) { return +k.split(',')[0]; }), cs = Object.keys(grid).map(function (k) { return +k.split(',')[1]; });
      var minR = Math.min.apply(null, rs), minC = Math.min.apply(null, cs);
      var rows = Math.max.apply(null, rs) - minR + 1, cols = Math.max.apply(null, cs) - minC + 1;
      var scoreVal = placed.length * 100 - rows * cols * 0.5 - Math.abs(rows - cols) * 2;
      if (!best || scoreVal > best.score) {
        best = { score: scoreVal, rows: rows, cols: cols, words: placed.map(function (p) { return Object.assign({}, p, { row: p.row - minR, col: p.col - minC }); }) };
      }
      if (best.words.length === Math.min(14, list.length) && attempt > 10) break;
    }
    var starts = {};
    best.words.forEach(function (w) { starts[w.row + ',' + w.col] = true; });
    var num = 0, numbers = {};
    for (var r = 0; r < best.rows; r++) for (var c = 0; c < best.cols; c++) if (starts[r + ',' + c]) numbers[r + ',' + c] = ++num;
    best.words.forEach(function (w) { w.num = numbers[w.row + ',' + w.col]; });
    best.words.sort(function (a, b) { return a.num - b.num; });
    return best;
  }
  function renderCrossword(v) {
    var cw, cells, active = null, dir = 'across', solvedOnce = false;
    var gridEl = el('div', { class: 'cw-grid', role: 'grid', 'aria-label': 'Crossword' });
    var cluesEl = el('div', { class: 'cw-clues' });
    var status = el('div', { class: 'feedback', 'aria-live': 'polite' });
    v.appendChild(pageHead('Crossword', 'Tap a square or a clue, then type. Tap the same square again to switch between across and down.', [
      btn('🔀 New puzzle', 'btn-ghost btn-sm', make), btn('✓ Check', 'btn-primary btn-sm', check)]));
    v.appendChild(el('div', { class: 'cw-wrap' }, el('div', { class: 'cw-board card' }, gridEl, status), cluesEl));
    make();
    function make() {
      cw = buildCrossword(crosswordWords());
      cells = {};
      gridEl.textContent = '';
      gridEl.style.gridTemplateColumns = 'repeat(' + cw.cols + ', minmax(0, 1fr))';
      gridEl.style.maxWidth = Math.min(cw.cols * 46, 640) + 'px';
      var map = {};
      cw.words.forEach(function (w) {
        for (var i = 0; i < w.answer.length; i++) {
          var r = w.row + (w.dir === 'down' ? i : 0), c = w.col + (w.dir === 'across' ? i : 0), k = r + ',' + c;
          map[k] = map[k] || { ch: w.answer[i], words: [] };
          map[k].words.push(w);
        }
      });
      for (var r = 0; r < cw.rows; r++) {
        for (var c = 0; c < cw.cols; c++) {
          var k = r + ',' + c, m = map[k];
          if (!m) { gridEl.appendChild(el('div', { class: 'cw-cell block', 'aria-hidden': 'true' })); continue; }
          var start = cw.words.filter(function (w) { return w.row === r && w.col === c; })[0];
          var input = el('input', { class: 'cw-input', maxlength: '1', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Row ' + (r + 1) + ' column ' + (c + 1) });
          var cell = el('div', { class: 'cw-cell' }, start ? el('span', { class: 'cw-num', text: String(start.num) }) : null, input);
          cells[k] = { el: cell, input: input, ch: m.ch, words: m.words, r: r, c: c };
          wire(cells[k]);
          gridEl.appendChild(cell);
        }
      }
      cluesEl.textContent = '';
      ['across', 'down'].forEach(function (d) {
        var list = cw.words.filter(function (w) { return w.dir === d; });
        if (!list.length) return;
        cluesEl.appendChild(el('div', { class: 'cw-clue-group card' }, el('h3', { text: d === 'across' ? 'Across' : 'Down' }),
          el('ol', null, list.map(function (w) {
            var li = el('li', { class: 'cw-clue', 'data-id': w.num + d, tabindex: '0', onclick: function () { select(w); }, onkeydown: function (e) { if (e.key === 'Enter') select(w); } },
              el('strong', { text: w.num + '. ' }), w.clue + ' (' + w.pattern + ')');
            return li;
          }))));
      });
      status.className = 'feedback'; status.textContent = '';
      solvedOnce = false;
      var first = cw.words[0];
      if (first) select(first, true);
    }
    function wordCells(w) {
      var out = [];
      for (var i = 0; i < w.answer.length; i++) out.push(cells[(w.row + (w.dir === 'down' ? i : 0)) + ',' + (w.col + (w.dir === 'across' ? i : 0))]);
      return out;
    }
    function currentWord() {
      if (!active) return null;
      return active.words.filter(function (w) { return w.dir === dir; })[0] || active.words[0];
    }
    function paint() {
      Object.keys(cells).forEach(function (k) { cells[k].el.classList.remove('on-word', 'on-cell'); });
      Array.prototype.forEach.call(cluesEl.querySelectorAll('.cw-clue'), function (li) { li.classList.remove('on'); });
      var w = currentWord();
      if (!w) return;
      dir = w.dir;
      wordCells(w).forEach(function (c) { c.el.classList.add('on-word'); });
      active.el.classList.add('on-cell');
      var li = cluesEl.querySelector('[data-id="' + w.num + w.dir + '"]');
      if (li) li.classList.add('on');
    }
    function select(w, noFocus) {
      dir = w.dir;
      var list = wordCells(w);
      active = list.filter(function (c) { return !c.input.value; })[0] || list[0];
      paint();
      if (!noFocus) active.input.focus();
    }
    function move(step) {
      var w = currentWord(); if (!w) return;
      var list = wordCells(w), i = list.indexOf(active) + step;
      if (i >= 0 && i < list.length) { active = list[i]; active.input.focus(); paint(); }
    }
    function wire(cell) {
      cell.input.addEventListener('focus', function () { if (active !== cell) { active = cell; if (!cell.words.some(function (w) { return w.dir === dir; })) dir = cell.words[0].dir; } paint(); });
      cell.input.addEventListener('mousedown', function () { if (active === cell && cell.words.length > 1) { dir = dir === 'across' ? 'down' : 'across'; setTimeout(paint, 0); } });
      cell.input.addEventListener('input', function () {
        var val = cell.input.value.toUpperCase().replace(/[^A-Z]/g, '').slice(-1);
        cell.input.value = val;
        cell.el.classList.remove('bad', 'good');
        if (val) move(1);
        if (isFull()) check();
      });
      cell.input.addEventListener('keydown', function (e) {
        var k = e.key;
        if (k === 'Backspace' && !cell.input.value) { e.preventDefault(); move(-1); if (active) { active.input.value = ''; } }
        else if (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'ArrowUp' || k === 'ArrowDown') {
          e.preventDefault();
          var dr = k === 'ArrowDown' ? 1 : k === 'ArrowUp' ? -1 : 0, dc = k === 'ArrowRight' ? 1 : k === 'ArrowLeft' ? -1 : 0;
          var next = cells[(cell.r + dr) + ',' + (cell.c + dc)];
          if (next) { dir = dr ? 'down' : 'across'; next.input.focus(); }
        } else if (k === 'Enter') { e.preventDefault(); check(); }
      });
    }
    function isFull() { return Object.keys(cells).every(function (k) { return cells[k].input.value; }); }
    function check() {
      var right = 0, total = 0, filled = 0;
      Object.keys(cells).forEach(function (k) {
        var c = cells[k]; total++;
        if (!c.input.value) return;
        filled++;
        var ok = c.input.value === c.ch;
        if (ok) right++;
        c.el.classList.toggle('good', ok); c.el.classList.toggle('bad', !ok);
      });
      var wordsRight = cw.words.filter(function (w) { return wordCells(w).every(function (c) { return c.input.value === c.ch; }); }).length;
      if (right === total) {
        status.className = 'feedback good';
        status.textContent = '🎉 Solved! Every word is right.';
        if (!solvedOnce) { solvedOnce = true; recordScore('crossword', cw.words.length, cw.words.length); celebrate(); sound('done'); }
      } else {
        status.className = 'feedback ' + (filled ? 'bad' : '');
        status.textContent = filled ? wordsRight + ' of ' + cw.words.length + ' words right so far. Red squares need another look.' : 'Fill in some squares first.';
        if (filled) sound(right === filled ? 'right' : 'wrong');
      }
    }
  }

  // ---------------- Formulas ----------------
  function renderFormulas(v) {
    var practice = false, marks = {};
    var grid = el('div', { class: 'formula-grid' });
    var toggle = btn('🙈 Practice mode', 'btn-ghost btn-sm', function () { practice = !practice; marks = {}; toggle.textContent = practice ? '👀 Show all' : '🙈 Practice mode'; draw(); });
    var tally = el('div', { class: 'tally', 'aria-live': 'polite' });
    v.appendChild(pageHead('Formulas', 'Practice mode hides each formula. Say it in your head, then reveal.', [toggle]));
    v.appendChild(tally);
    v.appendChild(grid);
    draw();
    function draw() {
      grid.textContent = '';
      tally.textContent = '';
      D.formulas.forEach(function (f, i) {
        var math = el('div', { class: 'math', text: f.formula });
        var card = el('div', { class: 'formula-card card' }, el('h3', { text: f.name || 'Formula ' + (i + 1) }));
        if (practice && !(i in marks)) {
          var reveal = btn('Reveal formula', 'btn-ghost', function () {
            reveal.replaceWith(math, el('div', { class: 'row' },
              btn('✓ Got it', 'btn-sm btn-primary', function () { marks[i] = true; addXP(3); draw(); }),
              btn('✗ Missed', 'btn-sm btn-ghost', function () { marks[i] = false; draw(); })));
          });
          card.appendChild(reveal);
        } else {
          card.appendChild(math);
          if (practice) card.appendChild(el('span', { class: 'badge ' + (marks[i] ? 'good' : 'bad'), text: marks[i] ? '✓ Got it' : '✗ Missed' }));
        }
        if (f.meaning) card.appendChild(richText(f.meaning));
        grid.appendChild(card);
      });
      if (practice) {
        var n = Object.keys(marks).length, got = Object.keys(marks).filter(function (k) { return marks[k]; }).length;
        tally.appendChild(el('span', { class: 'chip', text: got + ' / ' + D.formulas.length + ' recalled' }));
        if (n === D.formulas.length) { var pct = recordScore('formulas', got, n); tally.appendChild(el('span', { class: 'chip', text: pct + '%' })); if (pct >= 80) celebrate(); }
      }
    }
  }

  // ---------------- Key notes ----------------
  function renderNotes(v) {
    var readCount = el('span', { class: 'chip' });
    function upd() { readCount.textContent = D.notes.filter(function (n) { return S.read[n.heading]; }).length + ' / ' + D.notes.length + ' read'; }
    v.appendChild(pageHead('Key notes', 'Read each section, then tick it off.', [readCount]));
    D.notes.forEach(function (n, i) {
      var body = el('div', { class: 'note-body' }, richText(n.text));
      var tick = el('input', { type: 'checkbox', checked: !!S.read[n.heading] });
      tick.addEventListener('change', function () { if (tick.checked) { S.read[n.heading] = true; addXP(2); touchStreak(); } else delete S.read[n.heading]; persist(); upd(); sec.classList.toggle('is-read', tick.checked); });
      var head = el('button', { class: 'note-head', type: 'button', 'aria-expanded': 'true', onclick: function () {
        var open = sec.classList.toggle('closed') === false; head.setAttribute('aria-expanded', String(open));
      } }, el('span', { class: 'note-num', text: String(i + 1) }), el('span', { class: 'note-title', text: n.heading || 'Section ' + (i + 1) }), el('span', { class: 'chev', text: '⌄' }));
      var sec = el('section', { class: 'note card' + (S.read[n.heading] ? ' is-read' : '') }, head, body,
        el('label', { class: 'read-tick' }, tick, ' I\'ve read this'));
      v.appendChild(sec);
    });
    upd();
  }

  // ---------------- Glossary ----------------
  function renderGlossary(v, params) {
    var input = el('input', { type: 'search', class: 'input', placeholder: 'Search ' + plural(D.vocab.length, 'word') + '…', 'aria-label': 'Search the glossary', value: params.get('q') || '' });
    var list = el('div', { class: 'gloss-list' });
    v.appendChild(pageHead('Glossary', null));
    v.appendChild(el('div', { class: 'gloss-search' }, input));
    v.appendChild(list);
    input.addEventListener('input', draw);
    draw();
    function draw() {
      var q = norm(input.value), words = q ? q.split(' ') : [];
      list.textContent = '';
      var items = D.vocab.slice().sort(function (a, b) { return a.term.localeCompare(b.term); }).filter(function (x) {
        var hay = norm(x.term + ' ' + x.definition + ' ' + x.example);
        return words.every(function (w) { return hay.indexOf(w) >= 0; });
      });
      if (!items.length) { list.appendChild(empty('No words match "' + input.value + '".')); return; }
      var letter = '';
      items.forEach(function (x) {
        var L = x.term.charAt(0).toUpperCase();
        if (L !== letter) { letter = L; list.appendChild(el('div', { class: 'gloss-letter', text: L })); }
        list.appendChild(el('div', { class: 'gloss-item card' },
          el('div', { class: 'gloss-term' }, el('strong', null, highlight(x.term, words)), speakBtn(x.term), S.known[x.term] ? el('span', { class: 'known-tag', text: '✓ Known' }) : null),
          el('p', null, highlight(x.definition, words)),
          x.example ? el('p', { class: 'muted example' }, highlight(x.example, words)) : null));
      });
    }
  }

  // ---------------- Smart review ----------------
  var GAPS = [0, 1, 2, 4, 8, 16, 32];
  function dueCards() {
    var t = today();
    return D.vocab.filter(function (x) { var r = S.review[x.term]; return !r || r.due <= t; });
  }
  function renderReview(v) {
    var queue = shuffle(dueCards()).slice(0, 30), done = 0;
    v.appendChild(pageHead('Smart review', 'Cards you find hard come back sooner. Easy ones wait longer.'));
    var box = el('div');
    v.appendChild(box);
    next();
    function next() {
      box.textContent = '';
      if (!queue.length) {
        touchStreak();
        if (done) celebrate();
        box.appendChild(el('div', { class: 'card intro-card' }, el('div', { class: 'big-emoji', text: '✅' }),
          el('h2', { text: done ? 'Done for today!' : 'All caught up!' }),
          el('p', { class: 'muted', text: done ? 'You reviewed ' + plural(done, 'card') + '. Come back tomorrow for the next batch.' : 'Nothing is due right now. Come back tomorrow.' }),
          btn('Review everything anyway', 'btn-ghost', function () { queue = shuffle(D.vocab); next(); })));
        return;
      }
      var item = queue[0];
      var answer = el('div', { class: 'review-answer', hidden: true },
        el('p', { class: 'face-def', text: item.definition }), item.example ? el('p', { class: 'muted example', text: item.example }) : null,
        el('div', { class: 'grade-row' },
          gradeBtn('Again', 'again', 0), gradeBtn('Hard', 'hard', 1), gradeBtn('Good', 'good', 2), gradeBtn('Easy', 'easy', 3)));
      var showBtn = btn('Show answer', 'btn-primary btn-lg', function () { answer.hidden = false; showBtn.hidden = true; });
      box.appendChild(el('div', { class: 'card review-card' },
        el('div', { class: 'q-meta' }, el('span', { text: plural(queue.length, 'card') + ' left' }), el('span', { text: 'Box ' + ((S.review[item.term] || {}).box || 1) })),
        el('h2', { class: 'review-term', text: item.term }), speakBtn(item.term), showBtn, answer));
      showBtn.focus();
      function gradeBtn(label, cls, g) {
        return btn(label, 'grade ' + cls, function () {
          var r = S.review[item.term] || { box: 1 };
          if (g === 0) { r.box = 1; queue.push(queue.shift()); }
          else { r.box = Math.min(GAPS.length - 1, r.box + (g === 1 ? 0 : g === 2 ? 1 : 2)); queue.shift(); done++; addXP(g); }
          r.due = today(GAPS[r.box]);
          if (g >= 2 && r.box >= 3) S.known[item.term] = true;
          S.review[item.term] = r; persist();
          next();
        });
      }
    }
  }

  // ---------------- Ask (offline helper) ----------------
  var STOP = ' a an the is are was were be been of to in on at for and or but with by from as it its this that these those what which who whom whose why how when where do does did can could should would will i you me my we our your they them their he she his her about into than then so if not no yes also any some there here explain mean means meaning define definition tell please whats ';
  var index = null;
  function stem(w) { return w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w; }
  function tokens(s) { return norm(s).split(' ').filter(function (w) { return w.length > 1 && STOP.indexOf(' ' + w + ' ') < 0; }).map(stem); }
  function buildIndex() {
    var docs = [];
    D.vocab.forEach(function (x) { docs.push({ type: 'word', title: x.term, text: x.definition + (x.example ? '\nExample: ' + x.example : ''), key: x.term }); });
    D.formulas.forEach(function (f) { docs.push({ type: 'formula', title: f.name || f.formula, formula: f.formula, text: f.meaning }); });
    D.notes.forEach(function (n) {
      var parts = n.text.split(/\n+/).filter(function (p) { return p.trim(); });
      if (parts.length <= 3) docs.push({ type: 'note', title: n.heading, text: n.text });
      else parts.forEach(function (p) { docs.push({ type: 'note', title: n.heading, text: p }); });
    });
    D.questions.forEach(function (q) { docs.push({ type: 'question', title: q.question, text: 'Answer: ' + q.answer + (q.explanation ? '. ' + q.explanation : '') }); });
    var df = {};
    docs.forEach(function (d) {
      d.tt = tokens(d.title); d.bt = tokens(d.text + ' ' + (d.formula || ''));
      var seen = {};
      d.tt.concat(d.bt).forEach(function (w) { if (!seen[w]) { seen[w] = 1; df[w] = (df[w] || 0) + 1; } });
    });
    return { docs: docs, df: df, n: docs.length };
  }
  function search(q) {
    index = index || buildIndex();
    var qt = tokens(q);
    if (!qt.length) return [];
    var nq = norm(q);
    return index.docs.map(function (d) {
      var s = 0;
      qt.forEach(function (w) {
        var idf = Math.log(1 + index.n / (index.df[w] || 0.5));
        var inTitle = d.tt.filter(function (x) { return x === w; }).length, inBody = d.bt.filter(function (x) { return x === w; }).length;
        if (!inTitle && !inBody && w.length >= 4) {
          inTitle = d.tt.filter(function (x) { return x.indexOf(w) === 0 || w.indexOf(x) === 0 && x.length >= 4; }).length * 0.6;
          inBody = d.bt.filter(function (x) { return x.indexOf(w) === 0; }).length * 0.5;
        }
        s += idf * (inTitle * 3 + Math.min(inBody, 3));
      });
      if (nq.length > 3 && norm(d.title) === nq) s += 8;
      if (d.type === 'word' && nq.indexOf(norm(d.title)) >= 0) s += 4;
      if (d.type === 'question') s *= 0.7;
      return { d: d, s: s };
    }).filter(function (r) { return r.s > 0.5; }).sort(function (a, b) { return b.s - a.s; }).slice(0, 6);
  }
  function renderHelper(v, params) {
    var input = el('input', { type: 'search', class: 'input big', placeholder: 'e.g. What is ' + (D.vocab[0] ? D.vocab[0].term.toLowerCase() : 'the main idea') + '?', 'aria-label': 'Your question', value: params.get('q') || '' });
    var results = el('div', { class: 'helper-results', 'aria-live': 'polite' });
    v.appendChild(pageHead('Ask the study helper', 'Type a question or a word. Answers come from your study notes, and it works offline.'));
    v.appendChild(el('form', { class: 'ask-box card', onsubmit: function (e) { e.preventDefault(); run(); } },
      el('span', { class: 'ask-ico', text: '💡' }), input, el('button', { class: 'btn btn-primary', type: 'submit', text: 'Ask' })));
    v.appendChild(results);
    run();
    setTimeout(function () { input.focus(); }, 30);
    function run() {
      results.textContent = '';
      var q = input.value.trim();
      if (!q) {
        results.appendChild(el('p', { class: 'muted', text: 'Try one of these:' }));
        results.appendChild(el('div', { class: 'chips' }, shuffle(D.vocab).slice(0, 6).map(function (x) {
          return el('button', { class: 'chip chip-btn', type: 'button', text: 'What is ' + x.term.toLowerCase() + '?', onclick: function () { input.value = 'What is ' + x.term + '?'; run(); } });
        })));
        return;
      }
      var hits = search(q), words = norm(q).split(' ').filter(function (w) { return w.length > 2 && STOP.indexOf(' ' + w + ' ') < 0; });
      if (!hits.length) {
        results.appendChild(el('div', { class: 'card empty' }, el('div', { class: 'empty-ico', text: '🤔' }),
          el('p', { text: "I couldn't find that in your notes. Try different or fewer words, or check the glossary." })));
        return;
      }
      var LABEL = { word: '📘 Word', formula: '📐 Formula', note: '📝 Notes', question: '❓ From the quiz' };
      hits.forEach(function (h, i) {
        var d = h.d;
        results.appendChild(el('article', { class: 'hit card' + (i === 0 ? ' best' : '') },
          el('div', { class: 'hit-top' }, el('span', { class: 'hit-type', text: (i === 0 ? '⭐ Best match · ' : '') + LABEL[d.type] }), d.type === 'word' ? speakBtn(d.title + '. ' + d.text) : null),
          el('h3', { class: 'hit-title' }, highlight(d.title, words)),
          d.formula ? el('div', { class: 'math', text: d.formula }) : null,
          el('div', { class: 'hit-text' }, richText(d.text)),
          d.type === 'word' && enabled().indexOf('flashcards') >= 0 ? el('button', { class: 'link-btn', type: 'button', text: 'Practise with flashcards →', onclick: function () { go('flashcards'); } }) : null));
      });
    }
  }

  // ---------------- Worksheet ----------------
  function renderPrint(v) {
    var withKey = el('input', { type: 'checkbox', checked: true });
    v.appendChild(pageHead('Printable worksheet', 'Print it, or save it as a PDF from the print window.', [
      el('label', { class: 'check' }, withKey, ' Answer key'), btn('🖨️ Print', 'btn-primary', function () { window.print(); })]));
    var sheet = el('div', { class: 'worksheet card' });
    v.appendChild(sheet);
    function draw() {
      sheet.textContent = '';
      sheet.appendChild(el('div', { class: 'ws-head' }, el('h2', { text: TITLE }), el('div', { class: 'ws-lines' }, el('span', { text: 'Name: ______________________' }), el('span', { text: 'Date: ____________' }))));
      var ol = el('ol', { class: 'ws-qs' });
      D.questions.forEach(function (q) {
        ol.appendChild(el('li', { class: 'ws-q' }, el('p', { text: q.question }),
          q.type === 'short_answer' ? el('div', { class: 'ws-answer-line' }) :
            el('ol', { class: 'ws-choices', type: 'A' }, (q.type === 'true_false' ? ['True', 'False'] : q.choices).map(function (c) { return el('li', { text: c }); }))));
      });
      sheet.appendChild(ol);
      if (withKey.checked) {
        sheet.appendChild(el('div', { class: 'answer-key' }, el('h2', { text: 'Answer key' }),
          el('ol', null, D.questions.map(function (q) { return el('li', null, el('strong', { text: q.answer }), q.explanation ? ' — ' + q.explanation : ''); }))));
      }
    }
    withKey.addEventListener('change', draw);
    draw();
  }

  // ---------------- Photos ----------------
  function renderGallery(v) {
    v.appendChild(pageHead('Photos', 'Your original notes. Tap one to see it bigger.'));
    v.appendChild(el('div', { class: 'gallery' }, D.images.map(function (img, i) {
      return el('button', { class: 'shot card', type: 'button', onclick: function () {
        modal(img.caption || 'Photo ' + (i + 1), el('img', { src: img.src, alt: img.caption || 'Photo ' + (i + 1), class: 'big-img' }));
      } }, el('img', { src: img.src, alt: img.caption || 'Photo ' + (i + 1), loading: 'lazy' }), img.caption ? el('span', { text: img.caption }) : null);
    })));
  }

  // ===================================================================
  // Shell + router
  // ===================================================================
  var root, view, nav, statsBox, cleanup = null, current = '', started = false;
  var listeners = {};
  function emit(evt, arg) { (listeners[evt] || []).forEach(function (fn) { try { fn(arg); } catch (e) { setTimeout(function () { throw e; }); } }); }

  function shell() {
    root.textContent = '';
    statsBox = el('div', { class: 'top-stats' });
    var actions = el('div', { class: 'top-actions' }, statsBox);
    if (C.sounds) {
      var mute = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Sound on or off', title: 'Sound', text: S.muted ? '🔇' : '🔊', onclick: function () { S.muted = !S.muted; persist(); mute.textContent = S.muted ? '🔇' : '🔊'; } });
      actions.appendChild(mute);
    }
    if (C.mode === 'toggle') {
      var tb = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Switch light or dark mode', title: 'Light / dark', text: isDark() ? '☀️' : '🌙', onclick: function () { S.dark = !isDark(); persist(); applyTheme(); tb.textContent = isDark() ? '☀️' : '🌙'; } });
      actions.appendChild(tb);
    }
    var header = el('header', { class: 'top' },
      el('button', { class: 'brand', type: 'button', onclick: function () { go('home'); }, 'aria-label': TITLE + ' home' },
        el('span', { class: 'brand-icon', text: C.icon }),
        el('span', { class: 'brand-text' }, el('span', { class: 'brand-title', text: TITLE }), el('span', { class: 'brand-sub', text: [D.subject, D.level].filter(Boolean).join(' · ') }))),
      actions);
    nav = el('nav', { class: 'nav', 'aria-label': 'Study tools' });
    view = el('main', { class: 'view', id: 'view' });
    var foot = el('footer', { class: 'foot' }, el('span', { text: 'Made with StudyCraft' }),
      C.teacher.answerKey && D.questions.length ? el('button', { class: 'link-btn', type: 'button', text: '🍎 Teacher', onclick: answerKey }) : null);
    root.appendChild(el('div', { class: 'shell' }, header, nav, el('div', { class: 'main-wrap' }, view, foot)));
    drawNav();
    updateStats();
  }
  function drawNav() {
    nav.textContent = '';
    enabled().forEach(function (id) {
      var t = TOOLS[id];
      nav.appendChild(el('button', { class: 'nav-btn' + (id === current ? ' on' : ''), type: 'button', 'data-id': id, 'aria-current': id === current ? 'page' : null, onclick: function () { go(id); } },
        el('span', { class: 'ico', text: t.icon || '✨' }), el('span', { class: 'lbl', text: t.name })));
    });
  }
  function updateStats() {
    if (!statsBox) return;
    statsBox.textContent = '';
    if (!C.progress) return;
    if (S.streak.count) statsBox.appendChild(el('span', { class: 'pill', title: 'Day streak', text: '🔥 ' + S.streak.count }));
    if (C.vibe === 'fun') statsBox.appendChild(el('span', { class: 'pill xp', title: S.xp + ' XP', text: '⭐ Lv ' + level(S.xp) }));
  }
  function answerKey() {
    modal('Teacher answer key', el('ol', { class: 'key-list' }, D.questions.map(function (q) {
      return el('li', null, el('p', { text: q.question }), el('p', null, el('strong', { text: q.answer }), q.explanation ? el('span', { class: 'muted', text: ' — ' + q.explanation }) : null));
    })));
  }
  function parse(route) {
    var h = str(route).replace(/^#?\/?/, '');
    var parts = h.split('?');
    return { id: parts[0] || 'home', params: new URLSearchParams(parts[1] || '') };
  }
  function go(id, params) {
    var qs = params ? new URLSearchParams(params).toString() : '';
    show(id + (qs ? '?' + qs : ''));
    try { history.replaceState(null, '', '#/' + id + (qs ? '?' + qs : '')); } catch (e) { /* sandboxed preview */ }
  }
  function show(route) {
    var r = parse(route);
    var list = enabled();
    if (list.indexOf(r.id) < 0) r.id = 'home';
    if (cleanup) { try { cleanup(); } catch (e) { /* ignore */ } cleanup = null; }
    current = r.id;
    view.textContent = '';
    view.className = 'view view-' + r.id;
    drawNav();
    document.body.classList.toggle('on-home', r.id === 'home');
    if (C.layout === 'dashboard' && r.id !== 'home') view.appendChild(el('button', { class: 'back-btn', type: 'button', text: '← All tools', onclick: function () { go('home'); } }));
    var t = TOOLS[r.id];
    try {
      var out = t.render(view, r.params);
      if (typeof out === 'function') cleanup = out;
    } catch (e) {
      view.appendChild(el('div', { class: 'card empty' }, el('div', { class: 'empty-ico', text: '⚠️' }), el('p', { text: 'This tool hit a problem: ' + e.message })));
      setTimeout(function () { throw e; });
    }
    var h1 = view.querySelector('h1');
    if (h1 && started) h1.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    var activeBtn = nav.querySelector('.on');
    if (activeBtn && activeBtn.scrollIntoView && started) activeBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (window.parent !== window) { try { parent.postMessage({ __studycraft: 'route', route: r.id + (r.params.toString() ? '?' + r.params : '') }, '*'); } catch (e) { /* ignore */ } }
    emit('view', r.id);
  }

  // ===================================================================
  // Plugin API (used by custom.js)
  // ===================================================================
  var api = {
    data: D, config: C, el: el, shuffle: shuffle, normalize: norm, checkAnswer: checkAnswer, pageHead: pageHead, btn: btn, bar: bar,
    save: function (k, val) { S.plugin[k] = val; persist(); },
    load: function (k, fallback) { return k in S.plugin ? S.plugin[k] : fallback; },
    score: function (got, max, id) { return recordScore(id || 'plugin', got, max); },
    xp: addXP, celebrate: celebrate, sound: sound, speak: speak, toast: toast, modal: modal, go: go,
  };
  window.StudySite = {
    api: api,
    addTool: function (def) {
      if (!def || !def.id || typeof def.render !== 'function') return;
      var t = Object.assign({ icon: '✨', name: def.id, desc: def.description || '' }, def);
      t.plugin = true;
      t.render = function (v, params) { return def.render(v, api, params); };
      TOOLS[def.id] = t;
      if (PLUGINS.indexOf(def.id) < 0) PLUGINS.push(def.id);
      if (started) { drawNav(); if (current === 'home') show('home'); }
    },
    on: function (evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); if (evt === 'ready' && started) fn(api); },
  };

  // ===================================================================
  // Start
  // ===================================================================
  function init() {
    root = document.getElementById('app') || document.body.appendChild(el('div', { id: 'app' }));
    document.title = TITLE;
    applyTheme();
    if (mq && mq.addEventListener) mq.addEventListener('change', function () { applyTheme(); });
    shell();
    show(window.__START_ROUTE || location.hash || 'home');
    started = true;
    emit('ready', api);
    window.addEventListener('hashchange', function () { var r = parse(location.hash); if (r.id !== current) show(location.hash); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else setTimeout(init, 0);
})();
