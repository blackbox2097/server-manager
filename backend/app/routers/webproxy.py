# app/routers/webproxy.py
# WEBPROXY_V1: interni endpointi koje zove SAMO Nginx sa proxy portova
# (zaglavlje X-SMP-Secret = WEBPROXY_SECRET iz .env). Bez tajne -> 404, pa
# preko glavnog sajta (/api/) nisu upotrebljivi.
import secrets

import os

from fastapi import APIRouter, HTTPException, Request, Response, Depends
from fastapi.responses import RedirectResponse, HTMLResponse, FileResponse

from app.config import get_settings
from app.services import webproxy

router = APIRouter(prefix="/api/webproxy", tags=["webproxy"], include_in_schema=False)

_DENIED = """<!doctype html><html><head><meta charset="utf-8"><title>Server Manager</title></head>
<body style="font-family:sans-serif;background:#111;color:#ddd;padding:40px">
<h2>Web interface not available</h2>
<p>The session has expired or was opened from another address. Open the web interface again from Server Manager.</p>
<h3 style="margin-top:32px;color:#999">Web interfejs nije dostupan</h3>
<p style="color:#999">Sesija je istekla ili je otvorena sa druge adrese. Otvori web interfejs ponovo iz Server Managera.</p>
</body></html>"""   # I18N_V1: stranica je van aplikacije (jezik korisnika nije poznat) -> oba jezika


def _ctx(req: Request) -> tuple[int, str]:
    secret = get_settings().webproxy_secret
    if not secret or not secrets.compare_digest(req.headers.get("x-smp-secret", ""), secret):
        raise HTTPException(404)
    try:
        port = int(req.headers.get("x-smp-port", ""))
    except ValueError:
        raise HTTPException(404)
    client = req.headers.get("x-smp-client", "")
    if not client:
        raise HTTPException(404)
    return port, client


@router.get("/auth")
async def auth(req: Request):
    port, client = _ctx(req)
    t = await webproxy.authorize(port, client, req.cookies)
    if not t:
        return Response(status_code=403)
    # WEBPROXY_COOKIES_V1: kolacice ka uredjaju bira Nginx (njs, smc<port>_*), ne backend
    return Response(status_code=204, headers={
        "X-SMP-Target": t["target"], "X-SMP-Host": t["host"]})


@router.get("/start")
async def start(req: Request, t: str | None = None):
    port, client = _ctx(req)
    cookie = await webproxy.start(port, client, t)
    if not cookie:
        return HTMLResponse(_DENIED, status_code=403)
    resp = RedirectResponse("/", status_code=302)
    resp.set_cookie(cookie, t, httponly=True, samesite="lax", path="/")
    return resp



# WEBPROXY_TLS_V1: CA sertifikat Server Managera (javni deo) -- korisnik ga jednom uveze u
# browser/Windows i https proxy portovi su bez upozorenja. Treba samo prijava, ne i tajna.
from app.services.auth import get_current_user   # noqa: E402


@router.get("/ca.crt")
async def ca_cert(user=Depends(get_current_user)):
    path = get_settings().webproxy_ca_cert
    if not path or not os.path.isfile(path):
        raise HTTPException(404, "CA sertifikat ne postoji -- koristi se sopstveni sertifikat ili "
                                 "https portovi jos nisu podeseni (scripts/webproxy-nginx.sh)")
    return FileResponse(path, media_type="application/x-x509-ca-cert", filename="ServerManager-CA.crt")
