# app/services/patching.py
# PATCHING_V1 (2.12.2026): rucni patching servera -- provera (dry-run), izbor paketa,
# primena sa zivim izlazom, odobrenje superadmina po serveru, dijagnoza, "treba restart".
# Primena se pokrece ODVOJENO od SSH konekcije (Linux: systemd-run/setsid, Windows:
# scheduled task pod SYSTEM-om) i prati se citanjem log fajla -- pad konekcije ili
# restart aplikacije ne prekidaju azuriranje, a praćenje se nastavlja.
# Logika za Linux preuzeta i prilagodjena iz InfraLoom-a (MIT) -- vidi patch_os.py.
import asyncio
import base64
import codecs
import logging
import random
import re
import shlex
import string
import time

from app.database import fetch, fetchrow, execute
from app.services import patch_os as P
from app.services.bgtasks import create_bg_task
from app.services.crypto import decrypt
from app.services.ws_manager import ws_manager

logger = logging.getLogger(__name__)

ACTIVE = ("checking", "running")
PATCHABLE_OS = ("linux", "windows", "hyperv")
POLL_SEC = 3
MAX_POLL_FAILURES = 100          # ~5 min bez kontakta (3 s pauza + timeout-i)
MAX_RUN_SEC = {"linux": 2 * 3600, "windows": 4 * 3600}
LOCK_WAIT_SEC = 600
OUTPUT_CAP = 200_000
MARK = "@@SM@@"
_following: set[str] = set()


# ── SSH sesija (sinhrono; poziva se kroz executor) ────────────────────────────
class _Remote:
    def __init__(self, server: dict):
        self.server = server
        self.windows = server["os_type"] in ("windows", "hyperv")
        self.client = None
        self.askpass = None

    def _ensure(self):
        from app.services.ssh import _connect
        if self.client is None or not self.client.get_transport() or not self.client.get_transport().is_active():
            self.close()
            self.client = _connect(self.server)
            self.askpass = None

    def close(self):
        if self.client is not None:
            if self.askpass:
                try:
                    self.client.exec_command(f"rm -f {self.askpass}", timeout=10)
                except Exception:
                    pass
            try:
                self.client.close()
            except Exception:
                pass
        self.client = None
        self.askpass = None

    def write(self, path: str, content: str, mode: int = 0o700):
        from app.services.ssh import _write_remote
        self._ensure()
        _write_remote(self.client, path, content, mode)

    def _root_prefix(self) -> str:
        user = self.server.get("ssh_user") or ""
        if user == "root":
            return ""
        pw = self.server.get("_sudo_password")
        if pw:
            if not self.askpass:
                rnd = "".join(random.choices(string.ascii_lowercase, k=10))
                self.askpass = f"/tmp/.sm_pa_{rnd}.sh"
                self.write(self.askpass, f"#!/bin/sh\necho {shlex.quote(pw)}\n", 0o700)
            return f"SUDO_ASKPASS={self.askpass} sudo -A "
        return "sudo -n "

    def run(self, cmd: str, timeout: int = 60, root: bool = False) -> tuple[str, str, int]:
        """Linux: sh komanda (root=True -> kroz sudo). Windows: PowerShell skripta."""
        from app.services.ssh import _exec
        self._ensure()
        if self.windows:
            enc = base64.b64encode(cmd.encode("utf-16-le")).decode()
            full = f"powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand {enc}"
        else:
            full = (self._root_prefix() if root else "") + "sh -c " + shlex.quote(cmd)
        out, err, code = _exec(self.client, full, timeout=timeout, deadline=timeout + 15)
        err = "\n".join(l for l in err.splitlines() if not l.startswith("[sudo]")).strip()
        if root and code != 0 and ("a password is required" in err or "a terminal is required" in err):
            raise RuntimeError("Za patching treba root pristup: SSH korisnik root ili sudo lozinka u formi servera")
        return out, err, code

    def run_ps_file(self, script: str, timeout: int) -> tuple[str, str, int]:
        """Veca PowerShell skripta (Windows) -- kroz fajl, kao _execute_script_windows."""
        from app.services.ssh import _exec
        self._ensure()
        rnd = "".join(random.choices(string.ascii_lowercase, k=8))
        path = f"C:/Windows/Temp/.sm_patch_{rnd}.ps1"
        self.write(path, script, 0o700)
        try:
            return _exec(self.client, f'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{path}"',
                         timeout=timeout, deadline=timeout + 15)
        finally:
            try:
                sftp = self.client.open_sftp()
                sftp.remove(path)
                sftp.close()
            except Exception:
                pass


async def _io(fn, *a, **kw):
    return await asyncio.get_running_loop().run_in_executor(None, lambda: fn(*a, **kw))


# ── odvojeno pokretanje i pracenje ────────────────────────────────────────────
def _paths(rid: str, windows: bool) -> dict:
    if windows:
        base = f"C:/Windows/Temp/sm-patch-{rid}"
        return {"script": base + ".ps1", "log": base + ".log", "rc": base + ".rc",
                "task": f"SM-Patch-{rid}", "wlog": base.replace("/", "\\") + ".log",
                "wrc": base.replace("/", "\\") + ".rc", "wscript": base.replace("/", "\\") + ".ps1"}
    base = f"/var/tmp/sm-patch-{rid}"
    return {"script": base + ".sh", "log": base + ".log", "rc": base + ".rc", "unit": f"sm-patch-{rid}"}


def _start_linux(rem: _Remote, rid: str, command: str):
    p = _paths(rid, False)
    rem.write(p["script"], f"#!/bin/sh\n# Server Manager patch run {rid}\n( {command}\n) > {p['log']} 2>&1 < /dev/null\necho $? > {p['rc']}\n", 0o700)
    start = "; ".join([
        f"rm -f {p['log']} {p['rc']}",
        f"if command -v systemd-run >/dev/null 2>&1 && [ -d /run/systemd/system ] && "
        f"systemd-run --unit={p['unit']} --collect --quiet /bin/sh {p['script']}; then echo STARTED:systemd",
        f"else setsid /bin/sh {p['script']} >/dev/null 2>&1 < /dev/null & echo STARTED:setsid; fi",
    ])
    out, err, _ = rem.run(start, timeout=60, root=True)
    if "STARTED:" not in out:
        raise RuntimeError(f"Azuriranje nije moglo da se pokrene na serveru: {(err or out or 'bez izlaza').strip()[:200]}")
    return out.split("STARTED:")[1].split()[0]


def _start_windows(rem: _Remote, rid: str, ids: list[str] | None):
    p = _paths(rid, True)
    rem.write(p["script"], P.windows_apply_script(rid, ids, p["wlog"], p["wrc"]), 0o700)
    ps = f"""
$ErrorActionPreference = 'Stop'
Remove-Item -Force -ErrorAction SilentlyContinue '{p['wlog']}','{p['wrc']}'
$a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{p['wscript']}"'
$st = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 6)
Register-ScheduledTask -TaskName '{p['task']}' -Action $a -Settings $st -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
Start-ScheduledTask -TaskName '{p['task']}'
Write-Output 'STARTED:task'
"""
    out, err, _ = rem.run(ps, timeout=90)
    if "STARTED:" not in out:
        raise RuntimeError(f"Zakazani zadatak nije mogao da se pokrene: {(err or out or 'bez izlaza').strip()[:300]}")
    return "task"


def _poll_cmd(rid: str, windows: bool, offset: int) -> str:
    p = _paths(rid, windows)
    if windows:
        return f"""
$d = if (Test-Path '{p['wrc']}') {{ 'done' }} else {{ 'running' }}
$s = ''
if (Test-Path '{p['wlog']}') {{
  $fs = [IO.File]::Open('{p['wlog']}', 'Open', 'Read', 'ReadWrite')
  [void]$fs.Seek({offset}, 'Begin'); $buf = New-Object byte[] 262144; $n = $fs.Read($buf, 0, $buf.Length); $fs.Close()
  $s = [Convert]::ToBase64String($buf, 0, $n)
}}
$rc = if (Test-Path '{p['wrc']}') {{ (Get-Content '{p['wrc']}' -Raw).Trim() }} else {{ '' }}
Write-Output $s
Write-Output "{MARK} $d $rc"
"""
    return (f'D=$([ -f {p["rc"]} ] && echo done || echo running); '
            f'tail -c +{offset + 1} {p["log"]} 2>/dev/null | head -c 262144 | base64 -w0; '
            f'printf "\\n{MARK} %s %s\\n" "$D" "$(cat {p["rc"]} 2>/dev/null)"')


def _parse_poll(out: str):
    i = out.rfind(MARK)
    if i < 0:
        return None
    tail = out[i + len(MARK):].split()
    state = tail[0] if tail else "running"
    rc = int(tail[1]) if len(tail) > 1 and tail[1].lstrip("-").isdigit() else None
    data = "".join(out[:i].split())
    try:
        raw = base64.b64decode(data) if data else b""
    except Exception:
        return None
    return {"bytes": raw, "done": state == "done", "rc": rc}


def _cleanup(rem: _Remote, rid: str, keep_log: bool):
    p = _paths(rid, rem.windows)
    try:
        if rem.windows:
            files = f"'{p['wscript']}','{p['wrc']}'" + ("" if keep_log else f",'{p['wlog']}'")
            rem.run(f"Unregister-ScheduledTask -TaskName '{p['task']}' -Confirm:$false -ErrorAction SilentlyContinue; "
                    f"Remove-Item -Force -ErrorAction SilentlyContinue {files}", timeout=60)
        else:
            files = f"{p['script']} {p['rc']}" + ("" if keep_log else f" {p['log']}")
            rem.run(f"rm -f {files}", timeout=30, root=True)
    except Exception as e:
        logger.warning(f"patch {rid}: ciscenje nije uspelo: {e}")


# ── baza + WS ─────────────────────────────────────────────────────────────────
_SUMMARY_LIST = ["id", "tenant_id", "server_id", "os_family", "status", "packages", "selected", "held_back",
                 "pause_updaters", "reboot_required", "reboot_packages", "error", "failure_reason", "blockers",
                 "checked_by_name", "requested_by_name", "approved_by_name",
                 "created_at", "check_done_at", "requested_at", "started_at", "completed_at",
                 "auto_reboot", "reboot_status", "reboot_requested_by_name", "reboot_approved_by_name",
                 "reboot_started_at", "reboot_done_at", "reboot_error", "reboot_downtime_sec"]
_SUMMARY_COLS = ", ".join(_SUMMARY_LIST)


def summary_cols(alias: str) -> str:
    return ", ".join(f"{alias}.{c}" for c in _SUMMARY_LIST)


def _jsonable(row) -> dict:
    d = dict(row)
    for k, v in list(d.items()):
        if hasattr(v, "isoformat"):
            d[k] = v.isoformat()
        elif k in ("id", "tenant_id", "server_id") and v is not None:
            d[k] = str(v)
    return d


async def get_run_summary(rid: str) -> dict | None:
    row = await fetchrow(f"SELECT {_SUMMARY_COLS} FROM patch_runs WHERE id=$1", rid)
    return _jsonable(row) if row else None


async def _update(rid: str, **fields):
    if fields:
        cols = list(fields)
        sets = ", ".join(f"{c}=${i + 2}" for i, c in enumerate(cols))
        vals = [fields[c] for c in cols]   # jsonb codec (database.py) sam radi json.dumps
        await execute(f"UPDATE patch_runs SET {sets} WHERE id=$1", rid, *vals)
    s = await get_run_summary(rid)
    if s:
        await ws_manager.broadcast("patch_run", s, tenant_id=s["tenant_id"])
    return s


async def load_server(server_id: str) -> dict:
    row = await fetchrow(
        """SELECT s.*, sk.private_key_enc, sk.key_file_path
           FROM servers s LEFT JOIN ssh_keys sk ON sk.id=s.ssh_key_id
           WHERE s.id=$1 AND s.active=true""", server_id)
    if not row:
        raise RuntimeError("Server vise ne postoji")
    srv = dict(row)
    if srv.get("private_key_enc"): srv["_private_key"] = decrypt(srv["private_key_enc"])
    if srv.get("ssh_password"):    srv["_ssh_password"] = decrypt(srv["ssh_password"])
    if srv.get("sudo_password"):   srv["_sudo_password"] = decrypt(srv["sudo_password"])
    return srv


async def _audit(action: str, run: dict, srv_name: str, success=True, by: str = "checked", **details):
    """by: 'checked' (ko je pokrenuo proveru) ili 'approved' (ko je pokrenuo/odobrio primenu)."""
    from app.services.audit import log_event
    uid = run.get(f"{by}_by")
    try:
        await log_event(action, user_id=str(uid) if uid else None, username=run.get(f"{by}_by_name"),
                        tenant_id=str(run["tenant_id"]), resource_type="server",
                        resource_id=str(run["server_id"]), success=success,
                        details={"name": srv_name, "runId": str(run["id"]), **details})
    except Exception as e:
        logger.warning(f"patch audit {action}: {e}")


class _Out:
    """Izlaz primene: salje se uzivo (WS) i povremeno upisuje u bazu."""
    def __init__(self, rid: str, tenant_id: str, server_id: str, initial: str = ""):
        self.rid, self.tid, self.sid = rid, tenant_id, server_id
        self.text = initial
        self.dec = codecs.getincrementaldecoder("utf-8")(errors="replace")
        self.dirty = False

    async def emit(self, chunk: str):
        if not chunk:
            return
        self.text = (self.text + chunk)[-OUTPUT_CAP:]
        self.dirty = True
        await ws_manager.broadcast("patch_output", {"runId": self.rid, "serverId": self.sid, "chunk": chunk},
                                   tenant_id=self.tid)

    async def emit_bytes(self, b: bytes):
        await self.emit(self.dec.decode(b))

    async def flush(self):
        if self.dirty:
            await execute("UPDATE patch_runs SET apply_output=$2 WHERE id=$1", self.rid, self.text)
            self.dirty = False


# ── provera ───────────────────────────────────────────────────────────────────
async def run_check(rid: str):
    run = dict(await fetchrow("SELECT * FROM patch_runs WHERE id=$1", rid))
    rem = None
    srv_name = "?"
    try:
        srv = await load_server(str(run["server_id"]))
        srv_name = srv["name"]
        rem = _Remote(srv)
        if rem.windows:
            family = "windows"
            out, err, _ = await _io(rem.run_ps_file, P.CHECK_WINDOWS, 900)
            if "___SEARCH_FAILED___" in out:
                msg = out.split("___SEARCH_FAILED___", 1)[1].strip().splitlines()[0][:300]
                raise RuntimeError(f"Pretraga Windows Update-a nije uspela: {msg}")
            seen = P.parse_inspect(out)
        else:
            out, _, _ = await _io(rem.run, P.DETECT_LINUX, 30)
            family = out.strip().splitlines()[-1] if out.strip() else "unknown"
            if family not in P.CHECK:
                raise RuntimeError("Nepodrzan OS (podrzani: Debian/Ubuntu, RHEL/Fedora, Alpine, Windows)")
            out, err, _ = await _io(rem.run, P.CHECK[family], 600, True)
            out = out + (("\n" + err) if err else "")
            seen = None
            if family in P.INSPECT:
                try:
                    seen = P.parse_inspect((await _io(rem.run, P.INSPECT[family], 60, True))[0])
                except Exception:
                    seen = None
        pkgs, held = P.PARSERS[family](out)
        status = "available" if pkgs else "up_to_date"
        fields = dict(os_family=family, status=status, packages=pkgs, held_back=held,
                      check_output=out[-20000:], check_done_at=_now())
        if not pkgs and family != "windows" and "E: " in out and not re.search(r"^Inst", out, re.M):
            why = P.diagnose(out)
            fields.update(status="check_failed", error=(why or {}).get("title") or "Provera nije uspela (vidi izlaz)",
                          failure_reason=why)
        if seen and seen["complete"]:
            fields["reboot_required"] = seen["reboot"]
            fields["reboot_packages"] = seen["rebootPackages"]
            fields["blockers"] = {"locks": seen["locks"], "updaters": seen["updaters"]}
        await _update(rid, **fields)
        await _audit("patch.check", run, srv_name, success=fields["status"] != "check_failed",
                     count=len(pkgs), security=sum(1 for p in pkgs if p.get("security")))
    except Exception as e:
        why = P.diagnose(str(e))
        await _update(rid, status="check_failed", error=str(e)[:500], failure_reason=why, check_done_at=_now())
        await _audit("patch.check", run, srv_name, success=False, error=str(e)[:300])
    finally:
        if rem:
            await _io(rem.close)


# ── primena ───────────────────────────────────────────────────────────────────
async def _wait_locks(rem: _Remote, out: _Out):
    t0 = time.time()
    announced = False
    while True:
        seen = P.parse_inspect((await _io(rem.run, P.INSPECT["debian"], 60, True))[0])
        if not seen["locks"]:
            if announced:
                await out.emit("[ServerManager] drugi package manager je zavrsio -- nastavljam\n")
            return
        who = ", ".join(f"{l['name']} (PID {l['pid']})" for l in seen["locks"])
        if not announced:
            await out.emit(f"[ServerManager] {who} upravo koristi package manager -- cekam da zavrsi "
                           f"(do {LOCK_WAIT_SEC // 60} min). apt/dpkg se nikad ne ubija.\n")
            announced = True
        if time.time() - t0 > LOCK_WAIT_SEC:
            e = RuntimeError(f"{who} i dalje drzi package manager posle {LOCK_WAIT_SEC // 60} minuta")
            e.diagnosis = {"code": "lock", "title": "Drugi package manager nije zavrsio", "detail": who,
                           "hint": "Sacekaj da zavrsi (ili proveri zasto je zaglavljen) i pokreni ponovo. apt/dpkg se nikad ne ubija."}
            raise e
        await asyncio.sleep(10)


async def _follow(rid: str, rem: _Remote, out: _Out, platform: str) -> int:
    offset = 0
    failures = 0
    t0 = time.time()
    while True:
        reply = None
        try:
            o, _, _ = await _io(rem.run, _poll_cmd(rid, rem.windows, offset), 90)
            reply = _parse_poll(o)
            if reply is None:
                raise RuntimeError("neispravan odgovor")
            failures = 0
        except Exception as e:
            failures += 1
            await _io(rem.close)
            if failures == 1:
                await out.emit(f"\n[ServerManager] veza sa serverom prekinuta ({str(e)[:120]}) -- azuriranje nastavlja na serveru, ponovo se povezujem...\n")
            if failures > MAX_POLL_FAILURES:
                err = RuntimeError(f"Izgubljena veza sa serverom tokom azuriranja ({e})")
                p = _paths(rid, rem.windows)
                err.diagnosis = {"code": "lost", "title": "Izgubljena veza sa serverom tokom azuriranja", "detail": str(e)[:200],
                                 "hint": f"Azuriranje radi na serveru samostalno; log: {p['log']}. Ne pokreci novo dok se ovo ne zavrsi."}
                raise err
        if reply is not None:
            if reply["bytes"]:
                offset += len(reply["bytes"])
                await out.emit_bytes(reply["bytes"])
                await out.flush()
            if failures == 0 and reply["done"] and not reply["bytes"]:
                code = None
                for m in reversed(list(re.finditer(r"___EXIT_(\d+)___", out.text))):
                    code = int(m.group(1))
                    break
                return code if code is not None else (reply["rc"] if reply["rc"] is not None else -1)
            if reply["bytes"]:
                continue
        if time.time() - t0 > MAX_RUN_SEC[platform]:
            err = RuntimeError("Azuriranje i dalje traje posle maksimalnog vremena")
            err.diagnosis = {"code": "timeout", "title": "Azuriranje traje predugo", "detail": None,
                             "hint": "Mozda i dalje radi na serveru -- proveri pre novog pokretanja."}
            raise err
        await asyncio.sleep(POLL_SEC)


def _close_quiet(rem):
    """GRACEFUL_CANCEL_V1: zatvaranje SSH-a iz otkazanog zadatka (bez await-a i bez baze)."""
    try:
        if rem:
            rem.close()
    except Exception:
        pass


async def _set_mute(server_id: str, minutes: int):
    await execute("UPDATE servers SET patch_mute_until = NOW() + make_interval(mins => $2) WHERE id=$1",
                  server_id, minutes)


async def run_apply(rid: str, resume: bool = False):
    if rid in _following:
        return
    _following.add(rid)
    run = dict(await fetchrow("SELECT * FROM patch_runs WHERE id=$1", rid))
    sid, tid = str(run["server_id"]), str(run["tenant_id"])
    out = _Out(rid, tid, sid)
    rem = None
    srv_name = "?"
    paused: list[str] = list(run.get("paused_units") or []) if resume else []
    status, code, why, err_text = "failed", None, None, None
    cancelled = False   # GRACEFUL_CANCEL_V1
    try:
        srv = await load_server(sid)
        srv_name = srv["name"]
        rem = _Remote(srv)
        await _set_mute(sid, 180)
        platform = "windows" if rem.windows else "linux"
        family = run["os_family"]
        selected = run.get("selected")
        if not resume:
            if family == "debian":
                await _wait_locks(rem, out)
                if run["pause_updaters"]:
                    seen = P.parse_inspect((await _io(rem.run, P.INSPECT["debian"], 60, True))[0])
                    if seen["updaters"]:
                        o, e, c = await _io(rem.run, P.units_command("stop", seen["updaters"]), 60, True)
                        paused = seen["updaters"]
                        await _update(rid, paused_units=paused)
                        await out.emit(f"[ServerManager] pauzirano za ovo azuriranje: {', '.join(paused)} (vracaju se posle)\n"
                                       if c == 0 else f"[ServerManager] UPOZORENJE: pauziranje {', '.join(paused)} vratilo gresku ({c}) -- nastavljam\n")
                    else:
                        await out.emit("[ServerManager] nema aktivnih automatskih updatera -- nema sta da se pauzira\n")
            if rem.windows:
                mode = await _io(_start_windows, rem, rid, selected)
            else:
                mode = await _io(_start_linux, rem, rid, P.apply_command(family, selected))
            await _update(rid, remote={"platform": platform, "mode": mode})
            await out.emit(f"[ServerManager] azuriranje pokrenuto na serveru ({mode}) -- pratim izlaz\n")
            await out.flush()
        else:
            await out.emit("[ServerManager] nastavljam pracenje posle restarta aplikacije\n")
        code = await _follow(rid, rem, out, platform)
        status = "completed" if code == 0 else "failed"
        if status == "failed":
            why = P.diagnose(out.text)
            if code == 2 and rem.windows and not why:
                why = {"code": "partial", "title": "Neka azuriranja nisu instalirana", "detail": None,
                       "hint": "Vidi ResultCode/HResult po azuriranju u konzoli; pokreni proveru ponovo."}
            err_text = (why or {}).get("title") or f"Azuriranje je izaslo sa kodom {code}"
    except asyncio.CancelledError:
        cancelled = True
        raise
    except Exception as e:
        why = getattr(e, "diagnosis", None) or P.diagnose(f"{out.text}\n{e}")
        err_text = str(e)[:500]
        await out.emit(f"\n[ServerManager] GRESKA: {e}\n")
    finally:
        if cancelled:   # gasenje aplikacije: azuriranje radi dalje na serveru, recover() nastavlja pracenje
            _close_quiet(rem)
            _following.discard(rid)
            raise asyncio.CancelledError()
        reboot = None
        if rem:
            if paused:
                try:
                    _, e2, c2 = await _io(rem.run, P.units_command("start", paused), 60, True)
                    if c2:
                        raise RuntimeError(e2 or f"exit {c2}")
                    await out.emit(f"\n[ServerManager] ponovo pokrenuto: {', '.join(paused)}\n")
                except Exception as e:
                    await out.emit(f"\n[ServerManager] UPOZORENJE: {', '.join(paused)} nije ponovo pokrenuto ({e}). "
                                   f"Na serveru: systemctl start {' '.join(paused)}\n")
            if status == "completed" or code is not None:
                try:
                    if rem.windows:
                        o, _, _ = await _io(rem.run, (
                            "$p = (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired')"
                            " -or (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending');"
                            " Write-Output ('REBOOT:' + $(if ($p) { 'yes' } else { 'no' })); Write-Output 'INSPECT_DONE'"), 60)
                        reboot = P.parse_inspect(o)
                        if "REBOOT_REQUIRED" in out.text:
                            reboot["reboot"] = True
                    elif run["os_family"] in P.INSPECT:
                        reboot = P.parse_inspect((await _io(rem.run, P.INSPECT[run["os_family"]], 60, True))[0])
                except Exception:
                    reboot = None
            if code is not None:
                await _io(_cleanup, rem, rid, status != "completed")
            await _io(rem.close)
        await out.flush()
        fields = dict(status=status, completed_at=_now(), error=err_text if status == "failed" else None,
                      failure_reason=why if status == "failed" else None, apply_output=out.text)
        if reboot and reboot.get("complete") and reboot.get("reboot") is not None:
            fields["reboot_required"] = reboot["reboot"]
            fields["reboot_packages"] = reboot["rebootPackages"]
        await _update(rid, **fields)
        try:
            await _set_mute(sid, 10)   # kratak period posle (servisi se podizu)
        except Exception:
            pass
        final = dict(await fetchrow("SELECT * FROM patch_runs WHERE id=$1", rid))
        await _audit("patch.completed" if status == "completed" else "patch.failed",
                     final, srv_name, success=status == "completed", by="approved",
                     error=err_text, rebootRequired=fields.get("reboot_required"))
        _following.discard(rid)
        # PATCHING_REBOOT_V1: automatski restart (izabran pri primeni, odobren zajedno sa njom)
        if status == "completed" and final.get("auto_reboot") and final.get("reboot_required"):
            await execute("UPDATE patch_runs SET reboot_approved_by_name=approved_by_name, "
                          "reboot_requested_by_name=COALESCE(requested_by_name, approved_by_name) WHERE id=$1", rid)
            create_bg_task(run_reboot(rid))


def _now():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc)


# ── restart servera posle primene (PATCHING_REBOOT_V1) ────────────────────────
# Povratak se proverava preko SSH-a i boot ID-a: server je "vracen" tek kad se
# javi sa DRUGIM boot ID-om (ne oslanja se na to da smo uhvatili trenutak pada).
BOOT_ID_LINUX = "cat /proc/sys/kernel/random/boot_id"
BOOT_ID_WINDOWS = "(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')"
REBOOT_LINUX = ('setsid sh -c "sleep 2; systemctl reboot || /sbin/reboot" >/dev/null 2>&1 < /dev/null & '
                'echo RESTART_INITIATED')
REBOOT_WINDOWS = ("shutdown.exe /r /t 10 /f /d p:2:17 /c 'Server Manager: restart posle azuriranja'; "
                  "if ($LASTEXITCODE -eq 0) { Write-Output 'RESTART_INITIATED' } "
                  "else { Write-Output \"shutdown exit $LASTEXITCODE\" }")
WIN_REBOOT_PENDING = (
    "$p = (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired')"
    " -or (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending');"
    " Write-Output ('REBOOT:' + $(if ($p) { 'yes' } else { 'no' })); Write-Output 'INSPECT_DONE'")
REBOOT_TIMEOUT_SEC = {"linux": 15 * 60, "windows": 45 * 60}   # Windows zna dugo da primenjuje azuriranja pri restartu
REBOOT_POLL_SEC = 10
_rebooting: set[str] = set()


def _boot_id(rem: _Remote) -> str:
    out, _, code = rem.run(BOOT_ID_WINDOWS if rem.windows else BOOT_ID_LINUX, 30)
    lines = (out or "").strip().splitlines()
    bid = lines[-1].strip() if lines else ""
    if code != 0 or not bid:
        raise RuntimeError("boot ID nije procitan")
    return bid


async def _inspect_reboot(rem: _Remote, family: str | None) -> dict | None:
    try:
        if rem.windows:
            return P.parse_inspect((await _io(rem.run, WIN_REBOOT_PENDING, 60))[0])
        if family in P.INSPECT:
            return P.parse_inspect((await _io(rem.run, P.INSPECT[family], 60, True))[0])
    except Exception:
        return None
    return None


async def run_reboot(rid: str, resume: bool = False):
    if rid in _rebooting:
        return
    _rebooting.add(rid)
    run = dict(await fetchrow("SELECT * FROM patch_runs WHERE id=$1", rid))
    sid, tid = str(run["server_id"]), str(run["tenant_id"])
    out = _Out(rid, tid, sid, run.get("apply_output") or "")
    srv_name = "?"
    rem = None
    t_start = time.time()
    cancelled = False   # GRACEFUL_CANCEL_V1
    try:
        srv = await load_server(sid)
        srv_name = srv["name"]
        platform = "windows" if srv["os_type"] in ("windows", "hyperv") else "linux"
        await _set_mute(sid, REBOOT_TIMEOUT_SEC[platform] // 60 + 15)
        if not resume:
            await _update(rid, reboot_status="rebooting", reboot_started_at=_now(), reboot_error=None,
                          reboot_done_at=None, reboot_downtime_sec=None)
            rem = _Remote(srv)
            before = await _io(_boot_id, rem)
            await execute("UPDATE patch_runs SET reboot_boot_id=$2 WHERE id=$1", rid, before)
            o, e, _ = await _io(rem.run, REBOOT_WINDOWS if rem.windows else REBOOT_LINUX, 60, True)
            if "RESTART_INITIATED" not in o:
                raise RuntimeError(f"Server nije prihvatio komandu za restart: {(e or o or 'bez izlaza').strip()[:200]}")
            await _io(rem.close)
            rem = None
            await out.emit(f"\n[ServerManager] restart pokrenut ({srv_name}) -- cekam da se server vrati (SSH)...\n")
            await out.flush()
            await _audit("patch.reboot_started", run, srv_name, by="approved")
        else:
            before = run.get("reboot_boot_id")
            if run.get("reboot_started_at"):
                t_start = run["reboot_started_at"].timestamp()
            await out.emit("\n[ServerManager] nastavljam cekanje na povratak servera (restart aplikacije)\n")
        seen_down = False
        while True:
            await asyncio.sleep(REBOOT_POLL_SEC)
            probe = _Remote(srv)
            try:
                now_id = await _io(_boot_id, probe)
            except Exception:
                now_id = None
            finally:
                await _io(probe.close)
            if now_id is None and not seen_down:
                seen_down = True
                await out.emit(f"[ServerManager] server je nedostupan ({int(time.time() - t_start)} s)\n")
            elif now_id is not None and now_id != before:
                down = int(time.time() - t_start)
                await out.emit(f"[ServerManager] server se vratio posle {down} s (novi boot)\n")
                rem = _Remote(srv)
                reboot = await _inspect_reboot(rem, run.get("os_family"))
                fields = dict(reboot_status="done", reboot_done_at=_now(), reboot_downtime_sec=down)
                if reboot and reboot.get("complete") and reboot.get("reboot") is not None:
                    fields["reboot_required"] = reboot["reboot"]
                    fields["reboot_packages"] = reboot["rebootPackages"]
                    if reboot["reboot"]:
                        await out.emit("[ServerManager] server i dalje prijavljuje da treba restart\n")
                await out.flush()
                await _update(rid, **fields)
                await _audit("patch.reboot_done", run, srv_name, by="approved", downtimeSec=down)
                break
            if time.time() - t_start > REBOOT_TIMEOUT_SEC[platform]:
                raise RuntimeError(f"Server se nije vratio za {REBOOT_TIMEOUT_SEC[platform] // 60} minuta"
                                   + ("" if seen_down else " (nije ni pao -- restart mozda nije krenuo)"))
    except asyncio.CancelledError:
        cancelled = True
        raise
    except Exception as e:
        await out.emit(f"[ServerManager] GRESKA pri restartu: {e}\n")
        await out.flush()
        await _update(rid, reboot_status="failed", reboot_error=str(e)[:500], reboot_done_at=_now())
        await _audit("patch.reboot_failed", run, srv_name, success=False, by="approved", error=str(e)[:300])
    finally:
        if cancelled:   # gasenje aplikacije: recover() nastavlja cekanje na povratak servera
            _close_quiet(rem)
            _rebooting.discard(rid)
            raise asyncio.CancelledError()
        if rem:
            await _io(rem.close)
        try:
            await _set_mute(sid, 5)
        except Exception:
            pass
        _rebooting.discard(rid)


# ── posle restarta aplikacije ─────────────────────────────────────────────────
async def recover():
    try:
        await execute("""UPDATE patch_runs SET status='check_failed', check_done_at=NOW(),
                           error='Provera prekinuta restartom aplikacije -- pokreni ponovo'
                         WHERE status='checking'""")
        for r in await fetch("SELECT id FROM patch_runs WHERE reboot_status='rebooting' AND reboot_boot_id IS NOT NULL"):
            create_bg_task(run_reboot(str(r["id"]), resume=True))
        await execute("""UPDATE patch_runs SET reboot_status='failed', reboot_done_at=NOW(),
                           reboot_error='Aplikacija je restartovana pre slanja komande za restart'
                         WHERE reboot_status='rebooting' AND reboot_boot_id IS NULL""")
        rows = await fetch("SELECT id, remote FROM patch_runs WHERE status='running'")
        for r in rows:
            if r["remote"]:
                create_bg_task(run_apply(str(r["id"]), resume=True))
            else:
                await execute("""UPDATE patch_runs SET status='failed', completed_at=NOW(),
                                   error='Aplikacija je restartovana pre pokretanja azuriranja na serveru'
                                 WHERE id=$1""", r["id"])
    except Exception as e:
        logger.error(f"patch recover: {e}")
