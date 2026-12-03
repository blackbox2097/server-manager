# conn_dispatch.py -- centralni sloj za izbor SSH vs WinRM vs hipervizor API po serveru.
#
# server["os_type"] == "proxmox"/"esxi"
#   -> ide direktno na odgovarajuci hipervizor konektor, connection_method
#      se ne primenjuje (nije SSH/WinRM izbor).
#
# server["connection_method"] moze biti:
#   "ssh"   -- uvek SSH, bez fallback-a
#   "winrm" -- uvek WinRM (korisnik eksplicitno forsira)
#   "auto"  -- (default) probaj SSH; ako SSH KONEKCIJA ne uspe (SSHConnectionError),
#              server je Windows ili Hyper-V host I WinRM je podesen (lozinka upisana),
#              padni na WinRM. Inace se SSH greska propagira dalje nepromenjena.
#
# WINRM_FB_V1 (3.12.2026):
#   - fallback i za Hyper-V hostove (host je Windows)
#   - fallback samo kad je WinRM podesen -- bez toga se cekao WinRM timeout i
#     prava SSH greska je bila zamenjena WinRM greskom
#   - kad i WinRM ne uspe, greska sadrzi oba razloga (SSH + WinRM)
#   - server["_conn_via"] = "ssh" | "fallback" | "winrm" -- monitor.py ga cita i
#     pamti u servers.conn_via (bedz "fallback" u koloni Konekcija + audit)
#   - izvrsavanje preko fallback-a dobija napomenu na pocetku izlaza
#
# Ovo NE hvata greske same skripte/komande (npr. exitCode != 0) -- samo
# greske na nivou same konekcije (server ugasen, pogresna lozinka, port
# zatvoren, itd), zahvaljujuci SSHConnectionError iz ssh.py.

import logging
from app.services import ssh
from app.services.ssh import SSHConnectionError

logger = logging.getLogger(__name__)

_UNSUPPORTED_MSG = "Ova operacija nije podrzana za hipervizore."
_WIN_TYPES = ("windows", "hyperv")
FALLBACK_NOTE = ("[Server Manager] SSH nije dostupan -- izvrseno preko WinRM fallback-a "
                 "(bez zivog izlaza; otkazivanje i vremenski limit ne prekidaju proces na serveru).\n\n")


def _method(server: dict) -> str:
    return server.get("connection_method") or "auto"


def winrm_configured(server: dict) -> bool:
    return bool(server.get("_winrm_password") or server.get("winrm_password"))


def _fallback_allowed(server: dict) -> bool:
    return (_method(server) == "auto" and server.get("os_type") in _WIN_TYPES
            and winrm_configured(server))


def _winrm():
    from app.services import winrm
    return winrm


async def get_metrics(server: dict) -> dict:
    if server.get("os_type") == "proxmox":
        from app.services.proxmox import get_metrics as proxmox_get_metrics
        return await proxmox_get_metrics(server)
    if server.get("os_type") == "esxi":
        from app.services.esxi import get_metrics as esxi_get_metrics
        return await esxi_get_metrics(server)

    if _method(server) == "winrm" and server.get("os_type") in _WIN_TYPES:
        m = await _winrm().get_metrics(server)
        server["_conn_via"] = "winrm"
        return m
    try:
        m = await ssh.get_metrics(server)
        server["_conn_via"] = "ssh"
        return m
    except SSHConnectionError as e:
        if not _fallback_allowed(server):
            raise
        logger.warning(f"SSH konekcija neuspesna za {server.get('name')}, fallback na WinRM: {e}")
        try:
            m = await _winrm().get_metrics(server)
        except Exception as e2:
            raise SSHConnectionError(f"SSH: {e} | WinRM fallback: {e2}") from e2
        server["_conn_via"] = "fallback"
        return m


async def execute_script(server: dict, script_content: str, rid=None, on_chunk=None) -> dict:
    """rid = execution_results.id, opciono -- provlaci se do ssh.py radi
    registracije u exec_registry (hard timeout / rucno otkazivanje). WinRM
    put ga ne koristi (otkazivanje ne prekida proces na serveru).
    on_chunk = opcioni callback za zivi prikaz izlaza -- samo SSH put."""
    if server.get("os_type") in ("proxmox", "esxi"):
        return {"exitCode": -1, "stdout": "", "stderr": _UNSUPPORTED_MSG, "durationMs": 0}

    if _method(server) == "winrm" and server.get("os_type") in _WIN_TYPES:
        server["_conn_via"] = "winrm"
        return await _winrm().execute_script(server, script_content)
    try:
        r = await ssh.execute_script(server, script_content, rid=rid, on_chunk=on_chunk)
        server["_conn_via"] = "ssh"
        return r
    except SSHConnectionError as e:
        if not _fallback_allowed(server):
            raise
        logger.warning(f"SSH konekcija neuspesna za {server.get('name')}, fallback na WinRM: {e}")
        r = await _winrm().execute_script(server, script_content)
        if r.get("exitCode") == -1 and not r.get("stdout"):
            # ni WinRM nije uspeo (konekcija/autentifikacija/predugacka skripta)
            r["stderr"] = f"SSH: {e} | WinRM fallback: {r.get('stderr') or 'neuspesno'}"
        else:
            r["stdout"] = FALLBACK_NOTE + (r.get("stdout") or "")
        server["_conn_via"] = "fallback"
        return r


async def test_connection(server: dict) -> dict:
    if server.get("os_type") == "proxmox":
        from app.services.proxmox import test_connection as proxmox_test_connection
        return await proxmox_test_connection(server)
    if server.get("os_type") == "esxi":
        from app.services.esxi import test_connection as esxi_test_connection
        return await esxi_test_connection(server)

    if _method(server) == "winrm" and server.get("os_type") in _WIN_TYPES:
        r = await _winrm().test_connection(server)
        r["via"] = "winrm"
        return r
    try:
        r = await ssh.test_connection(server)
        r["via"] = "ssh"
        return r
    except SSHConnectionError as e:
        if not _fallback_allowed(server):
            # ranije je ovo bacalo izuzetak (HTTP 500) -- sada uredan odgovor sa razlogom
            return {"ok": False, "error": f"SSH: {e}", "via": "ssh"}
        logger.warning(f"SSH konekcija neuspesna za {server.get('name')}, fallback na WinRM: {e}")
        r = await _winrm().test_connection(server)
        r["via"] = "fallback"
        r["sshError"] = str(e)
        if not r.get("ok"):
            r["error"] = f"SSH: {e} | WinRM fallback: {r.get('error') or 'neuspesno'}"
        return r


async def list_processes(server: dict, limit: int = 50) -> list[dict]:
    if server.get("os_type") in ("proxmox", "esxi"):
        raise RuntimeError(_UNSUPPORTED_MSG)

    if _method(server) == "winrm" and server.get("os_type") in _WIN_TYPES:
        return await _winrm().list_processes(server, limit)
    try:
        return await ssh.list_processes(server, limit)
    except SSHConnectionError as e:
        if not _fallback_allowed(server):
            raise
        logger.warning(f"SSH konekcija neuspesna za {server.get('name')}, fallback na WinRM: {e}")
        try:
            return await _winrm().list_processes(server, limit)
        except Exception as e2:
            raise SSHConnectionError(f"SSH: {e} | WinRM fallback: {e2}") from e2
