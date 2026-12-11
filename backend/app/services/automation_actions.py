# app/services/automation_actions.py -- AUTO_STEPS_V1 (11.12.2026), faza 3a automatizacije
# Ugradjeni koraci pravila (ugovor: services/events.py, register_action):
#   wait    -- "Sacekaj N min": pauza izmedju koraka kroz deljeni scheduler (obradjuje events._run_steps)
#   webhook -- HTTP POST (JSON) na URL; URL i vrednosti zaglavlja se cuvaju sifrovano (crypto.encrypt)
#   email   -- mejl primaocima alarma tenanta (jezik po primaocu) ili posebnim adresama; odmah, mimo digesta
# Tekst (telo webhook-a, naslov i telo mejla) je sablon sa zamenama {{event}} {{resource}} {{value}}
# {{time}} {{tenant}} {{rule}} {{message}}.
import asyncio
import html
import json
import logging
import re
from urllib.parse import urlparse

import httpx

from app.database import fetchrow
from app.services.crypto import encrypt, decrypt
from app.services.events import register_action, EVENTS, secret_source
from app.services.event_catalog import LABEL_EN

logger = logging.getLogger(__name__)

WEBHOOK_TIMEOUT_SEC = 10
WEBHOOK_RETRY_SEC = 3
PRESETS = ("json", "teams", "slack", "telegram", "n8n")
MAX_TEXT = 8000
_PH = re.compile(r"\{\{\s*(\w+)\s*\}\}")
_HEADER = re.compile(r"^[A-Za-z0-9-]{1,64}$")
_EMAIL = re.compile(r"^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$")

MAIL_DEFAULT = {
    "subject": "[Server Manager] [{{tenant}}] {{event}}: {{resource}}",
    "sr": "Pravilo automatizacije: {{rule}}\nDogađaj: {{event}}\nNa: {{resource}}\nVrednost: {{value}}\nVreme: {{time}}",
    "en": "Automation rule: {{rule}}\nEvent: {{event}}\nOn: {{resource}}\nValue: {{value}}\nTime: {{time}}",
}


# ── zamene u tekstu ───────────────────────────────────────────────────────────
def event_label(etype: str, lang: str) -> str:
    sr = (EVENTS.get(etype) or {}).get("label") or etype
    return (LABEL_EN.get(etype) or sr) if lang == "en" else sr


async def template_vars(rule: dict, ev: dict, lang: str) -> dict:
    from app.services import schedules as core
    t = await fetchrow("SELECT name FROM tenants WHERE id=$1", ev["tenant_id"])
    d = ev.get("data") or {}
    unit = ((EVENTS.get(ev["type"]) or {}).get("value") or {}).get("unit", "")
    val = ""
    if d.get("value") is not None:
        v = d["value"]
        val = f"{round(v) if isinstance(v, float) else v}{unit}"
    elif d.get("container"):
        val = str(d["container"])
    res = ev.get("resource_name") or ""
    evl = event_label(ev["type"], lang)
    tname = t["name"] if t else ""
    now = core.now_local()
    msg = f"[{tname}] {evl}" + (f": {res}" if res else "") + (f" ({val})" if val else "")
    return {"event": evl, "resource": res, "value": val, "tenant": tname, "rule": rule.get("name") or "",
            "time": f"{now.day}. {now.month}. {now.year}. {now:%H:%M:%S}", "message": msg}


def render(tpl: str, values: dict, esc=None) -> str:
    def one(m):
        k = m.group(1)
        if k not in values:
            return m.group(0)
        v = str(values[k])
        return esc(v) if esc else v
    return _PH.sub(one, tpl or "")


def _json_esc(v: str) -> str:
    return json.dumps(v, ensure_ascii=False)[1:-1]


_SAMPLE = {"event": "e", "resource": "r", "value": "1", "time": "t", "tenant": "x", "rule": "y", "message": "m"}


# ── Sacekaj ───────────────────────────────────────────────────────────────────
async def _validate_wait(tid: str, a: dict, ev_def: dict):
    m = a.get("minutes")
    if not isinstance(m, int) or not (1 <= m <= 1440):
        raise ValueError("Cekanje mora biti od 1 do 1440 min")
    a.pop("onError", None)


async def _never(rule, a, ev):      # korak "wait" izvrsava events._run_steps
    return {"ok": True}


register_action("wait", "Sačekaj", _never, _validate_wait)


# ── Webhook ───────────────────────────────────────────────────────────────────
async def _validate_webhook(tid: str, a: dict, ev_def: dict):
    old = await secret_source(tid, a.pop("secretRef", None), "webhook") or {}
    url = (a.pop("url", None) or "").strip()
    if url:
        u = urlparse(url)
        if u.scheme not in ("http", "https") or not u.netloc or len(url) > 2000:
            raise ValueError("Neispravan URL webhook-a")
        a["urlEnc"], a["urlHint"] = encrypt(url), f"{u.scheme}://{u.netloc}"
    elif old.get("urlEnc"):
        a["urlEnc"], a["urlHint"] = old["urlEnc"], old.get("urlHint")
    else:
        raise ValueError("URL webhook-a je obavezan")
    olds = {(h.get("name") or "").lower(): h for h in old.get("headers") or []}
    heads = []
    for h in (a.get("headers") or [])[:10]:
        name = (h.get("name") or "").strip()
        if not name:
            continue
        if not _HEADER.match(name):
            raise ValueError("Neispravan naziv zaglavlja")
        val = h.get("value") or ""
        if val:
            heads.append({"name": name, "valueEnc": encrypt(val)})
        elif olds.get(name.lower(), {}).get("valueEnc"):
            heads.append({"name": name, "valueEnc": olds[name.lower()]["valueEnc"]})
        else:
            raise ValueError("Vrednost zaglavlja je obavezna")
    a["headers"] = heads
    body = a.get("body") or ""
    if len(body) > MAX_TEXT:
        raise ValueError("Tekst je predugacak")
    if body.strip():
        try:
            json.loads(render(body, _SAMPLE, _json_esc))
        except ValueError:
            raise ValueError("Telo webhook-a nije ispravan JSON")
    a["body"] = body
    a["preset"] = a.get("preset") if a.get("preset") in PRESETS else "json"
    a["lang"] = "en" if a.get("lang") == "en" else "sr"
    a["verifyTls"] = a.get("verifyTls") is not False


def _public_webhook(a: dict) -> dict:
    a = dict(a)
    a.pop("urlEnc", None)
    a["headers"] = [{"name": h.get("name"), "hasValue": bool(h.get("valueEnc"))} for h in a.get("headers") or []]
    return a


async def _describe_webhook(tid: str, a: dict) -> dict:
    return {"detail": a.get("urlHint") or "?", "preset": a.get("preset")}


async def _run_webhook(rule: dict, a: dict, ev: dict) -> dict:
    values = await template_vars(rule, ev, a.get("lang") or "sr")
    host = a.get("urlHint")
    if (a.get("body") or "").strip():
        try:
            payload = json.loads(render(a["body"], values, _json_esc))
        except ValueError:
            return {"ok": False, "host": host, "error": "Telo webhook-a nije ispravan JSON"}
    else:     # opsti JSON (i n8n): sva polja dogadjaja
        payload = {"eventType": ev["type"], "resourceType": ev.get("resource_type"),
                   "resourceId": ev.get("resource_id"), "data": ev.get("data") or {}, **values}
    try:
        url = decrypt(a["urlEnc"])
        headers = {h["name"]: decrypt(h["valueEnc"]) for h in a.get("headers") or []}
    except Exception:
        return {"ok": False, "host": host, "error": "Sacuvani URL ili zaglavlje ne moze da se procita"}
    err = None
    for attempt in (1, 2):
        try:
            async with httpx.AsyncClient(timeout=WEBHOOK_TIMEOUT_SEC, verify=a.get("verifyTls", True)) as c:
                r = await c.post(url, content=json.dumps(payload, ensure_ascii=False, default=str).encode(),
                                 headers={"Content-Type": "application/json", **headers})
            if r.status_code < 300:
                return {"ok": True, "host": host, "status": r.status_code}
            err = f"HTTP {r.status_code}"
            if r.status_code < 500 and r.status_code != 429:
                break
        except Exception as e:
            err = (str(e) or e.__class__.__name__)[:200]
        if attempt == 1:
            await asyncio.sleep(WEBHOOK_RETRY_SEC)
    logger.warning(f"Automatizacija '{rule.get('name')}': webhook {host}: {err}")
    return {"ok": False, "host": host, "error": err}


register_action("webhook", "Webhook", _run_webhook, _validate_webhook,
                describe=_describe_webhook, public=_public_webhook)


# ── Mejl ──────────────────────────────────────────────────────────────────────
async def _validate_email(tid: str, a: dict, ev_def: dict):
    if a.get("to") == "custom":
        addrs = list(dict.fromkeys(x.strip() for x in a.get("addresses") or [] if x and x.strip()))
        if not addrs or len(addrs) > 20 or any(not _EMAIL.match(x) for x in addrs):
            raise ValueError("Neispravna email adresa")
        a["addresses"] = addrs
    else:
        a["to"] = "tenant"
        a.pop("addresses", None)
    a["lang"] = "en" if a.get("lang") == "en" else "sr"
    a["subject"] = (a.get("subject") or "").strip()[:200]
    if len(a.get("body") or "") > MAX_TEXT:
        raise ValueError("Tekst je predugacak")
    a["body"] = a.get("body") or ""


async def _describe_email(tid: str, a: dict) -> dict:
    if a.get("to") == "custom":
        return {"detail": ", ".join(a.get("addresses") or [])}
    from app.services.notify import get_recipients
    return {"to": "tenant", "count": len(await get_recipients(tid))}


async def _run_email(rule: dict, a: dict, ev: dict) -> dict:
    from app.services.notify import get_recipients_by_lang, get_smtp_config, send_email
    if a.get("to") == "custom":
        groups = {a.get("lang") or "sr": a.get("addresses") or []}
    else:
        groups = await get_recipients_by_lang(ev["tenant_id"])
    if not any(groups.values()):
        return {"ok": False, "error": "Nema primalaca alarma za ovaj tenant"}
    if not await get_smtp_config():
        return {"ok": False, "error": "SMTP nije podesen"}
    sent, failed = 0, 0
    for lang, to in groups.items():
        if not to:
            continue
        values = await template_vars(rule, ev, lang)
        subject = render(a.get("subject") or MAIL_DEFAULT["subject"], values)
        text = render(a.get("body") or MAIL_DEFAULT["en" if lang == "en" else "sr"], values)
        body = ('<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5">'
                + html.escape(text).replace("\n", "<br>") + "</div>")
        if await send_email(to, subject, body):
            sent += len(to)
        else:
            failed += len(to)
    if failed:
        return {"ok": False, "sent": sent, "error": "Slanje mejla nije uspelo"}
    return {"ok": True, "sent": sent}


register_action("email", "Mejl", _run_email, _validate_email, describe=_describe_email)
