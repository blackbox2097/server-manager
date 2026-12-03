# app/services/webproxy.py
# WEBPROXY_V1 (2.12.2026): "browser u browseru" -- web interfejs uredjaja kroz
# Server Manager. Saobracaj nosi Nginx (portovi webproxy_port_min..max), backend
# samo dodeljuje port i za svaki zahtev odobrava (Nginx auth_request):
#   - port je vezan za IP korisnika + tajni token (cookie smp_<port>)
#   - istice posle webproxy_idle_min neaktivnosti i najkasnije posle webproxy_max_hours
# Sesije su u bazi (ne u memoriji) -- prezive restart i rade i sa vise workera.
# Opste za bilo koji resurs (resource_type/resource_id); za sada ga koriste
# samo mrezni uredjaji.
import asyncio
import logging
import secrets
import ssl

from app.config import get_settings
from app.database import fetchrow, execute

logger = logging.getLogger(__name__)

GOOD_STATUS = (401, 403)


def _ssl_ctx() -> ssl.SSLContext:
    # uredjaji cesto imaju self-signed sertifikat i stari TLS -- isto kao
    # proxy_ssl_* u Nginx konfiguraciji
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    try:
        ctx.minimum_version = ssl.TLSVersion.TLSv1
    except (ValueError, AttributeError):
        pass
    try:
        ctx.set_ciphers("DEFAULT:@SECLEVEL=0")
    except ssl.SSLError:
        pass
    return ctx


def _hostport(host: str, port: int) -> str:
    return f"[{host}]:{port}" if ":" in host else f"{host}:{port}"


async def _http_status(host: str, port: int, tls: bool, timeout: float = 3.0) -> int | None:
    """Status kod odgovora na GET / ili None ako nema HTTP odgovora."""
    writer = None
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(host, port, ssl=_ssl_ctx() if tls else None), timeout)
        writer.write((f"GET / HTTP/1.0\r\nHost: {_hostport(host, port)}\r\n"
                      "User-Agent: ServerManager\r\nConnection: close\r\n\r\n").encode())
        await asyncio.wait_for(writer.drain(), timeout)
        line = await asyncio.wait_for(reader.readline(), timeout)
        parts = line.decode("latin-1").split()
        if len(parts) >= 2 and parts[0].startswith("HTTP/") and parts[1].isdigit():
            return int(parts[1])
        return None
    except Exception:
        return None
    finally:
        if writer is not None:
            writer.close()
            try:
                await asyncio.wait_for(writer.wait_closed(), 1.0)
            except Exception:
                pass


async def detect_target(host: str, scheme: str | None, port: int | None) -> tuple[str, int]:
    """Odredi (scheme, port) web interfejsa. Ako su oba zadata -- bez provere.
    Inace proba HTTPS pa HTTP (podrazumevano 443 pa 80). Prihvata 2xx/3xx/401/403
    (npr. SSTP na 443 vraca gresku pa se ide na 80)."""
    if scheme and port:
        return scheme, port
    if scheme:
        cands = [(scheme, 443 if scheme == "https" else 80)]
    elif port:
        cands = [("https", port), ("http", port)]
    else:
        cands = [("https", 443), ("http", 80)]
    responded = None
    for sch, p in cands:
        st = await _http_status(host, p, sch == "https")
        if st is None:
            continue
        if 200 <= st < 400 or st in GOOD_STATUS:
            return sch, p
        responded = responded or (sch, p)
    if responded:
        return responded
    tried = ", ".join(f"{s}:{p}" for s, p in cands)
    raise LookupError(f"Uredjaj ne odgovara na web ({tried}) -- podesi web port u formi uredjaja")


def _cookie_name(port: int) -> str:
    return f"smp_{port}"


def port_range(scheme: str) -> tuple[int, int, str]:
    """WEBPROXY_TLS_V1: (od, do, sema proxy porta) -- proxy port ima istu semu kao uredjaj."""
    cfg = get_settings()
    lo, hi, tls = cfg.webproxy_port_min, cfg.webproxy_port_max, cfg.webproxy_tls_port_min
    if tls > hi:                       # https portovi iskljuceni -> sve preko http
        return lo, hi, "http"
    if scheme == "https":
        return tls, hi, "https"
    return lo, min(tls - 1, hi), "http"


async def open_session(*, user: dict, tenant_id: str, resource_type: str, resource_id: str,
                       client_ip: str, host: str, scheme: str, port: int) -> dict:
    cfg = get_settings()
    lo, hi, proxy_scheme = port_range(scheme)
    await execute(
        """DELETE FROM web_proxy_sessions
           WHERE last_seen_at < NOW() - make_interval(mins => $1)
              OR created_at   < NOW() - make_interval(hours => $2)""",
        cfg.webproxy_idle_min, cfg.webproxy_max_hours)
    # isti korisnik + isti uredjaj + ista IP -> isti port (novi tab ne trosi novi port)
    row = await fetchrow(
        """UPDATE web_proxy_sessions
           SET target_scheme=$4, target_host=$5, target_port=$6, last_seen_at=NOW()
           WHERE user_id=$1 AND resource_id=$2 AND client_ip=$3::inet AND resource_type=$7
             AND port BETWEEN $8 AND $9
           RETURNING port, token""",
        user["id"], resource_id, client_ip, scheme, host, port, resource_type, lo, hi)
    if row:
        return {"port": row["port"], "token": row["token"], "reused": True, "scheme": proxy_scheme}
    # postojeca sesija na portu pogresne seme (promenjena sema uredjaja) -> nova
    await execute("""DELETE FROM web_proxy_sessions
                     WHERE user_id=$1 AND resource_id=$2 AND client_ip=$3::inet AND resource_type=$4""",
                  user["id"], resource_id, client_ip, resource_type)
    token = secrets.token_urlsafe(32)
    for _ in range(3):
        row = await fetchrow(
            """INSERT INTO web_proxy_sessions
                 (port, token, client_ip, user_id, username, tenant_id, resource_type,
                  resource_id, target_scheme, target_host, target_port)
               SELECT p, $3, $4::inet, $5, $6, $7, $8, $9, $10, $11, $12
               FROM generate_series($1::int, $2::int) p
               WHERE p NOT IN (SELECT port FROM web_proxy_sessions)
               ORDER BY random() LIMIT 1
               ON CONFLICT (port) DO NOTHING
               RETURNING port""",
            lo, hi, token, client_ip,
            user["id"], user.get("username"), tenant_id, resource_type, resource_id,
            scheme, host, port)
        if row:
            return {"port": row["port"], "token": token, "reused": False, "scheme": proxy_scheme}
    raise RuntimeError("Svi proxy portovi su zauzeti -- pokusaj ponovo za par minuta")


async def _valid_session(port: int, client_ip: str, token: str | None):
    if not token:
        return None
    cfg = get_settings()
    row = await fetchrow(
        """SELECT token, target_scheme, target_host, target_port,
                  last_seen_at < NOW() - interval '20 seconds' AS stale
           FROM web_proxy_sessions
           WHERE port=$1 AND client_ip=$2::inet
             AND last_seen_at > NOW() - make_interval(mins => $3)
             AND created_at   > NOW() - make_interval(hours => $4)""",
        port, client_ip, cfg.webproxy_idle_min, cfg.webproxy_max_hours)
    if not row or not secrets.compare_digest(row["token"], token):
        return None
    if row["stale"]:  # last_seen se upisuje najvise jednom u 20 s, ne na svaki zahtev
        await execute("UPDATE web_proxy_sessions SET last_seen_at=NOW() WHERE port=$1", port)
    return row


def strip_own_cookies(raw: str) -> str:
    """Cookie zaglavlje bez nasih smp_* cookie-ja (token ne ide ka uredjaju)."""
    parts = [c.strip() for c in (raw or "").split(";")]
    return "; ".join(c for c in parts if c and not c.startswith("smp_"))


async def authorize(port: int, client_ip: str, cookies: dict) -> dict | None:
    row = await _valid_session(port, client_ip, cookies.get(_cookie_name(port)))
    if not row:
        return None
    host, sch, p = row["target_host"], row["target_scheme"], row["target_port"]
    default = (sch == "https" and p == 443) or (sch == "http" and p == 80)
    hdr_host = (f"[{host}]" if ":" in host else host) if default else _hostport(host, p)
    return {"target": f"{sch}://{_hostport(host, p)}", "host": hdr_host}


async def start(port: int, client_ip: str, token: str | None) -> str | None:
    """Vraca ime cookie-ja ako je token ispravan za port i IP."""
    row = await _valid_session(port, client_ip, token)
    return _cookie_name(port) if row else None


async def close_for_resource(resource_id: str):
    await execute("DELETE FROM web_proxy_sessions WHERE resource_id=$1", resource_id)
