#!/usr/bin/env python3
"""StudyCraft local server (version 2).

Serves the StudyCraft app from ./public and the study-site engine from ./engine,
saves projects in ./projects, and talks to Google Gemini so your API key
stays on this computer. Uses only the Python standard library.

    python3 server.py            start on http://localhost:8777
    python3 server.py --open     ...and open it in your browser
    python3 server.py --mock     pretend AI (for testing without a key)
"""
import base64
import io
import json
import os
import re
import secrets
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

import mock_ai
import prompts
from cloud import Cloud, CloudError, CloudStore, project_meta

ROOT = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(ROOT, "public")
ENGINE = os.path.join(ROOT, "engine")
PROJECTS = os.path.join(ROOT, "projects")
PORT = int(os.environ.get("PORT", "8777"))
for _arg in sys.argv:
    if _arg.startswith("--port="):
        PORT = int(_arg.split("=", 1)[1])
API = "https://generativelanguage.googleapis.com/v1beta"
MAX_BODY = 60 * 1024 * 1024
MOCK = "--mock" in sys.argv

SAFE_ID = re.compile(r"^[a-z0-9]{6,32}$")
EXT = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif",
       "image/heic": ".heic", "image/heif": ".heif", "application/pdf": ".pdf"}
MIME = {v: k for k, v in EXT.items()}


# --------------------------------------------------------------------------
# Settings (gemini-key.txt or .env)
# --------------------------------------------------------------------------
def load_env():
    env = {}
    files = [".env", "gemini-key.txt"]
    if "--online" in sys.argv:  # test online mode on this Mac with the keys in cloud-settings.txt
        files.append("cloud-settings.txt")
    for name in files:
        path = os.path.join(ROOT, name)
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                line = line.strip().strip("​﻿")
                if not line or line.startswith("#"):
                    continue
                if "=" not in line:
                    if re.match(r"^[\w\-.]{30,}$", line):  # key pasted on its own line
                        env["GEMINI_API_KEY"] = line
                    continue
                k, v = line.split("=", 1)
                v = v.strip().strip('"').strip("'")
                if v:
                    env[k.strip()] = v
    for k in ("GEMINI_API_KEY", "GEMINI_MODEL", "SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_KEY", "SESSION_SECRET",
              "PUBLIC_URL", "ADMINS", "DAILY_LIMIT", "DAILY_TOTAL_LIMIT", "INVITE_REQUIRED", "GOOGLE_SIGNIN", "USERNAME_EMAIL_DOMAIN", "HOST"):
        if os.environ.get(k):
            env[k] = os.environ[k]
    return env


# --------------------------------------------------------------------------
# Gemini helpers
# --------------------------------------------------------------------------
class AIError(Exception):
    def __init__(self, msg, code=0, retry=0):
        super().__init__(msg)
        self.code = code
        self.retry = retry  # seconds Google asked us to wait (429)

    @property
    def busy(self):
        return self.code in (500, 502, 503, 504)


class ClientGone(Exception):
    """The browser closed the connection (e.g. the user pressed Cancel)."""


BUSY_MSG = ("Gemini is very busy right now (Google says its models are in high demand). StudyCraft kept "
            "trying, and tried other models too. Please wait a minute or two, then try again.")


def quota_msg(wait):
    hours = wait / 3600.0
    when = "in about %d minutes" % max(1, round(wait / 60)) if hours < 1 else "in about %d hour%s" % (round(hours), "" if round(hours) == 1 else "s")
    return ("You've used today's free Gemini requests on every model StudyCraft can use. "
            "They reset %s. (Free keys allow about 20 requests per model per day. Adding billing to your key in "
            "Google AI Studio removes this limit.)" % when)


def friendly_error(code, detail):
    msg = detail
    try:
        msg = json.loads(detail).get("error", {}).get("message", detail)
    except ValueError:
        pass
    low = msg.lower()
    if "api key" in low or code in (401, 403):
        return "Google rejected your Gemini API key. Check the key in gemini-key.txt (StudyCraft folder), save, then refresh this page."
    if code == 429:
        return "Gemini's usage limit was reached for this model."
    if code in (500, 502, 503, 504) or "overloaded" in low or "high demand" in low:
        return BUSY_MSG
    if code == 404:
        return "That Gemini model isn't available to your key (%s). Pick another model in Design > Advanced." % msg
    return "Gemini returned an error (%s): %s" % (code, msg[:400])


def retry_seconds(detail):
    try:
        for d in json.loads(detail).get("error", {}).get("details", []):
            if "retryDelay" in d:
                return float(str(d["retryDelay"]).rstrip("s") or 0)
    except (ValueError, AttributeError):
        pass
    return 0


def gemini_open(path, key, body=None, timeout=300):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(API + path, data=data, method="POST" if data else "GET")
    req.add_header("x-goog-api-key", key)
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        return urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        raise AIError(friendly_error(e.code, detail), e.code, retry_seconds(detail))
    except urllib.error.URLError as e:
        if isinstance(e.reason, socket.timeout):
            raise AIError(BUSY_MSG, 504)
        raise AIError("Couldn't reach Google's AI service. Check your internet connection. (%s)" % e.reason)
    except socket.timeout:
        raise AIError(BUSY_MSG, 504)


_models = {}
_models_lock = threading.Lock()
SKIP_MODEL = re.compile(r"(live|tts|audio|image|embed|vision|learnlm|gemma|robotics|computer|native|nano|transcribe|customtools)", re.I)


def model_version(name):
    m = re.match(r"gemini-(\d+)(?:\.(\d+))?", name)
    return (int(m.group(1)), int(m.group(2) or 0)) if m else (0, 0)


def list_models(key):
    """Text models this key can use, best first. Cached for an hour."""
    with _models_lock:
        hit = _models.get(key)
        if hit and time.time() - hit[0] < 3600:
            return hit[1]
    names, token = [], ""
    for _ in range(10):
        q = "/models?pageSize=1000" + ("&pageToken=" + token if token else "")
        with gemini_open(q, key, timeout=30) as r:
            d = json.load(r)
        for m in d.get("models", []):
            if "generateContent" in m.get("supportedGenerationMethods", []):
                n = m["name"].split("/", 1)[-1]
                if n.startswith("gemini-") and not SKIP_MODEL.search(n):
                    names.append(n)
        token = d.get("nextPageToken")
        if not token:
            break
    names.sort(key=lambda n: (model_version(n), "lite" not in n, not re.search(r"preview|exp", n)), reverse=True)
    with _models_lock:
        _models[key] = (time.time(), names)
    return names


def pick_model(env, key, wanted=""):
    if wanted:
        return wanted
    if env.get("GEMINI_MODEL"):
        return env["GEMINI_MODEL"]
    try:
        names = list_models(key)
    except AIError:
        names = []
    for pat in (r"^gemini-[\d.]+-flash$", r"^gemini-[\d.]+-flash-preview", r"^gemini-flash-latest$", r"flash"):
        for n in names:
            if re.search(pat, n):
                return n
    return names[0] if names else "gemini-2.5-flash"


_unavailable = {}  # model -> time it can be tried again (busy or out of free requests)
_unavailable_why = {}  # model -> "busy" | "out of free requests" | "not available"


def model_chain(key, first):
    """The chosen model, then other stable Flash models, then Flash-Lite ones.
    Each has its own free daily allowance. Models that were busy or used up go to the back."""
    try:
        names = list_models(key)
    except AIError:
        names = []
    flash = [n for n in names if re.match(r"^gemini-[\d.]+-flash$", n) and n != first]
    lite = [n for n in names if re.match(r"^gemini-[\d.]+-flash-lite$", n) and n != first]
    newest = model_version(first)[0]
    flash = [n for n in flash if model_version(n)[0] >= newest]
    lite = [n for n in lite if model_version(n)[0] >= newest]
    chain = [first] + flash[:4] + lite[:2]
    now = time.time()
    retired = [m for m in chain if _unavailable.get(m, 0) - now > 3600 * 20]
    chain = [m for m in chain if m not in retired] or chain
    return sorted(chain, key=lambda m: _unavailable.get(m, 0) > now)


def with_retries(chain, fn, on_status=lambda msg: None):
    """Run fn(model). Busy -> retry once, then next model. Out of free requests -> next model."""
    quota_waits = []
    for mi, model in enumerate(chain):
        tries = 0
        reason = "busy"
        while True:
            try:
                return fn(model), model
            except AIError as e:
                if e.code == 429:
                    if 0 < e.retry <= 45 and tries == 0:  # per-minute limit: worth a short wait
                        tries += 1
                        on_status("Waiting %d seconds for Gemini's per-minute limit…" % e.retry)
                        time.sleep(e.retry + 1)
                        continue
                    wait = e.retry or 3600
                    quota_waits.append(wait)
                    reason = "out of free requests for now"
                    _unavailable[model] = time.time() + wait
                    _unavailable_why[model] = "out of free requests"
                    break
                if e.code == 404 or (e.code == 400 and "model" in str(e).lower() and "available" in str(e).lower()):
                    _unavailable[model] = time.time() + 86400  # retired / not offered to this key
                    _unavailable_why[model] = "not available to this key"
                    reason = "not available to your key"
                    break
                if not e.busy:
                    raise
                _unavailable[model] = time.time() + 600
                _unavailable_why[model] = "busy"
                if mi == 0 and tries == 0:
                    tries += 1
                    on_status("Gemini is busy. Trying again in 3 seconds…")
                    time.sleep(3)
                    continue
                break
        if mi + 1 < len(chain):
            on_status("%s is %s, so switching to %s…" % (model, reason, chain[mi + 1]))
    if quota_waits and len(quota_waits) == len(chain):
        raise AIError(quota_msg(min(quota_waits)), 429)
    raise AIError(BUSY_MSG, 503)


IDLE_TIMEOUT = 60  # seconds of silence from Gemini before we treat it as busy


def stream_generate(key, model, system, parts, on_text, on_thought, extra_config=None, contents=None):
    """Streams an answer. Calls on_text(chunk) / on_thought(text). Returns (text, finish)."""
    contents = contents or [{"role": "user", "parts": parts}]
    config = {"maxOutputTokens": 65536, "thinkingConfig": {"includeThoughts": True}}
    extra = dict(extra_config or {})
    level = extra.pop("thinkingLevel", None)
    if level:
        config["thinkingConfig"]["thinkingLevel"] = level
    config.update(extra)
    body = {"systemInstruction": {"parts": [{"text": system}]}, "contents": contents, "generationConfig": config}
    path = "/models/%s:streamGenerateContent?alt=sse" % model
    try:
        resp = gemini_open(path, key, body, timeout=IDLE_TIMEOUT)
    except AIError as e:
        if "thinking" not in str(e).lower():
            raise
        config["thinkingConfig"].pop("thinkingLevel", None)  # model without thinking levels
        try:
            resp = gemini_open(path, key, body, timeout=IDLE_TIMEOUT)
        except AIError as e2:
            if "thinking" not in str(e2).lower():
                raise
            del config["thinkingConfig"]  # model without thinking at all
            resp = gemini_open(path, key, body, timeout=IDLE_TIMEOUT)
    out = []
    try:
        return _read_stream(resp, out, on_text, on_thought)
    except (socket.timeout, ConnectionResetError):
        raise AIError(BUSY_MSG, 504)


def _read_stream(resp, out, on_text, on_thought):
    finish = None
    with resp:
        for raw in resp:
            line = raw.decode("utf-8", "replace").strip()
            if not line.startswith("data:"):
                continue
            try:
                d = json.loads(line[5:].strip())
            except ValueError:
                continue
            if "error" in d:
                code = d["error"].get("code", 500)
                raise AIError(friendly_error(code, json.dumps(d)), code)
            if d.get("promptFeedback", {}).get("blockReason"):
                raise AIError("Gemini refused this request (%s)." % d["promptFeedback"]["blockReason"])
            for c in d.get("candidates") or []:
                if c.get("finishReason"):
                    finish = c["finishReason"]
                for p in (c.get("content") or {}).get("parts") or []:
                    t = p.get("text")
                    if not t:
                        continue
                    if p.get("thought"):
                        on_thought(t)
                    else:
                        out.append(t)
                        on_text(t)
    return "".join(out), finish


def strip_fences(s):
    s = s.strip()
    m = re.match(r"^```[\w-]*\s*\n(.*?)\n?```\s*$", s, re.S)
    return m.group(1) if m else s


def generate_json(key, model, system, parts, schema, on_thought=lambda t: None):
    """Call that must return JSON matching `schema` (streamed, so a stalled answer is noticed)."""
    extra = {"responseMimeType": "application/json", "responseSchema": schema}
    text, finish = stream_generate(key, model, system, parts, lambda t: None, on_thought, extra)
    if finish == "MAX_TOKENS":
        raise AIError("The answer was too long for Gemini to finish. Try fewer photos at a time.")
    if not text.strip():
        raise AIError("Gemini sent back an empty answer. Please try again.")
    try:
        return json.loads(strip_fences(text))
    except ValueError:
        raise AIError("Gemini's answer wasn't in the expected format. Please try again.")


def thought_title(t):
    m = re.search(r"\*\*(.+?)\*\*", t)
    s = m.group(1) if m else t.strip().split("\n")[0]
    return s.strip()[:90]


ACTIONS_MARK = "<<<ACTIONS>>>"


def _loads_lenient(raw):
    """Parse the actions JSON, forgiving small slips (code fences, trailing commas, comments, loose objects)."""
    raw = re.sub(r"^\s*```[\w-]*\s*$", "", raw, flags=re.M).strip()
    attempts = [raw]
    if raw.startswith("{"):
        attempts.append("[" + raw + "]")
        attempts.append("[" + re.sub(r"}\s*\n\s*{", "},{", raw) + "]")
    if raw.startswith("["):
        attempts.append(raw[:raw.rfind("]") + 1])
    m = re.search(r"\[\s*{.*}\s*\]", raw, re.S)
    if m:
        attempts.append(m.group(0))
    for a in list(attempts):
        attempts.append(re.sub(r",\s*([\]}])", r"\1", re.sub(r"^\s*//.*$", "", a, flags=re.M)))
    for a in attempts:
        try:
            val = json.loads(a, strict=False)
        except ValueError:
            continue
        if isinstance(val, dict):
            val = [val]
        if isinstance(val, list):
            return [x for x in val if isinstance(x, dict)]
    return None


def split_reply(text):
    """Chat answers are: reply text, then optionally <<<ACTIONS>>> [json] <<<END>>>."""
    i = text.find(ACTIONS_MARK)
    if i < 0:
        return text.strip(), []
    reply = text[:i].strip()
    rest = re.split(r"<<<\s*END", text[i + len(ACTIONS_MARK):])[0]
    actions = _loads_lenient(rest)
    if actions is None:
        sys.stderr.write("\n--- could not read actions; raw answer was: ---\n%s\n--- end ---\n" % text[:6000])
        raise AIError("Gemini's changes came back garbled, so nothing was changed. Please try again.")
    return reply, actions


# --------------------------------------------------------------------------
# Where projects live: this computer (local mode) or Supabase (online mode)
# --------------------------------------------------------------------------
class LocalStore:
    """Single person, files in ./projects. Used when no online settings are given."""
    multi_user = False

    def __init__(self):
        self._lock = threading.Lock()

    def _dir(self, pid):
        if not SAFE_ID.match(pid or ""):
            raise CloudError("Project not found.", 404)
        return os.path.join(PROJECTS, pid)

    def list(self, user):
        out = []
        if os.path.isdir(PROJECTS):
            for pid in os.listdir(PROJECTS):
                if not SAFE_ID.match(pid):
                    continue
                try:
                    with open(os.path.join(PROJECTS, pid, "project.json"), encoding="utf-8") as f:
                        out.append(project_meta(pid, json.load(f)))
                except (OSError, ValueError):
                    continue
        out.sort(key=lambda x: x["updated"], reverse=True)
        return out

    def get(self, user, pid):
        try:
            with open(os.path.join(self._dir(pid), "project.json"), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            raise CloudError("Project not found.", 404)

    def owns(self, user, pid):
        return os.path.isdir(self._dir(pid))

    def put(self, user, pid, data):
        data = {k: v for k, v in data.items() if not k.startswith("_")}
        data["updated"] = int(time.time() * 1000)
        d = self._dir(pid)
        os.makedirs(d, exist_ok=True)
        tmp = os.path.join(d, "project.json.tmp")
        with self._lock:
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False)
            os.replace(tmp, os.path.join(d, "project.json"))
        return data["updated"]

    def delete(self, user, pid):
        import shutil
        shutil.rmtree(self._dir(pid), ignore_errors=True)

    def save_file(self, user, pid, mime, data):
        fid = secrets.token_hex(6)
        folder = os.path.join(self._dir(pid), "files")
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, fid + EXT[mime]), "wb") as f:
            f.write(data)
        return fid, "/api/projects/%s/files/%s" % (pid, fid)

    def read_file(self, owner, pid, fid):
        if not SAFE_ID.match(fid or ""):
            raise CloudError("Not found.", 404)
        folder = os.path.join(self._dir(pid), "files")
        for ext in EXT.values():
            p = os.path.join(folder, fid + ext)
            if os.path.exists(p):
                with open(p, "rb") as f:
                    return f.read(), MIME[ext]
        raise CloudError("Not found.", 404)


STARTED = int(time.time() * 1000)
SETTINGS = load_env()
CLOUD = None
if SETTINGS.get("SUPABASE_URL") and SETTINGS.get("SUPABASE_ANON_KEY") and SETTINGS.get("SUPABASE_SERVICE_KEY"):
    CLOUD = Cloud(SETTINGS)
STORE = CloudStore(CLOUD) if CLOUD else LocalStore()
LOCAL_USER = {"id": "local", "name": "you", "email": "", "kind": "local", "admin": True, "approved": True, "disabled": False}


def load_attachments(user, pid, fids, names=None):
    """Files to show Gemini, read from wherever the project lives."""
    out = []
    for i, fid in enumerate(fids or []):
        try:
            data, mime = STORE.read_file(user["id"], pid, fid)
        except CloudError:
            continue
        out.append({"name": (names or {}).get(fid) or "file %d" % (i + 1), "mime": mime.split(";")[0], "data": base64.b64encode(data).decode("ascii")})
    return out


# --------------------------------------------------------------------------
# Zip
# --------------------------------------------------------------------------
def slugify(s):
    s = re.sub(r"[^A-Za-z0-9]+", "-", s or "").strip("-").lower()
    return s[:50] or "study-site"


def make_zip(user, body):
    folder = slugify(body.get("name"))
    pid = body.get("projectId") or ""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name in ("index.html", "style.css", "engine.js"):
            z.write(os.path.join(ENGINE, name), folder + "/" + name)
        z.writestr(folder + "/data.js", body.get("dataJs") or "")
        z.writestr(folder + "/custom.css", body.get("customCss") or "/* Your own extra styles go here. */\n")
        z.writestr(folder + "/custom.js", body.get("customJs") or "/* Your own extra tools go here (see README.txt). */\n")
        for img in (body.get("images") or [])[:60]:
            path = img.get("path", "")
            if not re.match(r"^images/[A-Za-z0-9_\-]+\.(jpg|jpeg|png|webp|gif)$", path):
                continue
            try:
                data, _ = STORE.read_file(user["id"], pid, img.get("fid"))
                z.writestr(folder + "/" + path, data)
            except CloudError:
                pass
        z.writestr(folder + "/README.txt", prompts.README.replace("{title}", body.get("name") or "Study site"))
    return folder + ".zip", buf.getvalue()


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------
TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
         ".ico": "image/x-icon", ".json": "application/json", ".jpg": "image/jpeg", ".webp": "image/webp",
         ".gif": "image/gif", ".pdf": "application/pdf", ".heic": "image/heic", ".heif": "image/heif"}
AI_PATHS = ("/api/extract", "/api/chat", "/api/check", "/api/more")


class Handler(BaseHTTPRequestHandler):
    server_version = "StudyCraft/2.1"

    def log_message(self, fmt, *args):
        first = str(args[0] if args else "")
        if "/api/" in first and "/files/" not in first and "/api/f/" not in first:
            sys.stderr.write("  %s\n" % (fmt % args))

    # ---- headers, cookies ----
    def end_headers(self):
        for c in getattr(self, "_set_cookies", []):
            self.send_header("Set-Cookie", c)
        self._set_cookies = []
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        super().end_headers()

    def cookie(self, name):
        from http.cookies import SimpleCookie
        try:
            c = SimpleCookie(self.headers.get("Cookie") or "")
            return c[name].value if name in c else ""
        except Exception:  # noqa
            return ""

    def _cookie(self, name, value, max_age):
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" else ""
        self._set_cookies = getattr(self, "_set_cookies", []) + ["%s=%s; Path=/; Max-Age=%d; HttpOnly; SameSite=Lax%s" % (name, value, max_age, secure)]

    def set_session(self, t):
        self._cookie("sc_at", t["access_token"], int(t.get("expires_in") or 3600))
        if t.get("refresh_token"):
            self._cookie("sc_rt", t["refresh_token"], 60 * 86400)

    def clear_session(self):
        self._cookie("sc_at", "", 0)
        self._cookie("sc_rt", "", 0)

    def client_ip(self):
        return (self.headers.get("X-Forwarded-For") or self.client_address[0]).split(",")[0].strip()

    def bad_origin(self):
        origin = self.headers.get("Origin")
        if not CLOUD or not origin or origin == "null":
            return False
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or ""
        return urlparse(origin).netloc != host

    # ---- who is this? ----
    def current_user(self):
        if not CLOUD:
            return LOCAL_USER
        if hasattr(self, "_user"):
            return self._user
        at, rt = self.cookie("sc_at"), self.cookie("sc_rt")
        user = None
        if at or rt:
            try:
                user, fresh = CLOUD.user_from_tokens(at, rt)
            except CloudError:
                user, fresh = None, None
            if fresh:
                self.set_session(fresh)
            elif not user:
                self.clear_session()
        self._user = user
        return user

    def need_user(self, admin=False):
        user = self.current_user()
        if not user:
            self.send_json({"error": "Please sign in.", "auth": True}, 401)
            return None
        if user.get("disabled"):
            self.send_json({"error": "Your account is paused. Ask the person who runs StudyCraft."}, 403)
            return None
        if not user.get("approved"):
            self.send_json({"error": "Enter an invite code to start.", "invite": True}, 403)
            return None
        if admin and not user.get("admin"):
            self.send_json({"error": "Only admins can do that."}, 403)
            return None
        return user

    # ---- responses ----
    def send_json(self, obj, status=200):
        data = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def send_bytes(self, data, ctype, cache="no-cache"):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        self.send_header("Access-Control-Allow-Origin", "*")  # so the sandboxed preview can show photos
        self.end_headers()
        self.wfile.write(data)

    def send_file(self, full):
        with open(full, "rb") as f:
            self.send_bytes(f.read(), TYPES.get(os.path.splitext(full)[1].lower(), "application/octet-stream"))

    def start_stream(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

    def emit(self, obj):
        try:
            self.wfile.write((json.dumps(obj) + "\n").encode("utf-8"))
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            raise ClientGone()

    def safe_emit(self, obj):
        try:
            self.emit(obj)
        except ClientGone:
            pass

    def on_thought(self, t):
        title = thought_title(t)
        if title:
            self.emit({"type": "thought", "text": title})

    def on_status(self, msg):
        self.emit({"type": "status", "text": msg})

    def read_body(self, limit=MAX_BODY):
        length = int(self.headers.get("Content-Length") or 0)
        if length > limit:
            raise ValueError("too big")
        return json.loads(self.rfile.read(length) or b"{}")

    def handle_one_request(self):
        try:
            super().handle_one_request()
        except CloudError as e:  # anything the routes didn't catch
            try:
                self.send_json({"error": str(e)}, e.status)
            except Exception:  # noqa
                pass
        except (BrokenPipeError, ConnectionResetError, ClientGone):
            pass
        except Exception as e:  # noqa - never leave the browser hanging
            sys.stderr.write("  ! unexpected error: %r\n" % e)
            try:
                self.send_json({"error": "Something went wrong on the server. Please try again."}, 500)
            except Exception:  # noqa
                pass

    # ---- GET ----
    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/healthz":
            return self.send_bytes(b"ok", "text/plain")
        if path == "/api/me":
            return self.me()
        if path == "/api/status":
            return self.status()
        if path.startswith("/api/f/"):
            hit = CLOUD.unsign(path[len("/api/f/"):]) if CLOUD else None
            if not hit:
                return self.send_error(404)
            try:
                data, ctype = STORE.read_file(*hit)
            except CloudError:
                return self.send_error(404)
            return self.send_bytes(data, ctype, "private, max-age=3600")
        if path.startswith("/api/"):
            user = self.need_user(admin=path.startswith("/api/admin/"))
            if not user:
                return
            if path == "/api/projects":
                return self.send_json({"projects": STORE.list(user)})
            if path == "/api/admin/overview":
                data = CLOUD.overview() if CLOUD else {"users": [], "invites": []}
                data["ai"] = self.ai_overview()
                return self.send_json(data)
            m = re.match(r"^/api/projects/([a-z0-9]+)$", path)
            if m:
                return self.send_json(STORE.get(user, m.group(1)))
            m = re.match(r"^/api/projects/([a-z0-9]+)/files/([a-z0-9]+)$", path)
            if m:
                if not STORE.owns(user, m.group(1)):
                    return self.send_error(404)
                data, ctype = STORE.read_file(user["id"], m.group(1), m.group(2))
                return self.send_bytes(data, ctype, "private, max-age=86400")
            return self.send_json({"error": "Unknown address."}, 404)
        base, rel = (ENGINE, path[len("/engine/"):]) if path.startswith("/engine/") else (PUBLIC, path.lstrip("/") or "index.html")
        full = os.path.realpath(os.path.join(base, rel))
        if not full.startswith(os.path.realpath(base) + os.sep) or not os.path.isfile(full):
            return self.send_error(404)
        self.send_file(full)

    def ai_overview(self):
        env = load_env()
        key = env.get("GEMINI_API_KEY", "")
        if MOCK:
            return {"ok": True, "model": "pretend-ai", "resting": [], "since": STARTED}
        if not key:
            return {"ok": False, "message": "No Gemini key set on the server."}
        model = pick_model(env, key)
        now = time.time()
        resting = [{"model": m, "why": _unavailable_why.get(m, "busy"), "minutes": max(1, round((t - now) / 60))}
                   for m, t in sorted(_unavailable.items()) if t > now]
        try:
            chain = model_chain(key, model)
        except AIError:
            chain = [model]
        return {"ok": True, "model": model, "chain": chain, "resting": resting, "since": STARTED}

    def me(self):
        if not CLOUD:
            return self.send_json({"mode": "local", "user": LOCAL_USER})
        user = self.current_user()
        out = {"mode": "cloud", "user": user, "google": CLOUD.google, "supabaseUrl": CLOUD.supabase_url,
               "inviteRequired": CLOUD.invite_required}
        if user and user.get("approved") and not user.get("disabled"):
            try:
                out["usage"] = CLOUD.usage(user)
            except CloudError:
                pass
        self.send_json(out)

    def status(self):
        env = load_env()
        key = env.get("GEMINI_API_KEY", "")
        user = self.current_user()
        admin = bool(user and user.get("admin"))
        if MOCK:
            return self.send_json({"ok": True, "mock": True, "model": "pretend-ai", "models": ["pretend-ai"] if admin else []})
        if not key:
            return self.send_json({"ok": False, "reason": "nokey" if not CLOUD else "error",
                                   "message": "The AI isn't set up on this server yet."})
        try:
            models = list_models(key)
        except AIError as e:
            return self.send_json({"ok": False, "reason": "error", "message": str(e)})
        return self.send_json({"ok": True, "model": pick_model(env, key), "models": models if admin else []})

    # ---- PUT / DELETE ----
    def do_PUT(self):
        if self.bad_origin():
            return self.send_json({"error": "Blocked."}, 403)
        m = re.match(r"^/api/projects/([a-z0-9]+)$", urlparse(self.path).path)
        if not m:
            return self.send_json({"error": "Unknown address."}, 404)
        user = self.need_user()
        if not user:
            return
        try:
            body = self.read_body(6 * 1024 * 1024 if CLOUD else MAX_BODY)
        except ValueError:
            return self.send_json({"error": "This study site has grown too big to save. Try removing some chat history or photos."}, 413)
        return self.send_json({"ok": True, "updated": STORE.put(user, m.group(1), body)})

    def do_DELETE(self):
        if self.bad_origin():
            return self.send_json({"error": "Blocked."}, 403)
        path = urlparse(self.path).path
        m = re.match(r"^/api/projects/([a-z0-9]+)$", path)
        if m:
            user = self.need_user()
            if user:
                STORE.delete(user, m.group(1))
                self.send_json({"ok": True})
            return
        m = re.match(r"^/api/admin/invites/([A-Za-z0-9-]+)$", path)
        if m and CLOUD:
            if self.need_user(admin=True):
                CLOUD.delete_invite(m.group(1))
                self.send_json({"ok": True})
            return
        self.send_json({"error": "Unknown address."}, 404)

    # ---- POST ----
    def do_POST(self):
        if self.bad_origin():
            return self.send_json({"error": "Blocked."}, 403)
        path = urlparse(self.path).path
        try:
            body = self.read_body()
        except ValueError:
            return self.send_json({"error": "That's too much to send at once. Try fewer or smaller files."}, 413)

        if path.startswith("/api/auth/"):
            return self.auth(path[len("/api/auth/"):], body)
        if path.startswith("/api/admin/"):
            if not CLOUD:
                return self.send_json({"error": "Admin tools are only used online."}, 404)
            if not self.need_user(admin=True):
                return
            if path == "/api/admin/invites":
                return self.send_json({"code": CLOUD.add_invite(body.get("code"), body.get("uses"), body.get("note"))})
            m = re.match(r"^/api/admin/users/([0-9a-f-]{36})$", path)
            if m:
                CLOUD.admin_user(m.group(1), body.get("action"), body.get("password") or "")
                return self.send_json({"ok": True})
            return self.send_json({"error": "Unknown address."}, 404)

        user = self.need_user()
        if not user:
            return
        m = re.match(r"^/api/projects/([a-z0-9]+)/files$", path)
        if m:
            mime = body.get("mime") or "image/jpeg"
            if mime not in EXT:
                return self.send_json({"error": "That file type isn't supported."}, 400)
            try:
                data = base64.b64decode(body.get("data") or "")
            except ValueError:
                return self.send_json({"error": "Couldn't read that file."}, 400)
            fid, url = STORE.save_file(user, m.group(1), mime, data)
            return self.send_json({"id": fid, "url": url})

        if path == "/api/zip":
            if body.get("projectId") and not STORE.owns(user, body["projectId"]):
                return self.send_json({"error": "Project not found."}, 404)
            name, data = make_zip(user, body)
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Disposition", 'attachment; filename="%s"' % name)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if path not in AI_PATHS:
            return self.send_json({"error": "Unknown address."}, 404)
        return self.ai(path, body, user)

    def auth(self, action, body):
        if not CLOUD:
            return self.send_json({"error": "Sign-in is only used online."}, 404)
        ip = self.client_ip()
        try:
            if action == "login":
                t = CLOUD.login(body.get("kind"), body.get("ident"), body.get("password"), ip)
                self.set_session(t)
                return self.send_json({"ok": True})
            if action == "signup":
                t = CLOUD.signup(body.get("kind"), body.get("ident"), body.get("password"), body.get("code"), ip)
                self.set_session(t)
                return self.send_json({"ok": True})
            if action == "session":  # tokens from Google sign-in or a password-reset link
                user, t = CLOUD.session_from_tokens(body.get("access_token") or "", body.get("refresh_token") or "")
                self.set_session(t)
                return self.send_json({"ok": True, "user": user})
            if action == "logout":
                at = self.cookie("sc_at")
                if at:
                    CLOUD.sb.logout(at)
                self.clear_session()
                return self.send_json({"ok": True})
            if action == "forgot":
                CLOUD.throttle(ip)
                CLOUD.failed(ip)  # counts towards the limit so it can't be used to spam
                CLOUD.forgot(body.get("email"))
                return self.send_json({"ok": True})
            if action == "password":
                user = self.current_user()
                at = self.cookie("sc_at")
                if not user or not at:
                    return self.send_json({"error": "Please sign in again.", "auth": True}, 401)
                if len(body.get("password") or "") < 8:
                    return self.send_json({"error": "Please use at least 8 characters."}, 400)
                CLOUD.sb.set_own_password(at, body["password"])
                return self.send_json({"ok": True})
            if action == "redeem":
                user = self.current_user()
                if not user:
                    return self.send_json({"error": "Please sign in.", "auth": True}, 401)
                CLOUD.throttle(ip)
                try:
                    CLOUD.redeem(user, body.get("code"))
                except CloudError:
                    CLOUD.failed(ip)
                    raise
                return self.send_json({"ok": True})
        except CloudError as e:
            return self.send_json({"error": str(e)}, e.status)
        return self.send_json({"error": "Unknown address."}, 404)

    def ai(self, path, body, user):
        env = load_env()
        key = env.get("GEMINI_API_KEY", "")
        if not MOCK and not key:
            msg = "The AI isn't set up on this server yet." if CLOUD else "No Gemini API key yet. Paste it into gemini-key.txt in the StudyCraft folder, save, then refresh this page."
            return self.send_json({"error": msg}, 400)
        pid = body.get("projectId") or ""
        if pid and not STORE.owns(user, pid):
            return self.send_json({"error": "Project not found."}, 404)
        wanted = body.get("model") or "" if user.get("admin") else ""
        model = "pretend-ai" if MOCK else pick_model(env, key, wanted)
        usage = None
        if CLOUD:
            try:
                usage = CLOUD.use_ai(user)
            except CloudError as e:
                return self.send_json({"error": str(e), "limit": e.status == 429}, e.status)
        body["attachments"] = load_attachments(user, pid, (body.get("fileIds") or [])[:20], body.get("fileNames")) if pid else []
        self.start_stream()
        try:
            if path == "/api/chat":
                self.chat(body, key, model, usage)
            else:
                self.json_task(path, body, key, model, usage)
        except ClientGone:
            pass
        except AIError as e:
            if CLOUD:
                CLOUD.refund_ai(user)
            self.safe_emit({"type": "error", "message": str(e), "code": e.code})
        except Exception as e:  # noqa
            if CLOUD:
                CLOUD.refund_ai(user)
            self.safe_emit({"type": "error", "message": "Something went wrong: %s" % e})

    def json_task(self, path, body, key, model, usage=None):
        if MOCK:
            self.emit({"type": "start", "model": model})
            result = mock_ai.json_task(path, body, self.on_thought)
        else:
            system, parts, schema = prompts.json_task(path, body)

            def attempt(m):
                self.emit({"type": "start", "model": m})
                return generate_json(key, m, system, parts, schema, self.on_thought)

            result, model = with_retries(model_chain(key, model), attempt, self.on_status)
        self.emit({"type": "done", "result": result, "model": model, "usage": usage})

    def chat(self, body, key, model, usage=None):
        state = {"text": "", "last": 0.0, "sent": ""}

        def on_text(t):
            state["text"] += t
            now = time.time()
            if now - state["last"] > 0.12:
                reply = state["text"].split(ACTIONS_MARK)[0]
                cut = reply.rfind("<<<")
                if cut >= 0 and cut > len(reply) - 14:
                    reply = reply[:cut]
                if reply != state["sent"]:
                    state["last"] = now
                    state["sent"] = reply
                    self.emit({"type": "reply", "text": reply})
            if not state.get("working") and ACTIONS_MARK in state["text"]:
                state["working"] = True
                self.emit({"type": "status", "text": "Making the changes…"})

        if MOCK:
            self.emit({"type": "start", "model": model})
            text = mock_ai.chat(body, on_text, self.on_thought)
        else:
            system, contents, level = prompts.chat(body)

            def attempt(m):
                state["text"] = ""
                state["sent"] = ""
                state["working"] = False
                self.emit({"type": "start", "model": m})
                return stream_generate(key, m, system, None, on_text, self.on_thought, {"thinkingLevel": level}, contents)

            (text, finish), model = with_retries(model_chain(key, model), attempt, self.on_status)
            if finish == "MAX_TOKENS":
                raise AIError("Gemini's answer was too long to finish. Try asking for a smaller change.")
        reply, actions = split_reply(text)
        self.emit({"type": "done", "reply": reply, "actions": actions, "model": model, "usage": usage})


KEY_TEMPLATE = """# Paste your Gemini API key straight after the = sign below (no spaces), then save (Cmd+S).
# Keep this file private: never share it or upload it anywhere.

GEMINI_API_KEY=

# Optional: force a specific model. Leave blank to pick automatically.
GEMINI_MODEL=
"""


def main():
    host = SETTINGS.get("HOST") or "127.0.0.1"
    for arg in sys.argv:
        if arg.startswith("--host="):
            host = arg.split("=", 1)[1]
    if not CLOUD:
        key_file = os.path.join(ROOT, "gemini-key.txt")
        if not os.path.exists(key_file) and not os.path.exists(os.path.join(ROOT, ".env")) and not os.environ.get("GEMINI_API_KEY"):
            with open(key_file, "w", encoding="utf-8") as f:
                f.write(KEY_TEMPLATE)
        os.makedirs(PROJECTS, exist_ok=True)
    ThreadingHTTPServer.daemon_threads = True
    try:
        httpd = ThreadingHTTPServer((host, PORT), Handler)
    except OSError:
        print("StudyCraft is already running (or port %d is busy). Open http://localhost:%d" % (PORT, PORT))
        if "--open" in sys.argv:
            webbrowser.open("http://localhost:%d" % PORT)
        return
    url = "http://localhost:%d" % PORT
    mode = "online mode (Supabase)" if CLOUD else "on this computer"
    print("\n  StudyCraft is running at %s  [%s%s]" % (url, mode, ", pretend AI" if MOCK else ""), flush=True)
    if not MOCK and not load_env().get("GEMINI_API_KEY"):
        print("  ! No Gemini API key yet. Paste it into gemini-key.txt in the StudyCraft folder.", flush=True)
    print("  Keep this window open while you use it. Press Ctrl+C to stop.\n", flush=True)
    if "--open" in sys.argv:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n  StudyCraft stopped.")


if __name__ == "__main__":
    main()
