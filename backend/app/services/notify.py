# app/services/notify.py
import asyncio
import html
import logging
import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

from app.database import fetchrow, fetch, execute
from app.services.crypto import encrypt, decrypt
from app.services.i18n import translate_text   # I18N_V1

logger = logging.getLogger(__name__)


async def get_smtp_config() -> dict | None:
    row = await fetchrow("SELECT * FROM smtp_settings WHERE id = 1")
    if not row or not row["configured"]:
        return None
    cfg = dict(row)
    if cfg.get("password_enc"):
        cfg["password"] = decrypt(cfg["password_enc"])
    return cfg


def _send_sync(cfg: dict, to: list[str], subject: str, html_body: str):
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = f'{cfg["from_name"]} <{cfg["from_email"]}>'
    msg["To"] = ", ".join(to)
    msg.attach(MIMEText(html_body, "html", "utf-8"))

    if cfg["port"] == 465:
        server = smtplib.SMTP_SSL(cfg["host"], cfg["port"], timeout=15)
    else:
        server = smtplib.SMTP(cfg["host"], cfg["port"], timeout=15)
        if cfg.get("use_tls"):
            server.starttls()

    try:
        if cfg.get("username"):
            server.login(cfg["username"], cfg.get("password") or "")
        server.sendmail(cfg["from_email"], to, msg.as_string())
    finally:
        server.quit()


async def send_email(to: list[str], subject: str, html_body: str) -> bool:
    if not to:
        return False
    cfg = await get_smtp_config()
    if not cfg:
        logger.warning("SMTP nije konfigurisan — email nije poslat")
        return False
    try:
        await asyncio.get_event_loop().run_in_executor(None, _send_sync, cfg, to, subject, html_body)
        logger.info(f"Email poslat: '{subject}' -> {', '.join(to)}")
        return True
    except Exception as e:
        logger.error(f"Slanje email-a nije uspelo: {e}")
        return False


async def get_recipients(tenant_id: str) -> list[str]:
    rows = await fetch(
        "SELECT email FROM alert_recipients WHERE tenant_id=$1 AND active=true", tenant_id
    )
    return [r["email"] for r in rows]


async def get_recipients_by_lang(tenant_id: str) -> dict[str, list[str]]:
    """I18N_V1: primaoci grupisani po jeziku mejla -> {'en': [...], 'sr': [...]}."""
    rows = await fetch(
        "SELECT email, language FROM alert_recipients WHERE tenant_id=$1 AND active=true ORDER BY email",
        tenant_id)
    out: dict[str, list[str]] = {}
    for r in rows:
        out.setdefault(r["language"] or "en", []).append(r["email"])
    return out


# ── I18N_V1: tekstovi mejlova (srpski, engleski) ────────────────────────────
# Vrednost: (sr, en) ili (sr, en_jednina, en_mnozina) kad engleski zavisi od broja {n}.
MAIL = {
    "digest.subject":  ("[Server Manager] [{t}] Sažetak: {parts}", "[Server Manager] [{t}] Summary: {parts}"),
    "digest.title":    ("Sažetak promena statusa", "Status change summary"),
    "digest.footer":   ("Server Manager — automatsko obaveštenje (periodični sažetak)",
                        "Server Manager — automatic notification (periodic summary)"),
    "digest.offline":  ("{n} offline", "{n} offline"),
    "digest.recovery": ("{n} oporavka", "{n} recovery", "{n} recoveries"),
    "digest.plus":     (" (+{n} povezana)", " (+{n} linked)"),
    "w.low_battery":   ("{n} prazna baterija", "{n} battery empty"),
    "w.on_battery":    ("{n} na bateriji", "{n} on battery"),
    "w.power_blip":    ("{n} kratak prekid napajanja", "{n} short power outage", "{n} short power outages"),
    "w.nas_pool_problem": ("{n} problem sa pool-om", "{n} pool problem", "{n} pool problems"),
    "w.warning":       ("{n} upozorenja", "{n} warning", "{n} warnings"),
    "w.nas_event":     ("{n} NAS događaj", "{n} NAS event", "{n} NAS events"),
    "h.offline":       ("Offline", "Offline"),
    "h.warning":       ("Upozorenje", "Warning"),
    "h.recovery":      ("Oporavak", "Recovery"),
    "l.reason":        ("Razlog", "Reason"),
    "l.details":       ("Detalji", "Details"),
    "l.error":         ("Greška", "Error"),
    "l.changes":       (" ({n} promene)", " ({n} changes)"),
    "l.linked":        ("↳ povezani serveri ({n}): {names}", "↳ linked servers ({n}): {names}"),
    "l.hypervisor":    ("hipervizor {name} je offline", "hypervisor {name} is offline"),
    "exec.subject":    ("[Server Manager] Izveštaj: {s} ({ok}✓ {err}✗)", "[Server Manager] Report: {s} ({ok}✓ {err}✗)"),
    "exec.title":      ("Izveštaj izvršavanja: {s}", "Execution report: {s}"),
    "exec.ok":         ("Uspešno", "Succeeded"),
    "exec.errors":     ("Greške", "Errors"),
    "exec.total":      ("Ukupno servera", "Total servers"),
    "exec.exit":       ("Exit kod", "Exit code"),
    "exec.duration":   ("Trajanje", "Duration"),
    "exec.footer":     ("Server Manager — automatski izveštaj", "Server Manager — automatic report"),
    "smtp.subject":    ("Server Manager — Test email", "Server Manager — Test email"),
    "smtp.body":       ("Ovo je test email iz Server Manager aplikacije. Ako ovo vidiš, SMTP podešavanja rade ispravno.",
                        "This is a test email from the Server Manager application. If you see it, the SMTP settings work."),
}

STATUS_LABEL = {   # status -> (sr, en)
    "online": ("ONLINE", "ONLINE"), "offline": ("OFFLINE", "OFFLINE"), "warning": ("UPOZORENJE", "WARNING"),
    "unknown": ("NEPOZNATO", "UNKNOWN"), "on_battery": ("NA BATERIJI", "ON BATTERY"),
    "low_battery": ("PRAZNA BATERIJA", "BATTERY EMPTY"), "power_blip": ("KRATAK PREKID NAPAJANJA", "SHORT POWER OUTAGE"),
    "nas_pool_problem": ("PROBLEM SA POOL-OM", "POOL PROBLEM"), "nas_pool_ok": ("POOL ISPRAVAN", "POOL OK"),
    "nas_event": ("DOGAĐAJ", "EVENT"),
}


def mt(lang: str, key: str, **kw) -> str:
    """Tekst mejla na jeziku primaoca."""
    v = MAIL[key]
    if lang == "en":
        txt = v[1] if len(v) == 2 or kw.get("n") == 1 else v[2]
    else:
        txt = v[0]
    return txt.format(**kw)


async def _send_digest_unlocked(only_tenant: str | None = None):
    """Periodicni posao (APScheduler, svakih notification_digest_interval_sec)
    -- sakuplja sve pending_notifications redove PO TENANTU i salje JEDAN
    zbirni email po tenantu, umesto pojedinacnog mejla po dogadjaju. Resava
    "alert storm" problem (masovni istovremeni pad vise uredjaja -> bujica
    pojedinacnih mejlova). I18N_V1: jedan mejl po jeziku primalaca."""
    if only_tenant:
        tenant_rows = await fetch(
            "SELECT DISTINCT tenant_id FROM pending_notifications WHERE tenant_id=$1", only_tenant)
    else:
        tenant_rows = await fetch("SELECT DISTINCT tenant_id FROM pending_notifications")
    for trow in tenant_rows:
        tenant_id = str(trow["tenant_id"])
        items = await fetch(
            "SELECT * FROM pending_notifications WHERE tenant_id=$1 ORDER BY occurred_at", tenant_id)
        if not items:
            continue
        ids = [i["id"] for i in items]
        _trows = await fetch("SELECT name FROM tenants WHERE id=$1", tenant_id)
        tenant_label = html.escape(_trows[0]["name"]) if _trows else "?"
        by_lang = await get_recipients_by_lang(tenant_id)
        if not by_lang:
            await execute("DELETE FROM pending_notifications WHERE id = ANY($1::bigint[])", ids)
            continue
        by_resource, order = {}, []
        for it in items:
            key = (it["resource_type"], str(it["resource_id"]))
            if key not in by_resource:
                by_resource[key] = []
                order.append(key)
            by_resource[key].append(it)
        # DIGEST_CORR_V1 (20.11.2026): server rucno povezan sa VM na hipervizoru
        # (virtual_machines.linked_server_id). Ako je hipervizor u ISTOM paketu i
        # ISTOJ sekciji (offline/oporavak), server ide ispod hipervizora umesto
        # zasebne linije. Ako je hipervizor vec offline iz ranijeg paketa,
        # linija servera ostaje uz napomenu (Ivanova odluka: opcija a).
        def _cat(st):
            return ("offline" if st == "offline" else "online" if st in ("online", "nas_pool_ok")
                    else "warning" if st in ("warning", "on_battery", "low_battery", "power_blip", "nas_pool_problem", "nas_event") else None)
        corr_nested: dict = {}       # parent_key -> [imena povezanih servera]
        corr_skip: set = set()       # child kljucevi prikazani ispod hipervizora
        corr_note: dict = {}         # child_key -> ime hipervizora koji je offline
        corr_counts = {"offline": 0, "online": 0}
        srv_ids = [rid for (rt, rid) in order if rt == "server"]
        if srv_ids:
            try:
                links = await fetch(
                    """SELECT v.linked_server_id::text AS child, v.hypervisor_id::text AS parent,
                              h.name AS parent_name, h.status AS parent_status
                       FROM virtual_machines v JOIN servers h ON h.id = v.hypervisor_id
                       WHERE v.linked_server_id::text = ANY($1::text[])""", srv_ids)
            except Exception:
                logger.exception("Digest: korelacija hipervizor/VM nije uspela -- saljem bez nje")
                links = []
            for ln in links:
                ck, pk = ("server", ln["child"]), ("server", ln["parent"])
                if ck not in by_resource:
                    continue
                c_cat = _cat(by_resource[ck][-1]["new_status"])
                p_cat = _cat(by_resource[pk][-1]["new_status"]) if pk in by_resource else None
                if c_cat in ("offline", "online") and c_cat == p_cat:
                    corr_nested.setdefault(pk, []).append(by_resource[ck][-1]["resource_name"])
                    corr_skip.add(ck)
                    corr_counts[c_cat] += 1
                elif c_cat == "offline" and ln["parent_status"] == "offline":
                    corr_note[ck] = ln["parent_name"]

        def render(lang: str):
            """-> (naslov, telo) na jeziku lang, ili None ako nema sta da se posalje."""
            sl = lambda st: STATUS_LABEL[st][1 if lang == "en" else 0] if st in STATUS_LABEL else st
            offline_lines, warning_lines, recovery_lines = [], [], []
            warn_kinds: dict = {}   # DIGEST_SUBJECT_V1: vrsta upozorenja -> broj (za naslov i sazetak)
            for key in order:
                if key in corr_skip:
                    continue
                events = by_resource[key]
                last = events[-1]
                chain = [events[0]["old_status"]] + [e["new_status"] for e in events]
                dedup_chain = [chain[0]]
                for st in chain[1:]:
                    if st != dedup_chain[-1]:
                        dedup_chain.append(st)
                flap_suffix = mt(lang, "l.changes", n=len(events)) if len(events) > 1 else ""
                chain_str = (" → ".join(sl(st) for st in dedup_chain)
                             if len(events) > 1 else sl(last["new_status"]))
                metrics_parts = []
                for label, field in (("CPU", "cpu_percent"), ("RAM", "ram_percent"), ("Disk", "disk_percent")):
                    val = last[field]
                    if val is None:
                        continue
                    # DIGEST_CORR_V1: bez oznake po fiksnih 90% -- prag je po serveru,
                    # a razlog upozorenja (sa pragom) je u liniji "Razlog:"
                    metrics_parts.append(f'<span style="color:#374151;">{label}: {round(float(val))}%</span>')
                metrics_html = (f'<div style="margin-top:2px; font-size:13px;">{" &nbsp;|&nbsp; ".join(metrics_parts)}</div>'
                                if metrics_parts else "")
                err_label = mt(lang, "l.reason" if last["new_status"] == "warning"
                               else "l.details" if last["new_status"] in ("nas_pool_problem", "nas_pool_ok", "nas_event")
                               else "l.error")
                err_txt = translate_text(last["error_message"], lang) if last["error_message"] else None
                error_html = (f'<div style="color:#888; font-size:12px; margin-top:2px;">{err_label}: {html.escape(err_txt)}</div>'
                              if err_txt else "")
                note_html = (f'<div style="color:#888; font-size:12px; margin-top:2px;">'
                             f'({mt(lang, "l.hypervisor", name=html.escape(corr_note[key]))})</div>'
                             if key in corr_note else "")
                kids = corr_nested.get(key)
                nested_html = (f'<div style="color:#555; font-size:13px; margin-top:2px;">'
                               f'{mt(lang, "l.linked", n=len(kids), names=html.escape(", ".join(sorted(kids, key=str.lower))))}</div>'
                               if kids else "")
                line = f"""
                <div style="padding:8px 0; border-bottom:1px solid #eee;">
                  <strong>[{tenant_label}] {last["resource_name"]}</strong>{flap_suffix} — {chain_str}
                  {metrics_html}
                  {error_html}
                  {note_html}
                  {nested_html}
                </div>"""
                if last["new_status"] == "offline":
                    offline_lines.append(line)
                elif last["new_status"] in ("warning", "on_battery", "low_battery", "power_blip", "nas_pool_problem", "nas_event"):
                    warning_lines.append(line)
                    warn_kinds[last["new_status"]] = warn_kinds.get(last["new_status"], 0) + 1
                elif last["new_status"] in ("online", "nas_pool_ok"):
                    recovery_lines.append(line)
            if not (offline_lines or warning_lines or recovery_lines):
                return None
            subject_parts = []
            _plus = lambda n: mt(lang, "digest.plus", n=n) if n else ""
            # DIGEST_SUBJECT_V1 (4.12.2026): UPS stanja imenom u naslovu ("1 na bateriji"), ne kao "upozorenja"
            _warn_txt = [mt(lang, f"w.{k}", n=warn_kinds[k]) for k in (
                "low_battery", "on_battery", "power_blip", "nas_pool_problem", "warning", "nas_event") if warn_kinds.get(k)]
            off_txt = mt(lang, "digest.offline", n=len(offline_lines)) + _plus(corr_counts["offline"])
            rec_txt = mt(lang, "digest.recovery", n=len(recovery_lines)) + _plus(corr_counts["online"])
            if offline_lines: subject_parts.append(off_txt)
            subject_parts.extend(_warn_txt)
            if recovery_lines: subject_parts.append(rec_txt)
            subject = mt(lang, "digest.subject", t=tenant_label, parts=" · ".join(subject_parts))
            summary_bits = []
            if offline_lines:
                summary_bits.append(f'<span style="color:#ef4444; font-weight:600;">{off_txt}</span>')
            for _t in _warn_txt:
                summary_bits.append(f'<span style="color:#eab308; font-weight:600;">{_t}</span>')
            if recovery_lines:
                summary_bits.append(f'<span style="color:#22c55e; font-weight:600;">{rec_txt}</span>')
            summary_html = f'<p style="font-size:14px;">{" &nbsp;·&nbsp; ".join(summary_bits)}</p>'
            sections_html = ""
            if offline_lines:
                sections_html += f'<h3 style="color:#ef4444; margin-bottom:4px;">{mt(lang, "h.offline")}</h3>{"".join(offline_lines)}'
            if warning_lines:
                sections_html += f'<h3 style="color:#eab308; margin-bottom:4px;">{mt(lang, "h.warning")}</h3>{"".join(warning_lines)}'
            if recovery_lines:
                sections_html += f'<h3 style="color:#22c55e; margin-bottom:4px;">{mt(lang, "h.recovery")}</h3>{"".join(recovery_lines)}'
            body = f"""
        <div style="font-family: -apple-system, sans-serif; max-width: 560px;">
          <h2 style="color:#374151;">{mt(lang, "digest.title")}</h2>
          {summary_html}
          {sections_html}
          <p style="color:#888; font-size:12px; margin-top:20px;">{mt(lang, "digest.footer")}</p>
        </div>
        """
            return subject, body

        for lang, recipients in by_lang.items():
            msg = render(lang)
            if msg:
                await send_email(recipients, *msg)
        await execute("DELETE FROM pending_notifications WHERE id = ANY($1::bigint[])", ids)

# Lock sprecava da se periodicni digest i trenutni UPS flush preklope i
# dvaput posalju iste pending_notifications redove (odluka 9.11.2026).
_digest_lock = asyncio.Lock()


async def send_digest_emails(tenant_id: str | None = None):
    """Javni ulaz u digest. Bez argumenta = periodicni posao (svi tenanti);
    sa tenant_id = trenutni flush (UPS baterijski dogadjaji)."""
    async with _digest_lock:
        await _send_digest_unlocked(only_tenant=tenant_id)


def start():
    """Registruje periodicni digest posao -- poziva se iz main.py lifespan-a,
    isti obrazac kao monitor.start()/retention.start()/snmp.start()."""
    from app.services.monitor import scheduler
    from app.config import get_settings
    cfg = get_settings()
    scheduler.add_job(
        send_digest_emails, "interval",
        seconds=cfg.notification_digest_interval_sec, id="notify_digest",
    )
    logger.info(f"Notifikacioni digest pokrenut (interval: {cfg.notification_digest_interval_sec}s)")


def _status_label(s: str, lang: str = "sr") -> str:
    return STATUS_LABEL[s][1 if lang == "en" else 0] if s in STATUS_LABEL else s


async def notify_server_status(server: dict, old_status: str, new_status: str, metrics: dict | None = None):
    """Poziva se iz monitor.py pri promeni statusa servera."""
    if old_status == new_status:
        return

    tenant = await fetchrow(
        "SELECT alerts_enabled, alert_on_offline, alert_on_recovery, alert_on_warning FROM tenants WHERE id=$1",
        server["tenant_id"]
    )
    if not tenant or not tenant["alerts_enabled"]:
        return

    # NSRV_WARN_V1: prekidac po serveru (email_alerts) gasi SAMO mejl upozorenja
    # i oporavak iz upozorenja; offline/oporavak iz offline-a ostaju na tenantu
    warn_mail   = server.get("email_alerts") is not False
    is_recovery = new_status == "online" and (
        old_status == "offline" or (old_status == "warning" and warn_mail))
    is_offline  = new_status == "offline"
    is_warning  = new_status == "warning" and old_status != "offline" and warn_mail

    should_send = (
        (is_offline  and tenant["alert_on_offline"]) or
        (is_recovery and tenant["alert_on_recovery"]) or
        (is_warning  and tenant["alert_on_warning"])
    )
    if not should_send:
        return

    cpu = metrics.get("cpuPercent") if metrics else None
    ram = metrics.get("ramPercent") if metrics else None
    disk = metrics.get("diskPercent") if metrics else None
    await execute(
        """INSERT INTO pending_notifications
             (tenant_id, resource_type, resource_id, resource_name, old_status, new_status,
              error_message, cpu_percent, ram_percent, disk_percent)
           VALUES ($1,'server',$2,$3,$4,$5,$6,$7,$8,$9)""",
        server["tenant_id"], server["id"], server["name"], old_status, new_status,
        (server.get("last_error")[:300] if (is_offline or is_warning) and server.get("last_error") else None),
        cpu, ram, disk,
    )
    return


async def notify_container_changes(server: dict, changes: list[dict]):
    """Poziva se iz monitor.sync_vms za PRACENE Docker kontejnere. Isti tenant
    prekidaci kao za servere (alerts_enabled, alert_on_offline/recovery/warning)
    i isti pending_notifications/digest -- jedan zbirni mejl po tenantu.
    online = running, warning = restarting/unhealthy, offline = stopped/paused/uklonjen."""
    tenant = await fetchrow(
        "SELECT alerts_enabled, alert_on_offline, alert_on_recovery, alert_on_warning FROM tenants WHERE id=$1",
        server["tenant_id"])
    if not tenant or not tenant["alerts_enabled"]:
        return
    for c in sorted(changes, key=lambda c: (c["stack"] or "~", c["name"])):
        old, new = c["old"], c["new"]
        is_recovery = new == "online" and old in ("offline", "warning")
        is_offline = new == "offline"
        is_warning = new == "warning" and old != "offline"
        if not ((is_offline and tenant["alert_on_offline"]) or
                (is_recovery and tenant["alert_on_recovery"]) or
                (is_warning and tenant["alert_on_warning"])):
            continue
        name = " › ".join(p for p in (server["name"], c.get("stack"), c["name"]) if p)
        if new != "online" and c.get("state"):
            name += f" ({c['state']})"
        await execute(
            """INSERT INTO pending_notifications
                 (tenant_id, resource_type, resource_id, resource_name, old_status, new_status)
               VALUES ($1,'container',$2,$3,$4,$5)""",
            server["tenant_id"], c["id"], name, old, new)


async def notify_network_device_status(device: dict, old_status: str, new_status: str,
                                       kind: str | None = None, prev_kind: str | None = None):
    """Poziva se iz snmp.py pri potvrdjenoj promeni statusa mreznog uredjaja.
    Ogledalo notify_server_status, ali koristi ODVOJENE tenant toggle-e
    (alert_network_offline/recovery/warning), ne alert_on_offline/recovery/warning
    koji vaze za servere -- svesna odluka od 11.8.2026 da se alarmi mogu
    nezavisno ukljuciti/iskljuciti po tipu (server vs. mrezni uredjaj).

    NW_WARN_V1 (20.11.2026): warning mejl SAMO za greske na portovima
    (kind='errors'); discardi samo boje status. Oporavak iz warninga ide mejlom
    samo ako je warning bio zbog gresaka. Prelaz discards -> errors dok je
    uredjaj vec u warningu = nov warning mejl. Prekidac po uredjaju
    (email_alerts) gasi SAMO warning mejlove i oporavak iz njih; offline i
    oporavak iz offline-a idu po tenant prekidacima."""
    escalation = (old_status == new_status == "warning"
                  and prev_kind == "discards" and kind == "errors")
    if old_status == new_status and not escalation:
        return

    tenant = await fetchrow(
        "SELECT alerts_enabled, alert_network_offline, alert_network_recovery, alert_network_warning "
        "FROM tenants WHERE id=$1",
        device["tenant_id"]
    )
    if not tenant or not tenant["alerts_enabled"]:
        return

    warn_mail   = device.get("email_alerts") is not False
    is_offline  = new_status == "offline"
    is_warning  = (new_status == "warning" and old_status != "offline"
                   and kind == "errors" and warn_mail)
    is_recovery = new_status == "online" and (
        old_status == "offline"
        or (old_status == "warning" and prev_kind == "errors" and warn_mail)
    )

    should_send = (
        (is_offline  and tenant["alert_network_offline"]) or
        (is_recovery and tenant["alert_network_recovery"]) or
        (is_warning  and tenant["alert_network_warning"])
    )
    if not should_send:
        return

    err = device.get("last_error")
    await execute(
        """INSERT INTO pending_notifications
             (tenant_id, resource_type, resource_id, resource_name, old_status, new_status,
              error_message, cpu_percent, ram_percent, disk_percent)
           VALUES ($1,'network_device',$2,$3,$4,$5,$6,NULL,NULL,NULL)""",
        device["tenant_id"], device["id"], device["name"], old_status, new_status,
        (err[:300] if err and (is_offline or is_warning) else None),
    )
    return


async def notify_ups_status(ups: dict, old_status: str, new_status: str):
    """Poziva se iz nut.py pri potvrdjenoj promeni statusa UPS-a. Odvojeni
    tenant toggle-i alert_ups_* (odluka 9.11.2026). Ulazak u bateriju i svaki
    izlazak iz nje salju se ODMAH (pending + trenutni flush za taj tenant);
    ostalo ide kroz periodicni digest."""
    if old_status == new_status:
        return

    tenant = await fetchrow(
        "SELECT alerts_enabled, alert_ups_on_battery, alert_ups_offline, "
        "alert_ups_recovery, alert_ups_warning FROM tenants WHERE id=$1",
        ups["tenant_id"]
    )
    if not tenant or not tenant["alerts_enabled"]:
        return

    battery = ("on_battery", "low_battery")
    left_battery = old_status in battery and new_status not in battery
    is_battery  = new_status in battery
    is_offline  = new_status == "offline" and not left_battery
    # izlazak iz baterije je UVEK oporavak (i kad je novi status warning, npr. RB)
    is_recovery = left_battery or (new_status == "online" and old_status in ("warning", "offline"))
    is_warning  = new_status == "warning" and not left_battery and old_status != "offline"

    should_send = (
        (is_battery  and tenant["alert_ups_on_battery"]) or
        (is_offline  and tenant["alert_ups_offline"]) or
        (is_recovery and tenant["alert_ups_recovery"]) or
        (is_warning  and tenant["alert_ups_warning"])
    )
    if not should_send:
        return

    err = ups.get("last_error")
    error_message = err[:300] if err and (is_offline or is_warning) else None
    await execute(
        """INSERT INTO pending_notifications
             (tenant_id, resource_type, resource_id, resource_name, old_status, new_status,
              error_message, cpu_percent, ram_percent, disk_percent)
           VALUES ($1,'ups',$2,$3,$4,$5,$6,NULL,NULL,NULL)""",
        ups["tenant_id"], ups["id"], ups["name"], old_status, new_status, error_message,
    )

    if is_battery or left_battery:
        try:
            await send_digest_emails(tenant_id=str(ups["tenant_id"]))
        except Exception:
            logger.exception("UPS: trenutno slanje alarma neuspesno -- ostaje za periodicni digest")


async def notify_ups_power_blip(ups: dict, start: str, end: str, duration: int | None):
    """Kratak ispad koji je prosao izmedju dva poll-a (otkriven iz dnevnika
    izvora). Jedan objedinjen TRENUTNI mejl (odluka 13.11.2026, opcija b),
    pod istim prekidacem kao prelazak na bateriju (alert_ups_on_battery)."""
    tenant = await fetchrow(
        "SELECT alerts_enabled, alert_ups_on_battery FROM tenants WHERE id=$1", ups["tenant_id"])
    if not tenant or not tenant["alerts_enabled"] or not tenant["alert_ups_on_battery"]:
        return
    dur_txt = f"{duration} s" if duration is not None else "trajanje nepoznato"
    await execute(
        """INSERT INTO pending_notifications
             (tenant_id, resource_type, resource_id, resource_name, old_status, new_status,
              error_message, cpu_percent, ram_percent, disk_percent)
           VALUES ($1,'ups',$2,$3,'online','power_blip',$4,NULL,NULL,NULL)""",
        ups["tenant_id"], ups["id"], ups["name"],
        f"Kratak prekid napajanja: {start} – {end} ({dur_txt})",
    )
    try:
        await send_digest_emails(tenant_id=str(ups["tenant_id"]))
    except Exception:
        logger.exception("UPS: trenutno slanje (kratak prekid) neuspesno -- ostaje za periodicni digest")


# ── NAS (7.12.2026) ─────────────────────────────────────────────────────────
async def _nas_tenant(nas: dict):
    t = await fetchrow(
        "SELECT alerts_enabled, alert_nas_offline, alert_nas_recovery, alert_nas_warning, "
        "alert_nas_pool, alert_nas_events FROM tenants WHERE id=$1", nas["tenant_id"])
    return t if t and t["alerts_enabled"] else None


async def notify_nas_status(nas: dict, old_status: str, new_status: str):
    """Potvrdjena promena statusa NAS-a (nas_poller.py) -- digest, kao serveri.
    Prekidac po NAS-u (email_alerts) gasi SAMO mejlove upozorenja i oporavka
    iz njih; offline i oporavak iz offline-a idu po tenant prekidacima."""
    if old_status == new_status:
        return
    tenant = await _nas_tenant(nas)
    if not tenant:
        return
    warn_mail   = nas.get("email_alerts") is not False
    is_offline  = new_status == "offline"
    is_warning  = new_status == "warning" and old_status != "offline" and warn_mail
    is_recovery = new_status == "online" and (old_status == "offline" or (old_status == "warning" and warn_mail))
    if not ((is_offline and tenant["alert_nas_offline"]) or
            (is_warning and tenant["alert_nas_warning"]) or
            (is_recovery and tenant["alert_nas_recovery"])):
        return
    err = nas.get("last_error")
    await execute(
        """INSERT INTO pending_notifications
             (tenant_id, resource_type, resource_id, resource_name, old_status, new_status, error_message)
           VALUES ($1,'nas',$2,$3,$4,$5,$6)""",
        nas["tenant_id"], nas["id"], nas["name"], old_status, new_status,
        (err[:300] if err and (is_offline or is_warning) else None))


async def notify_nas_pool(nas: dict, problem: bool, text: str):
    """Problem sa pool-om nastao / otklonjen -- jedan TRENUTNI mejl po promeni
    (Ivanova odluka 7.12.2026), prekidac alert_nas_pool."""
    tenant = await _nas_tenant(nas)
    if not tenant or not tenant["alert_nas_pool"]:
        return
    await execute(
        """INSERT INTO pending_notifications
             (tenant_id, resource_type, resource_id, resource_name, old_status, new_status, error_message)
           VALUES ($1,'nas_pool',$2,$3,$4,$5,$6)""",
        nas["tenant_id"], nas["id"], nas["name"],
        "online" if problem else "nas_pool_problem",
        "nas_pool_problem" if problem else "nas_pool_ok", text[:300])
    try:
        await send_digest_emails(tenant_id=str(nas["tenant_id"]))
    except Exception:
        logger.exception("NAS: trenutno slanje (pool) neuspesno -- ostaje za periodicni digest")


async def notify_nas_event(nas: dict, text: str):
    """Nov alarm izvora (WARNING+) -- linija u digestu, prekidac alert_nas_events.
    Svaki dogadjaj je zaseban red u mejlu (sopstveni resource_id), da se vise
    dogadjaja istog NAS-a ne stopi u jednu liniju."""
    tenant = await _nas_tenant(nas)
    if not tenant or not tenant["alert_nas_events"]:
        return
    await execute(
        """INSERT INTO pending_notifications
             (tenant_id, resource_type, resource_id, resource_name, old_status, new_status, error_message)
           VALUES ($1,'nas_event',gen_random_uuid(),$2,'online','nas_event',$3)""",
        nas["tenant_id"], nas["name"], text[:300])


async def notify_execution(execution_id: str):
    """Poziva se nakon svakog rucno pokrenutog izvrsavanja skripte (Execute stranica).
    Zakazani poslovi imaju SOPSTVENU logiku (notify_scheduled_execution) — ne prolaze ovuda."""
    exec_row = await fetchrow("SELECT * FROM executions WHERE id=$1", execution_id)
    if not exec_row:
        return

    tenant = await fetchrow(
        """SELECT alerts_enabled, alert_on_execution_failure, alert_on_execution_report
           FROM tenants WHERE id=$1""",
        exec_row["tenant_id"]
    )
    if not tenant or not tenant["alerts_enabled"]:
        return

    has_failures = exec_row["error_count"] > 0
    should_send = (
        (has_failures and tenant["alert_on_execution_failure"]) or
        tenant["alert_on_execution_report"]
    )
    if not should_send:
        return

    by_lang = await get_recipients_by_lang(str(exec_row["tenant_id"]))
    for lang, recipients in by_lang.items():   # I18N_V1: mejl po jeziku primalaca
        await send_execution_email(exec_row, recipients, lang)


async def notify_scheduled_execution(execution_id: str, tenant_id: str,
                                      notify_on_failure: bool, notify_always: bool):
    """Zasebna logika za zakazane poslove — koristi PODESAVANJA TOG KONKRETNOG POSLA,
    ne opsta tenant podesavanja za rucna izvrsavanja. Master prekidac (alerts_enabled)
    i lista primalaca i dalje dolaze sa nivoa tenanta."""
    tenant = await fetchrow("SELECT alerts_enabled FROM tenants WHERE id=$1", tenant_id)
    if not tenant or not tenant["alerts_enabled"]:
        return

    exec_row = await fetchrow("SELECT * FROM executions WHERE id=$1", execution_id)
    if not exec_row:
        return

    has_failures = exec_row["error_count"] > 0
    should_send = (has_failures and notify_on_failure) or notify_always
    if not should_send:
        return

    by_lang = await get_recipients_by_lang(tenant_id)
    for lang, recipients in by_lang.items():   # I18N_V1
        await send_execution_email(exec_row, recipients, lang)


async def send_execution_report(execution_id: str, tenant_id: str, override_recipients: list[str] | None = None):
    """Rucno pokrenuto slanje izvestaja (dugme u UI) — zaobilazi sve toggle provere."""
    exec_row = await fetchrow("SELECT * FROM executions WHERE id=$1 AND tenant_id=$2", execution_id, tenant_id)
    if not exec_row:
        raise ValueError("Execution nije pronadjen")

    by_lang = {"en": override_recipients} if override_recipients else await get_recipients_by_lang(tenant_id)
    if not by_lang:
        raise ValueError("Nema definisanih primalaca za ovaj tenant")

    for lang, recipients in by_lang.items():   # I18N_V1
        await send_execution_email(exec_row, recipients, lang)


async def send_execution_email(exec_row, recipients: list[str], lang: str = "sr"):
    results = await fetch(
        "SELECT server_name, status, exit_code, duration_ms FROM execution_results WHERE execution_id=$1 ORDER BY server_name",
        exec_row["id"]
    )
    status_color = "#22c55e" if exec_row["status"] == "done" and exec_row["error_count"] == 0 else \
                   ("#eab308" if exec_row["error_count"] > 0 and exec_row["success_count"] > 0 else "#ef4444")

    rows_html = "".join(
        f"""<tr>
              <td style="padding:4px 8px; border-bottom:1px solid #333;">{r['server_name']}</td>
              <td style="padding:4px 8px; border-bottom:1px solid #333; color:{'#22c55e' if r['status']=='success' else '#ef4444'};">{r['status']}</td>
              <td style="padding:4px 8px; border-bottom:1px solid #333;">{r['exit_code']}</td>
              <td style="padding:4px 8px; border-bottom:1px solid #333;">{r['duration_ms'] or 0}ms</td>
            </tr>"""
        for r in results
    )

    sname = translate_text(exec_row['script_name'], lang)   # npr. "[Automatizacija] …"
    subject = mt(lang, "exec.subject", s=sname, ok=exec_row['success_count'], err=exec_row['error_count'])
    body = f"""
    <div style="font-family: -apple-system, sans-serif; max-width: 600px;">
      <h2 style="color:{status_color};">{mt(lang, "exec.title", s=sname)}</h2>
      <p><strong>Status:</strong> {exec_row['status']} | <strong>{mt(lang, "exec.ok")}:</strong> {exec_row['success_count']} |
         <strong>{mt(lang, "exec.errors")}:</strong> {exec_row['error_count']} | <strong>{mt(lang, "exec.total")}:</strong> {exec_row['server_count']}</p>
      <table style="border-collapse:collapse; width:100%; font-size:13px; margin-top:12px;">
        <thead>
          <tr style="text-align:left; color:#888;">
            <th style="padding:4px 8px;">Server</th><th style="padding:4px 8px;">Status</th>
            <th style="padding:4px 8px;">{mt(lang, "exec.exit")}</th><th style="padding:4px 8px;">{mt(lang, "exec.duration")}</th>
          </tr>
        </thead>
        <tbody>{rows_html}</tbody>
      </table>
      <p style="color:#888; font-size:12px; margin-top:20px;">{mt(lang, "exec.footer")}</p>
    </div>
    """
    await send_email(recipients, subject, body)
