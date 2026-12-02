"""Online mode for StudyCraft: accounts, invite codes, daily AI limits and saving, all through Supabase.

Used only when SUPABASE_URL (and keys) are set. Without them StudyCraft runs as a
single-person app on this computer, exactly as before. Python standard library only.
"""
import base64
import hashlib
import hmac
import json
import re
import secrets
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from urllib.parse import quote


class CloudError(Exception):
    def __init__(self, msg, status=400):
        super().__init__(msg)
        self.status = status


# --------------------------------------------------------------------------
# Thin Supabase REST client
# --------------------------------------------------------------------------
class Supabase:
    def __init__(self, url, anon_key, service_key):
        self.url = url.rstrip("/")
        self.anon = anon_key
        self.service = service_key

    def _headers(self, key, bearer, extra):
        h = {"apikey": key}
        if bearer:
            h["Authorization"] = "Bearer " + bearer
        elif not key.startswith("sb_"):  # old-style JWT keys also go in Authorization; new sb_ keys must not
            h["Authorization"] = "Bearer " + key
        h.update(extra or {})
        return h

    def call(self, method, path, body=None, key=None, bearer=None, headers=None, raw=False, timeout=30):
        hdrs = self._headers(key or self.service, bearer, headers)
        data = None
        if body is not None:
            if isinstance(body, (bytes, bytearray)):
                data = bytes(body)
            else:
                data = json.dumps(body).encode("utf-8")
                hdrs.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(self.url + path, data=data, method=method, headers=hdrs)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                content = r.read()
                if raw:
                    return content, r.headers.get("Content-Type", "application/octet-stream")
                return json.loads(content) if content.strip() else None
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")
            msg = detail
            try:
                j = json.loads(detail)
                msg = j.get("msg") or j.get("message") or j.get("error_description") or j.get("error") or detail
            except ValueError:
                pass
            raise CloudError(str(msg)[:300], e.code)
        except urllib.error.URLError as e:
            raise CloudError("Couldn't reach the StudyCraft database (%s)." % e.reason, 503)

    # --- auth ---
    def password_login(self, email, password):
        return self.call("POST", "/auth/v1/token?grant_type=password", {"email": email, "password": password}, key=self.anon)

    def refresh(self, refresh_token):
        return self.call("POST", "/auth/v1/token?grant_type=refresh_token", {"refresh_token": refresh_token}, key=self.anon)

    def get_user(self, token):
        return self.call("GET", "/auth/v1/user", key=self.anon, bearer=token)

    def set_own_password(self, token, password):
        return self.call("PUT", "/auth/v1/user", {"password": password}, key=self.anon, bearer=token)

    def logout(self, token):
        try:
            self.call("POST", "/auth/v1/logout", {}, key=self.anon, bearer=token)
        except CloudError:
            pass

    def recover(self, email, redirect):
        return self.call("POST", "/auth/v1/recover?redirect_to=" + quote(redirect, safe=""), {"email": email}, key=self.anon)

    def admin_create(self, email, password, meta):
        return self.call("POST", "/auth/v1/admin/users", {"email": email, "password": password, "email_confirm": True, "user_metadata": meta})

    def admin_update(self, uid, attrs):
        return self.call("PUT", "/auth/v1/admin/users/" + uid, attrs)

    def admin_delete(self, uid):
        return self.call("DELETE", "/auth/v1/admin/users/" + uid)

    def admin_list(self):
        out = []
        for page in range(1, 21):
            res = self.call("GET", "/auth/v1/admin/users?page=%d&per_page=200" % page) or {}
            users = res.get("users", []) if isinstance(res, dict) else res
            out.extend(users)
            if len(users) < 200:
                break
        return out

    # --- database (PostgREST) ---
    def select(self, table, query):
        return self.call("GET", "/rest/v1/%s?%s" % (table, query)) or []

    def insert(self, table, row):
        return self.call("POST", "/rest/v1/" + table, row, headers={"Prefer": "return=representation"})

    def update(self, table, query, patch):
        return self.call("PATCH", "/rest/v1/%s?%s" % (table, query), patch, headers={"Prefer": "return=representation"}) or []

    def delete(self, table, query):
        return self.call("DELETE", "/rest/v1/%s?%s" % (table, query), headers={"Prefer": "return=representation"}) or []

    def rpc(self, fn, args):
        return self.call("POST", "/rest/v1/rpc/" + fn, args)

    # --- storage ---
    def upload(self, path, data, mime):
        return self.call("POST", "/storage/v1/object/files/" + path, data, headers={"Content-Type": mime, "x-upsert": "true"}, timeout=60)

    def download(self, path):
        return self.call("GET", "/storage/v1/object/files/" + path, raw=True, timeout=60)

    def remove(self, paths):
        if paths:
            try:
                self.call("DELETE", "/storage/v1/object/files", {"prefixes": paths})
            except CloudError:
                pass


def eq(v):
    return "eq." + quote(str(v), safe="")


def utc_now():
    return datetime.now(timezone.utc)


def ts_ms(value):
    """Supabase timestamp -> milliseconds. Copes with any number of decimals (older Pythons can't)."""
    try:
        v = str(value).replace("Z", "+00:00").replace(" ", "T")
        m = re.match(r"^(.*T\d\d:\d\d:\d\d)(\.\d+)?(.*)$", v)
        if m:
            v = m.group(1) + ("." + (m.group(2) or ".0")[1:].ljust(6, "0")[:6]) + (m.group(3) or "+00:00")
        return int(datetime.fromisoformat(v).timestamp() * 1000)
    except (ValueError, TypeError):
        return 0


def hours_to_reset():
    now = utc_now()
    secs = 86400 - (now.hour * 3600 + now.minute * 60 + now.second)
    return max(1, round(secs / 3600))


# --------------------------------------------------------------------------
# Accounts, sessions, invites, limits
# --------------------------------------------------------------------------
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{2,23}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class Cloud:
    def __init__(self, env):
        self.sb = Supabase(env["SUPABASE_URL"], env["SUPABASE_ANON_KEY"], env["SUPABASE_SERVICE_KEY"])
        self.supabase_url = env["SUPABASE_URL"].rstrip("/")
        self.secret = (env.get("SESSION_SECRET") or hashlib.sha256(("studycraft:" + env["SUPABASE_SERVICE_KEY"]).encode()).hexdigest()).encode()
        self.public_url = (env.get("PUBLIC_URL") or "").rstrip("/")
        self.admins = {x.strip().lower() for x in (env.get("ADMINS") or "").split(",") if x.strip()}
        self.daily_limit = int(env.get("DAILY_LIMIT") or 10)
        self.total_limit = int(env.get("DAILY_TOTAL_LIMIT") or 300)
        self.invite_required = (env.get("INVITE_REQUIRED") or "yes").lower() not in ("no", "false", "0", "off")
        self.google = (env.get("GOOGLE_SIGNIN") or "off").lower() in ("on", "yes", "true", "1")
        self.email_domain = env.get("USERNAME_EMAIL_DOMAIN") or "users.studycraft.invalid"
        self._cache = {}
        self._fails = {}
        self._lock = threading.Lock()

    # ---------- sessions ----------
    def _profile(self, auth_user):
        uid = auth_user["id"]
        rows = self.sb.select("profiles", "id=%s&select=*" % eq(uid))
        meta = auth_user.get("user_metadata") or {}
        email = (auth_user.get("email") or "").lower()
        is_username = email.endswith("@" + self.email_domain)
        name = meta.get("username") or (email.split("@")[0][2:] if is_username else "") or meta.get("full_name") or meta.get("name") or email
        if rows:
            return rows[0], name, email, is_username
        admin = name.lower() in self.admins or email in self.admins
        try:
            row = self.sb.insert("profiles", {"id": uid, "username": name[:60], "approved": admin or not self.invite_required})
            row = row[0] if isinstance(row, list) else row
        except CloudError:
            row = (self.sb.select("profiles", "id=%s&select=*" % eq(uid)) or [{"id": uid, "approved": False, "disabled": False}])[0]
        return row, name, email, is_username

    def _build_user(self, auth_user):
        profile, name, email, is_username = self._profile(auth_user)
        admin = name.lower() in self.admins or (email and email in self.admins)
        provider = (auth_user.get("app_metadata") or {}).get("provider", "email")
        return {
            "id": auth_user["id"], "name": name, "email": "" if is_username else email,
            "kind": "username" if is_username else ("google" if provider == "google" else "email"),
            "admin": bool(admin), "approved": bool(admin or profile.get("approved") or not self.invite_required),
            "disabled": bool(profile.get("disabled")) and not admin,
        }

    def _remember(self, token, auth_user):
        user = self._build_user(auth_user)
        with self._lock:
            if len(self._cache) > 5000:
                self._cache.clear()
            self._cache[hashlib.sha256(token.encode()).hexdigest()] = (time.time() + 60, user)
        return user

    def forget(self, user_id):
        with self._lock:
            for k in [k for k, v in self._cache.items() if v[1]["id"] == user_id]:
                del self._cache[k]

    def user_from_tokens(self, access, refresh):
        """Returns (user or None, new token set or None)."""
        if access:
            hit = self._cache.get(hashlib.sha256(access.encode()).hexdigest())
            if hit and hit[0] > time.time():
                return hit[1], None
            try:
                return self._remember(access, self.sb.get_user(access)), None
            except CloudError as e:
                if e.status not in (401, 403):
                    raise
        if refresh:
            try:
                t = self.sb.refresh(refresh)
            except CloudError:
                return None, None
            au = t.get("user") or self.sb.get_user(t["access_token"])
            return self._remember(t["access_token"], au), t
        return None, None

    def session_from_tokens(self, access, refresh):
        au = self.sb.get_user(access)
        return self._remember(access, au), {"access_token": access, "refresh_token": refresh, "expires_in": 3600}

    # ---------- sign in / sign up ----------
    def throttle(self, ip):
        now = time.time()
        with self._lock:
            fails = [t for t in self._fails.get(ip, []) if now - t < 600]
            self._fails[ip] = fails
            if len(fails) >= 10:
                raise CloudError("Too many tries. Please wait 10 minutes and try again.", 429)

    def failed(self, ip):
        with self._lock:
            self._fails.setdefault(ip, []).append(time.time())

    def login_email(self, kind, ident):
        ident = (ident or "").strip().lower()
        if kind == "username":
            if not USERNAME_RE.match(ident):
                raise CloudError("Usernames are 3-24 letters, numbers, dots, dashes or underscores.")
            return "u." + ident + "@" + self.email_domain, ident
        if not EMAIL_RE.match(ident):
            raise CloudError("That doesn't look like an email address.")
        return ident, ident

    def login(self, kind, ident, password, ip):
        self.throttle(ip)
        email, _ = self.login_email(kind, ident)
        try:
            return self.sb.password_login(email, password or "")
        except CloudError as e:
            self.failed(ip)
            if e.status in (400, 401):
                raise CloudError("That %s and password don't match." % ("username" if kind == "username" else "email"), 401)
            raise

    def signup(self, kind, ident, password, code, ip):
        self.throttle(ip)
        email, name = self.login_email(kind, ident)
        if len(password or "") < 8:
            raise CloudError("Please use a password with at least 8 characters.")
        is_admin = name in self.admins or email in self.admins
        code = (code or "").strip().upper()
        used_code = False
        if self.invite_required and not is_admin:
            if not code or not self.sb.rpc("use_invite", {"p_code": code}):
                self.failed(ip)
                raise CloudError("That invite code isn't right (or it has been used up). Ask whoever invited you.", 403)
            used_code = True
        try:
            au = self.sb.admin_create(email, password, {"username": name if kind == "username" else "", "invite_code": code if used_code else ""})
        except CloudError as e:
            if used_code:
                self.sb.rpc("return_invite", {"p_code": code})
            if e.status in (400, 409, 422) and re.search(r"already|exists|registered", str(e), re.I):
                raise CloudError("That %s is already taken. Try signing in instead." % ("username" if kind == "username" else "email"), 409)
            raise
        au = au.get("user", au) if isinstance(au, dict) else au
        try:
            self.sb.insert("profiles", {"id": au["id"], "username": name[:60], "approved": True})
        except CloudError:
            self.sb.update("profiles", "id=" + eq(au["id"]), {"approved": True})
        return self.sb.password_login(email, password)

    def redeem(self, user, code):
        code = (code or "").strip().upper()
        if not code or not self.sb.rpc("use_invite", {"p_code": code}):
            raise CloudError("That invite code isn't right (or it has been used up).", 403)
        self.sb.update("profiles", "id=" + eq(user["id"]), {"approved": True})
        try:
            self.sb.admin_update(user["id"], {"user_metadata": {"invite_code": code}})
        except CloudError:
            pass
        self.forget(user["id"])

    def forgot(self, email):
        email = (email or "").strip().lower()
        if not EMAIL_RE.match(email) or email.endswith("@" + self.email_domain):
            raise CloudError("Type the email address you signed up with.")
        try:
            self.sb.recover(email, (self.public_url or "") + "/")
        except CloudError as e:
            if e.status == 429:
                raise CloudError("Too many reset emails right now. Please try again in an hour.", 429)
            # don't reveal whether the email exists

    # ---------- AI allowance ----------
    def use_ai(self, user):
        if user["admin"]:
            return {"used": 0, "limit": 0}
        n = self.sb.rpc("use_ai", {"p_user": user["id"], "p_limit": self.daily_limit, "p_total": self.total_limit})
        n = int(n if n is not None else -1)
        if n == -1:
            raise CloudError("You've used all %d of today's AI messages. They reset in about %d hour%s. (Changing the design and editing content still work.)"
                             % (self.daily_limit, hours_to_reset(), "" if hours_to_reset() == 1 else "s"), 429)
        if n == -2:
            raise CloudError("StudyCraft has reached today's overall AI limit. Please try again tomorrow.", 429)
        return {"used": n, "limit": self.daily_limit}

    def refund_ai(self, user):
        if not user["admin"]:
            try:
                self.sb.rpc("refund_ai", {"p_user": user["id"]})
            except CloudError:
                pass

    def usage(self, user):
        if user["admin"]:
            return {"used": 0, "limit": 0}
        day = utc_now().date().isoformat()
        rows = self.sb.select("usage", "user_id=%s&day=%s&select=count" % (eq(user["id"]), eq(day)))
        return {"used": rows[0]["count"] if rows else 0, "limit": self.daily_limit}

    # ---------- signed file links (so the sandboxed preview can show photos) ----------
    def sign(self, owner, pid, fid, hours=12):
        payload = base64.urlsafe_b64encode(json.dumps([owner, pid, fid, int(time.time() + hours * 3600)]).encode()).decode().rstrip("=")
        sig = hmac.new(self.secret, payload.encode(), hashlib.sha256).hexdigest()[:32]
        return "/api/f/%s.%s" % (payload, sig)

    def unsign(self, token):
        try:
            payload, sig = token.rsplit(".", 1)
            if not hmac.compare_digest(sig, hmac.new(self.secret, payload.encode(), hashlib.sha256).hexdigest()[:32]):
                return None
            owner, pid, fid, exp = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
            return (owner, pid, fid) if exp > time.time() else None
        except (ValueError, TypeError):
            return None

    # ---------- admin ----------
    def overview(self):
        from datetime import timedelta
        users = self.sb.admin_list()
        profiles = {p["id"]: p for p in self.sb.select("profiles", "select=*")}
        today = utc_now().date()
        days = [(today - timedelta(days=i)).isoformat() for i in range(13, -1, -1)]
        week = set(days[-7:])
        per_day = {d: 0 for d in days}
        u_today, u_week, u_all, active_days = {}, {}, {}, {}
        for r in self.sb.select("usage", "select=user_id,day,count"):
            uid, d, n = r["user_id"], str(r["day"])[:10], int(r["count"] or 0)
            u_all[uid] = u_all.get(uid, 0) + n
            if n:
                active_days.setdefault(uid, set()).add(d)
            if d in per_day:
                per_day[d] += n
            if d in week:
                u_week[uid] = u_week.get(uid, 0) + n
            if d == days[-1]:
                u_today[uid] = n
        sites = {}
        totals = {"sites": 0, "words": 0, "questions": 0}
        for row in self.sb.select("projects", "select=owner,id,title,meta,updated_at&order=updated_at.desc"):
            m = row.get("meta") or {}
            c = m.get("counts") or {}
            totals["sites"] += 1
            totals["words"] += int(c.get("vocab") or 0)
            totals["questions"] += int(c.get("questions") or 0)
            sites.setdefault(row["owner"], []).append({
                "title": row.get("title") or "Untitled", "icon": m.get("icon") or "📘", "subject": m.get("subject") or "",
                "topic": m.get("topic") or "", "counts": c, "updated": row.get("updated_at", "")})
        out = []
        for au in users:
            email = (au.get("email") or "").lower()
            is_username = email.endswith("@" + self.email_domain)
            p = profiles.get(au["id"], {})
            meta = au.get("user_metadata") or {}
            name = p.get("username") or (email.split("@")[0][2:] if is_username else email)
            provider = (au.get("app_metadata") or {}).get("provider", "email")
            uid = au["id"]
            last_ai = max(active_days.get(uid, {""}))
            out.append({
                "id": uid, "name": name, "email": "" if is_username else email,
                "kind": "username" if is_username else ("google" if provider == "google" else "email"),
                "admin": name.lower() in self.admins or email in self.admins,
                "approved": bool(p.get("approved")), "disabled": bool(p.get("disabled")),
                "today": u_today.get(uid, 0), "week": u_week.get(uid, 0), "allTime": u_all.get(uid, 0),
                "daysActive": len(active_days.get(uid, ())), "lastAi": last_ai,
                "projects": len(sites.get(uid, [])), "sites": sites.get(uid, [])[:30],
                "code": meta.get("invite_code") or "",
                "created": au.get("created_at", ""), "lastSeen": au.get("last_sign_in_at", ""),
            })
        out.sort(key=lambda u: u["created"], reverse=True)
        invites = self.sb.select("invites", "select=*&order=created_at.desc")
        joined = {}
        for u in out:
            if u["code"]:
                joined[u["code"]] = joined.get(u["code"], 0) + 1
        for i in invites:
            i["joined"] = joined.get(i["code"], 0)
        week_ago = (utc_now() - timedelta(days=7)).isoformat()
        return {
            "users": out, "invites": invites, "todayTotal": per_day[days[-1]], "dailyLimit": self.daily_limit,
            "totalLimit": self.total_limit, "inviteRequired": self.invite_required,
            "daily": [{"day": d, "count": per_day[d]} for d in days],
            "weekTotal": sum(per_day[d] for d in days[-7:]), "allTimeTotal": sum(u_all.values()),
            "activeToday": sum(1 for v in u_today.values() if v), "activeWeek": sum(1 for v in u_week.values() if v),
            "newThisWeek": sum(1 for u in out if u["created"] >= week_ago), "totals": totals,
        }

    def add_invite(self, code, uses, note):
        code = re.sub(r"[^A-Z0-9-]", "", (code or "").upper())[:24] or ("SC-" + secrets.token_hex(3).upper())
        uses = max(1, min(1000, int(uses or 30)))
        try:
            self.sb.insert("invites", {"code": code, "uses_left": uses, "note": (note or "")[:80]})
        except CloudError as e:
            if e.status == 409:
                raise CloudError("That code already exists.", 409)
            raise
        return code

    def delete_invite(self, code):
        self.sb.delete("invites", "code=" + eq(code.upper()))

    def admin_user(self, uid, action, password=""):
        if action == "password":
            if len(password or "") < 8:
                raise CloudError("New passwords need at least 8 characters.")
            self.sb.admin_update(uid, {"password": password})
        elif action in ("disable", "enable"):
            self.sb.update("profiles", "id=" + eq(uid), {"disabled": action == "disable"})
        elif action == "approve":
            self.sb.update("profiles", "id=" + eq(uid), {"approved": True})
        else:
            raise CloudError("Unknown action.")
        self.forget(uid)


# --------------------------------------------------------------------------
# Where projects and photos live
# --------------------------------------------------------------------------
def project_meta(pid, p, updated=None):
    c = p.get("content") or {}
    cfg = p.get("config") or {}
    return {
        "id": pid, "title": p.get("title") or "Untitled", "updated": updated if updated is not None else p.get("updated", 0),
        "subject": (p.get("brief") or {}).get("subject", ""), "topic": (p.get("brief") or {}).get("topic", ""),
        "icon": cfg.get("icon", "📘"), "primary": (cfg.get("theme") or {}).get("primary", "#6d5efc"),
        "accent": (cfg.get("theme") or {}).get("accent", "#22d3ee"),
        "counts": {k: len(c.get(k) or []) for k in ("vocab", "questions", "formulas", "notes")},
    }


class CloudStore:
    """Projects in the Supabase 'projects' table, photos in the private 'files' storage bucket."""
    multi_user = True
    MAX_PROJECTS = 30
    MAX_FILES = 40

    def __init__(self, cloud):
        self.cloud = cloud
        self.sb = cloud.sb

    def list(self, user):
        rows = self.sb.select("projects", "owner=%s&select=id,meta,updated_at&order=updated_at.desc" % eq(user["id"]))
        out = []
        for r in rows:
            m = dict(r.get("meta") or {}, id=r["id"])
            m["updated"] = ts_ms(r["updated_at"])
            out.append(m)
        return out

    def get(self, user, pid):
        rows = self.sb.select("projects", "id=%s&owner=%s&select=data" % (eq(pid), eq(user["id"])))
        if not rows:
            raise CloudError("Project not found.", 404)
        data = rows[0]["data"]
        data["_fileUrls"] = {f["id"]: self.cloud.sign(user["id"], pid, f["id"]) for f in data.get("files") or [] if f.get("id")}
        return data

    def owns(self, user, pid):
        return bool(self.sb.select("projects", "id=%s&owner=%s&select=id" % (eq(pid), eq(user["id"]))))

    def put(self, user, pid, data):
        data = {k: v for k, v in data.items() if not k.startswith("_")}
        now = int(time.time() * 1000)
        data["updated"] = now
        row = {"title": (data.get("title") or "Untitled")[:120], "meta": project_meta(pid, data, now), "data": data,
               "updated_at": utc_now().isoformat()}
        if self.sb.update("projects", "id=%s&owner=%s" % (eq(pid), eq(user["id"])), row):
            return now
        if len(self.sb.select("projects", "owner=%s&select=id" % eq(user["id"]))) >= self.MAX_PROJECTS:
            raise CloudError("You can keep up to %d study sites. Delete an old one to make room." % self.MAX_PROJECTS, 403)
        try:
            self.sb.insert("projects", dict(row, id=pid, owner=user["id"]))
        except CloudError as e:
            if e.status == 409:
                raise CloudError("Couldn't save the project.", 403)
            raise
        return now

    def delete(self, user, pid):
        rows = self.sb.delete("projects", "id=%s&owner=%s" % (eq(pid), eq(user["id"])))
        for r in rows:
            files = (r.get("data") or {}).get("files") or []
            self.sb.remove(["%s/%s/%s" % (user["id"], pid, f["id"]) for f in files if f.get("id")])

    def save_file(self, user, pid, mime, data):
        rows = self.sb.select("projects", "id=%s&owner=%s&select=data" % (eq(pid), eq(user["id"])))
        if not rows:
            raise CloudError("Save the project before adding photos.", 404)
        if len((rows[0]["data"] or {}).get("files") or []) >= self.MAX_FILES:
            raise CloudError("This study site already has %d files, which is the most it can hold." % self.MAX_FILES, 403)
        if len(data) > 15 * 1024 * 1024:
            raise CloudError("That file is too big (over 15 MB).", 413)
        fid = secrets.token_hex(6)
        self.sb.upload("%s/%s/%s" % (user["id"], pid, fid), data, mime)
        return fid, self.cloud.sign(user["id"], pid, fid)

    def read_file(self, owner_id, pid, fid):
        if not re.match(r"^[a-z0-9]{6,32}$", fid or "") or not re.match(r"^[a-z0-9]{6,32}$", pid or ""):
            raise CloudError("Not found.", 404)
        return self.sb.download("%s/%s/%s" % (owner_id, pid, fid))
