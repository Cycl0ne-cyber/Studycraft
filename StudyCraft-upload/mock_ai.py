"""Pretend AI used by `python3 server.py --mock`, so the app can be tested without a Gemini key."""
import json
import time


def json_task(path, body, on_thought=lambda t: None):
    for t in ("Reading the materials", "Picking out key words"):
        on_thought("**%s**" % t)
        time.sleep(0.4)
    if path == "/api/extract":
        return {
            "title": "Photosynthesis Power-Up", "subject": "Biology", "topic": "Photosynthesis", "level": "Year 9",
            "reply": "I've built your study site with **4 key words**, **3 questions** and the photosynthesis equations. "
                     "One definition is marked to double-check. Want me to add a matching game or make it more colourful?",
            "warnings": ["Pretend-AI mode: this is sample content, not read from your files."],
            "notes": [
                {"heading": "What is photosynthesis?", "text": "Plants make their own food (glucose) using **light energy**.\n- It happens in chloroplasts\n- It needs carbon dioxide and water", "unsure": False},
                {"heading": "What it needs", "text": "Carbon dioxide, water and light. Chlorophyll absorbs the light.", "unsure": False},
            ],
            "vocab": [
                {"term": "Chlorophyll", "definition": "The green pigment that absorbs light energy.", "example": "Leaves look green because of chlorophyll.", "unsure": False},
                {"term": "Chloroplast", "definition": "The part of a plant cell where photosynthesis happens.", "example": "Palisade cells are packed with chloroplasts.", "unsure": False},
                {"term": "Glucose", "definition": "The sugar made in photosynthesis, used for energy.", "example": "Glucose can be stored as starch.", "unsure": True},
                {"term": "Stomata", "definition": "Tiny holes in leaves that let gases in and out.", "example": "CO₂ enters through the stomata.", "unsure": False},
            ],
            "formulas": [
                {"name": "Word equation", "formula": "carbon dioxide + water → glucose + oxygen", "meaning": "Light energy is needed.", "unsure": False},
                {"name": "Symbol equation", "formula": "6CO₂ + 6H₂O → C₆H₁₂O₆ + 6O₂", "meaning": "Balanced chemical equation.", "unsure": False},
            ],
            "questions": [
                {"type": "multiple_choice", "question": "Where does photosynthesis happen?", "choices": ["Nucleus", "Chloroplast", "Mitochondria", "Cell wall"], "answer": "Chloroplast", "explanation": "Chloroplasts contain chlorophyll.", "unsure": False},
                {"type": "true_false", "question": "Oxygen is a product of photosynthesis.", "choices": ["True", "False"], "answer": "True", "explanation": "Oxygen is released as a by-product.", "unsure": False},
                {"type": "short_answer", "question": "What gas do plants take in for photosynthesis?", "choices": [], "answer": "Carbon dioxide", "explanation": "CO₂ enters through the stomata.", "unsure": False},
            ],
            "design": {"icon": "🌿", "tagline": "Ace your Year 9 test", "welcome": "Let's get you test-ready, one card at a time.",
                       "primary": "#7c3aed", "accent": "#22d3ee", "bg": "#0b0b1a", "mode": "toggle", "font": "rounded",
                       "corners": "rounded", "layout": "tabs", "vibe": "fun", "motion": "smooth", "textSize": "normal",
                       "tools": ["flashcards", "quiz", "match", "formulas", "notes", "helper"], "confetti": True},
        }
    if path == "/api/more":
        n = int(body.get("count") or 3)
        return {"questions": [{"type": "true_false", "question": "Pretend extra question %d: light is needed." % (i + 1),
                               "choices": ["True", "False"], "answer": "True", "explanation": "Sample.", "unsure": False}
                              for i in range(n)]}
    if path == "/api/check":
        return {"summary": "I found one thing worth fixing (pretend).",
                "changes": [{"section": "vocab", "index": 2, "field": "definition",
                             "old": "The sugar made in photosynthesis, used for energy.",
                             "new": "The sugar made in photosynthesis; plants use it for respiration and growth.",
                             "problem": "More complete definition."}]}
    return {}


def chat(body, on_text, on_thought):
    msg = (body.get("message") or "").lower()
    on_thought("**Thinking about your request**")
    time.sleep(0.4)
    actions = []
    if "blue" in msg or "colour" in msg or "color" in msg:
        reply = "Done! I switched the site to a cool **ocean blue** theme. 🌊"
        actions = [{"type": "config", "set": {"theme": {"primary": "#2563eb", "accent": "#06b6d4", "bg": "#f0f7ff"}, "mode": "light"}}]
    elif "question" in msg:
        reply = "I added **2 new questions** about limiting factors. You'll find them in the Quiz."
        actions = [{"type": "add", "section": "questions", "items": [
            {"type": "true_false", "question": "Temperature can be a limiting factor.", "choices": ["True", "False"], "answer": "True", "explanation": "Enzymes work slowly when cold."},
            {"type": "short_answer", "question": "Name one limiting factor of photosynthesis.", "choices": [], "answer": "Light intensity / carbon dioxide / temperature", "explanation": "Any of the three."}]}]
    elif "game" in msg or "plugin" in msg:
        reply = "I made a new **Spelling Bee** game: hear a word's meaning and spell it. It's in the menu!"
        actions = [{"type": "plugin", "id": "spelling-bee", "code": SPELLING_BEE},
                   {"type": "css", "css": ".bee-word { font-size: 1.4rem; font-weight: 800; }"}]
    elif "break" in msg:
        reply = "Pretend broken plugin added."
        actions = [{"type": "plugin", "id": "broken", "code": "StudySite.on('ready', function(){ undefinedFunctionCall(); });"}]
    else:
        reply = ("Good question! **Chlorophyll** absorbs red and blue light and reflects green, which is why leaves look green.\n"
                 "- Want me to add a flashcard about it?")
    text = reply + ("\n<<<ACTIONS>>>\n" + json.dumps(actions, ensure_ascii=False) + "\n<<<END>>>" if actions else "")
    for i in range(0, len(text), 24):
        on_text(text[i:i + 24])
        time.sleep(0.03)
    return text


SPELLING_BEE = r"""StudySite.addTool({
  id: 'spelling-bee', name: 'Spelling Bee', icon: '🐝', description: 'Read the meaning, spell the word.',
  render: function (view, api) {
    var words = api.shuffle(api.data.vocab), i = 0, got = 0;
    view.appendChild(api.pageHead('Spelling Bee', 'Spell the word that matches the meaning.'));
    var box = api.el('div', { class: 'card q-card' });
    view.appendChild(box);
    function next() {
      box.textContent = '';
      if (i >= words.length) { api.score(got, words.length, 'spelling-bee'); box.appendChild(api.el('h2', { text: 'You spelled ' + got + ' of ' + words.length + '!' })); return; }
      var w = words[i];
      var input = api.el('input', { class: 'input', placeholder: 'Spell it' });
      box.appendChild(api.el('p', { class: 'bee-word', text: w.definition }));
      box.appendChild(api.el('form', { class: 'short-row', onsubmit: function (e) { e.preventDefault(); if (api.checkAnswer(input.value, w.term) !== 'no') { got++; api.sound('right'); } else { api.toast('It was ' + w.term); } i++; next(); } }, input, api.btn('Check', 'btn-primary')));
      input.focus();
    }
    next();
  }
});"""
