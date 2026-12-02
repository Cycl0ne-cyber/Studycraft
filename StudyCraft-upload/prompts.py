"""Everything StudyCraft says to Gemini lives here, so it's easy to tweak."""
import json
import re

# --------------------------------------------------------------------------
# Shared bits
# --------------------------------------------------------------------------
def brief_text(b):
    b = b or {}
    who = "a teacher making it for their class" if b.get("audience") == "teacher" else "a student studying for themselves"
    lines = ["Made by: " + who]
    for label, key in (("Subject", "subject"), ("Topic", "topic"), ("Level", "level")):
        if b.get(key):
            lines.append("%s: %s" % (label, b[key]))
    lines.append("Language for the site: " + (b.get("language") or "English"))
    if b.get("description"):
        lines.append("What they first asked for:\n" + b["description"])
    return "\n".join(lines)


def attachment_parts(atts):
    parts = []
    for i, a in enumerate(atts or []):
        if not a.get("data"):
            continue
        parts.append({"text": "Attachment %d: %s" % (i + 1, a.get("name") or "file")})
        parts.append({"inline_data": {"mime_type": a.get("mime") or "image/jpeg", "data": a["data"]}})
    return parts


S = {"type": "STRING"}
B = {"type": "BOOLEAN"}
I = {"type": "INTEGER"}


def enum(*vals):
    return {"type": "STRING", "enum": list(vals)}


QUESTION = {
    "type": "OBJECT",
    "properties": {
        "type": enum("multiple_choice", "true_false", "short_answer"),
        "question": S, "choices": {"type": "ARRAY", "items": S}, "answer": S, "explanation": S, "unsure": B,
    },
    "required": ["type", "question", "choices", "answer", "explanation", "unsure"],
}
TOOL_IDS = ["flashcards", "quiz", "test", "match", "crossword", "type", "speed", "formulas", "notes", "glossary", "review", "helper", "print", "gallery"]
DESIGN_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "icon": S, "tagline": S, "welcome": S, "primary": S, "accent": S, "bg": S,
        "mode": enum("light", "dark", "toggle", "auto"),
        "font": enum("modern", "rounded", "serif", "mono", "hand", "dyslexia"),
        "corners": enum("sharp", "soft", "rounded", "pill"),
        "layout": enum("tabs", "sidebar", "dashboard"),
        "vibe": enum("calm", "balanced", "fun"),
        "motion": enum("none", "smooth", "lively"),
        "textSize": enum("normal", "large", "xl"),
        "tools": {"type": "ARRAY", "items": enum(*TOOL_IDS)},
        "speak": B, "sounds": B, "confetti": B, "quizLength": I, "testMinutes": I,
    },
    "required": ["icon", "tagline", "welcome", "primary", "accent", "bg", "tools"],
}
EXTRACT_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "title": S, "subject": S, "topic": S, "level": S, "reply": S,
        "warnings": {"type": "ARRAY", "items": S},
        "notes": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {"heading": S, "text": S, "unsure": B},
                                              "required": ["heading", "text", "unsure"]}},
        "vocab": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {"term": S, "definition": S, "example": S, "unsure": B},
                                              "required": ["term", "definition", "example", "unsure"]}},
        "formulas": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {"name": S, "formula": S, "meaning": S, "unsure": B},
                                                 "required": ["name", "formula", "meaning", "unsure"]}},
        "questions": {"type": "ARRAY", "items": QUESTION},
        "design": DESIGN_SCHEMA,
    },
    "required": ["title", "subject", "topic", "level", "reply", "warnings", "notes", "vocab", "formulas", "questions", "design"],
}

ACCURACY = """ACCURACY IS THE TOP PRIORITY. Learners will study from this, so a wrong fact or answer does real harm.
- When attachments are given, copy terms, definitions, formulas and questions EXACTLY as written in them (keep the
  teacher's wording). Only fix obvious spelling slips.
- Work out every answer carefully and double-check it before writing it.
- If something is blurry, cut off, ambiguous, or you had to guess or fill a gap from your own knowledge, set
  "unsure": true on that item so the user checks it. Otherwise "unsure": false.
- Write formulas as plain text using Unicode math symbols (x², √, π, ÷, ×, ≤, ≥, ≠, Δ, θ, Σ, ∫, subscripts like v₀, CO₂),
  never LaTeX. Put what each symbol means in "meaning".
- multiple_choice: 3-5 "choices", exactly one correct, and "answer" must be an exact copy of the correct choice.
  true_false: "choices" is ["True","False"] and "answer" is "True" or "False". short_answer: "choices" is [] and
  "answer" is the shortest fully correct answer (put accepted alternatives separated by " / ").
- Every question gets a short "explanation" of why the answer is right.
- Notes "text" may use line breaks, "- " bullet lines and **bold**.
- Use the requested site language for all study text."""

DESIGN_GUIDE = """DESIGN (the "design" object) - choose what fits the request and the learner:
- icon: one emoji for the topic. tagline: 3-7 punchy words. welcome: 1-2 encouraging sentences for the home page.
- primary / accent / bg: hex colours. bg is the page background: very light (e.g. #f6f7ff) for light looks, very dark
  (e.g. #0b0b1a) for dark looks. Make primary and accent work well together and match any colours the user asked for.
- mode: light | dark | toggle (light/dark switch, good default) | auto. Use dark if they asked for dark.
- font: modern | rounded (friendly, default) | serif (classic) | mono (techy) | hand (playful) | dyslexia.
- corners: sharp | soft | rounded | pill. layout: tabs | sidebar | dashboard (big home tiles).
- vibe: calm | balanced | fun (XP, levels, streaks - great for younger students or if they want a game).
- motion: none | smooth | lively. textSize: normal | large | xl (young children).
- tools: pick from flashcards, quiz, test (timed practice test), match (matching game), crossword (built from the vocab), type (type the word),
  speed (60-second round), formulas, notes, glossary, review (spaced repetition), helper (offline "ask a question"
  search over the notes), print (printable worksheet), gallery (their photos). Include what they asked for plus
  sensible extras for the content (only tools that have content to use).
- speak: true for language learning (reads words aloud). sounds/confetti: on for fun vibes.
- quizLength: questions per quiz round. testMinutes: practice test timer."""


# --------------------------------------------------------------------------
# One-shot JSON tasks
# --------------------------------------------------------------------------
def json_task(path, body):
    brief = brief_text(body.get("brief"))
    atts = body.get("attachments")
    if path == "/api/extract":
        n = int(body.get("questionCount") or 15)
        system = ("You are StudyCraft, a friendly AI that turns a learner's or teacher's request and materials (photos of "
                  "notes, worksheets, textbook pages, PDFs) into an interactive study website. Right now you produce the "
                  "study content and the design; StudyCraft's engine builds the site from them instantly.\n\n"
                  + ACCURACY + "\n\n"
                  "CONTENT:\n"
                  "- notes: the key ideas as short sections.\n"
                  "- vocab: every key term with a clear definition at the right level, plus a short example.\n"
                  "- formulas: every formula/equation/rule (empty list if the topic has none).\n"
                  "- questions: include every question that appears in the materials (solve them correctly), then add new "
                  "ones until there are about {N}, mixing types, covering all the content.\n"
                  "- title: short and catchy. subject/topic/level: what this is (infer if not said).\n"
                  "- warnings: anything the user should know (blurry photo, cut-off page, off-topic attachment, content you "
                  "added from general knowledge). Empty if none.\n"
                  "If there are no attachments, write accurate content for the topic and level described.\n\n"
                  + DESIGN_GUIDE + "\n\n"
                  "REPLY: \"reply\" is your chat message to the user, shown next to their new site. 2-4 short, warm sentences: "
                  "what you made (with counts), anything they should double-check, and one idea they could ask for next. "
                  "Plain language, no markdown headings.").replace("{N}", str(n))
        parts = [{"text": brief + "\n\nTHEIR MESSAGE:\n" + (body.get("message") or (body.get("brief") or {}).get("description") or "")}]
        parts += attachment_parts(atts)
        return system, parts, EXTRACT_SCHEMA

    if path == "/api/more":
        n = int(body.get("count") or 5)
        types = ", ".join(body.get("types") or ["multiple_choice", "true_false", "short_answer"])
        system = ("You write new practice questions for a study site.\n\n" + ACCURACY + "\n\n"
                  "Write exactly %d NEW questions (not repeats of existing ones) of these types: %s, spread across all "
                  "the content." % (n, types))
        parts = [{"text": brief + "\n\nCurrent study content (JSON):\n" + json.dumps(body.get("content"), ensure_ascii=False)}]
        parts += attachment_parts(atts)
        schema = {"type": "OBJECT", "properties": {"questions": {"type": "ARRAY", "items": QUESTION}}, "required": ["questions"]}
        return system, parts, schema

    if path == "/api/check":
        system = ("You are a meticulous subject expert and proof-reader. Check the study content below for mistakes: "
                  "wrong facts, wrong or mismatched answers, wrong formulas, definitions that don't match the attachments, "
                  "confusing wording, spelling errors, multiple-choice answers that aren't one of the choices, or more than "
                  "one correct choice. Compare against the attachments when given. Work through every item carefully.\n"
                  "Only report real problems. For each, give the section, the item's index (0-based, as in the JSON), the "
                  "field to change, the exact current value, and the corrected value. field must be one of: term, definition, "
                  "example, name, formula, meaning, question, answer, explanation, heading, text. If nothing is wrong, return "
                  "an empty list. Write 'summary' as one friendly sentence.")
        parts = [{"text": brief + "\n\nStudy content to check (JSON):\n" + json.dumps(body.get("content"), ensure_ascii=False)}]
        parts += attachment_parts(atts)
        schema = {"type": "OBJECT", "properties": {
            "summary": S,
            "changes": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {
                "section": enum("notes", "vocab", "formulas", "questions"),
                "index": I, "field": S, "old": S, "new": S, "problem": S},
                "required": ["section", "index", "field", "old", "new", "problem"]}}},
            "required": ["summary", "changes"]}
        return system, parts, schema
    raise ValueError(path)


# --------------------------------------------------------------------------
# Chat
# --------------------------------------------------------------------------
CONFIG_DOC = """SITE CONFIG fields (change with {"type":"config","set":{...}}):
- title, tagline, welcome (home page text), icon (one emoji)
- theme: {primary, accent, bg} hex colours. bg very light for light looks, very dark for dark looks.
- mode: light | dark | toggle (switch button) | auto (follow device)
- font: modern | rounded | serif | mono | hand | dyslexia
- corners: sharp | soft | rounded | pill
- layout: tabs | sidebar | dashboard
- vibe: calm | balanced | fun (XP, levels, streaks, playful)
- motion: none | smooth | lively
- textSize: normal | large | xl
- tools: list, in menu order, from: flashcards, quiz, test, match, crossword, type, speed, formulas, notes, glossary, review,
  helper, print, gallery. (Custom plugin tools always show and are not listed here.)
- quizLength (number), testMinutes (number), confetti, sounds, speak (read aloud), progress (dashboard + streaks),
  showPhotos (show their uploaded photos in a Photos tool) - all true/false
- teacher: {answerKey (hidden answer key button), studentName (name on results), instructions (text on home page)}"""

ENGINE_DOC = """THE ENGINE (already built; you only add to it):
- CSS variables you can use or override in custom CSS: --p (primary), --a (accent), --bg, --surface, --surface-2,
  --ink (text), --muted, --line (borders), --p-soft, --a-soft, --good, --bad, --radius, --font, --font-head.
- body classes: dark/light, layout-*, vibe-*, motion-*, font-*.
- Main classes: .top (header) .brand .nav .nav-btn(.on) .view .hero .tiles .tile .stats .stat .card .btn .btn-primary
  .btn-ghost .flashcard .face.front .face.back .q-card .option(.correct/.wrong) .feedback(.good/.bad) .math
  .formula-card .note .gloss-item .hit .result .match-item .timer-bar .chip .badge .foot
- Custom CSS loads after the engine CSS, so it wins. Keep it tidy and make it work in light AND dark mode
  (use the variables). Respect prefers-reduced-motion for animations.

PLUGIN API (for new tools/games/effects; plain modern JavaScript, runs offline, no imports/fetch/external files):
  StudySite.addTool({ id: 'timeline', name: 'Timeline', icon: '🗓️', description: 'Short line for the home tile',
    render: function (view, api, params) { /* build the tool inside the `view` element */ return optionalCleanupFn; } });
  StudySite.on('ready', function (api) { /* decorations, e.g. an animated background */ });
  api.data = { title, subject, topic, level, language, notes:[{heading,text}], vocab:[{term,definition,example}],
               formulas:[{name,formula,meaning}], questions:[{type,question,choices,answer,explanation}], images:[{src,caption}] }
  api.config, api.el(tag, attrs, ...children)  (attrs: class, text, html, onclick..., any attribute)
  api.pageHead(title, subtitle, [actionEls]), api.btn(label, 'btn-primary'|'btn-ghost'|'btn-sm', onclick)
  api.shuffle(arr), api.normalize(str), api.checkAnswer(given, answer) -> 'yes'|'close'|'no'
  api.save(key, value), api.load(key, fallback)  (saved progress)
  api.score(got, max, toolId) records a best score + XP; api.xp(n); api.celebrate(); api.sound('right'|'wrong'|'done');
  api.speak(text); api.toast(msg); api.modal(title, element); api.go(toolId)
BUILT-IN FIRST: flashcards, quiz, practice test, matching game, crossword, type-the-word, speed round, formula
practice, notes, glossary, spaced repetition, offline Ask helper and printable worksheet already exist - turn them on
with a config action instead of writing a plugin. Only write a plugin for something genuinely new. If an existing
plugin duplicates a built-in tool, remove the plugin (remove_plugin) and turn the built-in tool on.

A PLUGIN MUST BE A COMPLETE, POLISHED, GENUINELY PLAYABLE FEATURE - as good as the built-in tools. Think through the
logic carefully (e.g. a word search must really hide the words in a grid in several directions; a timeline must order
events). Skeleton to follow:
  StudySite.addTool({ id: 'word-search', name: 'Word search', icon: '🔍', description: 'Find the key words in the grid.',
    render: function (view, api) {
      view.appendChild(api.pageHead('Word search', 'Find every word. Tap the first and last letter.', [api.btn('New puzzle', 'btn-ghost btn-sm', start)]));
      var board = api.el('div', { class: 'card', style: 'padding:20px' });
      view.appendChild(board);
      function start() { board.textContent = ''; /* build the puzzle from api.data.vocab */ }
      start();
      return function () { /* clear timers */ };
    } });
Plugins must read content from api.data (never hard-code study content), handle small/empty data, clear timers in
the cleanup function, be keyboard-accessible, look consistent (use .card/.btn and the CSS variables), and never use
alert/confirm/prompt. Put a plugin's CSS in the css action (keep existing CSS too)."""


def chat(body):
    who = "teacher" if (body.get("brief") or {}).get("audience") == "teacher" else "student"
    system = """You are StudyCraft, a friendly AI assistant chatting with a %s who is making a study website with you.
StudyCraft's built-in engine makes the website from: the STUDY CONTENT, the SITE CONFIG, and optional CUSTOM CODE
(extra CSS and plugin tools). You can change any of them. The user sees a live preview next to this chat.

HOW TO TALK:
- Be natural, warm and concise, like a helpful tutor who is also a great designer. Usually 1-4 sentences. Use short
  "- " bullet lists when listing. You may use **bold**. No headings.
- If they ask a question (about their topic, studying, or how something works), simply answer it well. Don't change
  the site unless they ask for it or clearly want it.
- When they ask for a change, make it and say briefly what you did (and where to find it). If a request is unclear,
  ask one short question instead of guessing.
- Don't mention JSON, actions, config or plugins unless they ask how it works.
- Things that need the internet or accounts (logins, real multiplayer, live AI chat inside the site) aren't possible
  in an offline study site: say so kindly and offer the closest thing (e.g. the offline "Ask" helper tool).
- Suggest a good next step now and then, but don't push.

MAKING CHANGES: after your reply, add exactly this block (only if something changes):
<<<ACTIONS>>>
[ ...actions... ]
<<<END>>>
Actions:
1. {"type":"config","set":{...}} change SITE CONFIG fields (partial; objects merge; "tools" replaces the list).
2. {"type":"add","section":"vocab|questions|formulas|notes","items":[...]} add items.
3. {"type":"edit","section":"...","index":N,"set":{"field":"new value"}} change one item (0-based index as listed).
4. {"type":"remove","section":"...","indexes":[N, ...]} remove items.
5. {"type":"replace_content","content":{"notes":[...],"vocab":[...],"formulas":[...],"questions":[...]}} only for big
   rewrites like translating everything (include every item).
6. {"type":"css","css":"..."} the COMPLETE custom CSS (it replaces the previous custom CSS, so keep what's still wanted).
7. {"type":"plugin","id":"kebab-case-id","code":"..."} add or replace a plugin (complete JavaScript).
   {"type":"remove_plugin","id":"..."}
Prefer config over CSS, and CSS over plugins. Content items use the same fields as CURRENT CONTENT (no "unsure").
For a change to work, the JSON must be valid: escape quotes and newlines inside strings properly.

%s

%s

%s""" % (who, CONFIG_DOC, ENGINE_DOC, ACCURACY)

    contents = []
    for m in (body.get("history") or [])[-10:]:
        text = (m.get("text") or "").strip()
        if not text:
            continue
        role = "user" if m.get("role") == "user" else "model"
        if contents and contents[-1]["role"] == role:
            contents[-1]["parts"][0]["text"] += "\n\n" + text
        else:
            contents.append({"role": role, "parts": [{"text": text}]})
    if contents and contents[0]["role"] == "model":
        contents.insert(0, {"role": "user", "parts": [{"text": "(Earlier conversation)"}]})
    if contents and contents[-1]["role"] == "user":
        contents.append({"role": "model", "parts": [{"text": "(OK.)"}]})

    content = body.get("content") or {}
    listed = {}
    for k in ("notes", "vocab", "formulas", "questions"):
        listed[k] = [dict({"index": i}, **{f: v for f, v in item.items() if f != "unsure"}) for i, item in enumerate(content.get(k) or [])]
    plugins = body.get("plugins") or {}
    state = (brief_text(body.get("brief"))
             + "\n\nCURRENT SITE CONFIG:\n" + json.dumps(body.get("config") or {}, ensure_ascii=False)
             + "\n\nCURRENT CONTENT:\n" + json.dumps(listed, ensure_ascii=False)
             + "\n\nCURRENT CUSTOM CSS:\n" + (body.get("customCss") or "(none)")
             + "\n\nCURRENT PLUGINS:\n" + ("\n\n".join("// plugin id: %s\n%s" % (k, v) for k, v in plugins.items()) or "(none)"))
    if body.get("siteError"):
        state += "\n\nTHE PREVIEW REPORTED THIS JAVASCRIPT ERROR: " + body["siteError"]
    message = body.get("message") or ""
    parts = [{"text": state + "\n\nTHE USER SAYS:\n" + message}] + attachment_parts(body.get("attachments"))
    contents.append({"role": "user", "parts": parts})

    complex_ask = re.search(r"\b(game|games|tool|mode|feature|crossword|puzzle|word ?search|animation|animated|background|effect|"
                            r"widget|leaderboard|chart|diagram|timeline|plugin|bug|error|broken|fix|doesn'?t work|not working)\b",
                            message, re.I)
    level = "high" if complex_ask or body.get("siteError") else "low"
    return system, contents, level


README = """{title}
==============================

HOW TO OPEN IT
  Double-click index.html. It opens in your web browser and works without the internet.
  Your progress (scores, streaks, cards you know) is saved in that browser.

WHAT'S INSIDE
  index.html  - the page
  style.css   - the look
  engine.js   - flashcards, quizzes, games and the study helper
  data.js     - all the study content and settings. You can edit it in any text editor
                to fix or add words, formulas and questions.
  custom.css / custom.js - extra styles and tools made just for this site
  images/     - your photos (only if you chose to show them)

PUT IT ONLINE (optional, free)
  Drag this whole folder onto https://app.netlify.com/drop or upload it to GitHub Pages.

Made with StudyCraft.
"""
