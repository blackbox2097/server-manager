# app/services/ssh.py
import asyncio
import io
import random
import shlex
from app.services import exec_registry
import string
import time
import logging
from typing import Any

import paramiko
import re
from cryptography.hazmat.primitives.asymmetric import ed25519
from cryptography.hazmat.primitives import serialization
from app.config import get_settings

logger = logging.getLogger(__name__)


class SSHConnectionError(Exception):
    """Konekcija (handshake/auth/mreza) nije uspela -- za razliku od greske
    u samoj komandi/skripti koja se izvrsava posle uspesne konekcije.
    Koristi se za auto-fallback SSH -> WinRM."""
    pass


def _connect(server: dict) -> paramiko.SSHClient:
    cfg      = get_settings()
    auth     = server.get("ssh_auth_type") or "key"
    client   = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())

    kw: dict[str, Any] = {
        "hostname":       str(server["ip_address"]),
        "port":           int(server.get("ssh_port") or 22),
        "username":       server.get("ssh_user"),
        "timeout":        cfg.ssh_connect_timeout_ms / 1000,
        "look_for_keys":  False,
        "allow_agent":    False,
    }

    if auth in ("key", "key_and_password"):
        pk = server.get("_private_key")
        if pk:
            buf = io.StringIO(pk)
            for cls in (paramiko.Ed25519Key, paramiko.RSAKey, paramiko.ECDSAKey):
                try:
                    buf.seek(0)
                    kw["pkey"] = cls.from_private_key(buf)
                    break
                except Exception:
                    continue
        elif server.get("key_file_path"):
            kw["key_filename"] = server["key_file_path"]

    if auth in ("password", "key_and_password"):
        pw = server.get("_ssh_password")
        if pw:
            kw["password"] = pw

    try:
        client.connect(**kw)
    except Exception as e:
        raise SSHConnectionError(str(e)) from e
    return client


def _exec(client: paramiko.SSHClient, cmd: str, timeout: int = 60, on_start=None, deadline=None) -> tuple[str, str, int]:
    # SM-EXEC-DEADLINE-v1: recv_exit_status() nema svoj rok; komanda koja zaglavi na udaljenom
    # hostu (npr. df na mrtvom NFS-u) drzi nit iz pool-a zauvek. deadline=None = staro ponasanje.
    _, out, err = client.exec_command(cmd, timeout=timeout)
    if on_start:
        try:
            on_start()
        except Exception:
            pass
    if deadline is None:
        code = out.channel.recv_exit_status()
    else:
        if not out.channel.status_event.wait(deadline):
            try:
                out.channel.close()
            except Exception:
                pass
            raise TimeoutError(f"Komanda nije vratila exit status u {deadline}s")
        code = out.channel.recv_exit_status()
    return (out.read().decode("utf-8", errors="replace"),
            err.read().decode("utf-8", errors="replace"),
            code)


def _exec_stream(client: paramiko.SSHClient, cmd: str, on_chunk=None, timeout: int = 60, on_start=None) -> tuple[str, str, int]:
    """Kao _exec(), ali cita izlaz inkrementalno (isti polling obrazac kao
    terminal.py) i zove on_chunk(text, stream) cim stigne novi komad, umesto
    da ceka kraj komande i cita sve odjednom preko out.read().
    on_chunk potpis: on_chunk(text: str, stream: str) gde je stream 'stdout'
    ili 'stderr'. Poziva se SINHRONO iz OVOG (worker) thread-a."""
    chan = client.get_transport().open_session(timeout=timeout)
    chan.settimeout(0.5)
    chan.exec_command(cmd)
    if on_start:
        try:
            on_start()
        except Exception:
            pass
    stdout_chunks = []
    stderr_chunks = []
    while True:
        got_data = False
        if chan.recv_ready():
            chunk = chan.recv(4096)
            if chunk:
                text = chunk.decode("utf-8", errors="replace")
                stdout_chunks.append(text)
                if on_chunk:
                    on_chunk(text, "stdout")
                got_data = True
        if chan.recv_stderr_ready():
            chunk = chan.recv_stderr(4096)
            if chunk:
                text = chunk.decode("utf-8", errors="replace")
                stderr_chunks.append(text)
                if on_chunk:
                    on_chunk(text, "stderr")
                got_data = True
        if chan.exit_status_ready() and not chan.recv_ready() and not chan.recv_stderr_ready():
            break
        if not got_data:
            time.sleep(0.05)
    code = chan.recv_exit_status()
    return ("".join(stdout_chunks), "".join(stderr_chunks), code)


def _write_remote(client: paramiko.SSHClient, path: str, content: str, mode: int = 0o700):
    """Piše fajl na remote server kroz SFTP — pouzdanije od exec_command stdin pipe-a."""
    sftp = client.open_sftp()
    try:
        with sftp.open(path, "w") as f:
            f.write(content)
            f.flush()
        sftp.chmod(path, mode)
    finally:
        sftp.close()


# RACK_NIC_V1 (20.11.2026): fizicki NIC-ovi za rack (portovi servera u Zoom prikazu)
def _nic_state(s: str | None) -> str:
    s = (s or "").strip().lower()
    if s == "up":
        return "up"
    if s == "disabled":
        return "disabled"
    if s in ("not present", "notpresent"):
        return "notPresent"
    if s in ("down", "disconnected", "lowerlayerdown", "dormant"):
        return "down"
    return "unknown"


def _parse_nics_linux(sections: dict) -> list[dict]:
    out = []
    for line in sections.get("NICS", []):
        parts = line.split("|")
        if len(parts) < 4 or not parts[0]:
            continue
        try:
            speed = int(parts[2])
        except ValueError:
            speed = None
        out.append({"name": parts[0][:60], "mac": parts[1] or None,
                    "speed": speed if speed and speed > 0 else None, "state": _nic_state(parts[3])})
    return out


def _parse_nics_windows(raw: str | None) -> list[dict] | None:
    if raw is None:
        return None          # stara skripta / WinRM -- ne diraj sacuvane NIC-ove
    if raw == "NONE":
        return []
    out = []
    for part in raw.split(";"):
        bits = part.split("=")
        if len(bits) < 4 or not bits[0].strip():
            continue
        try:
            speed = int(bits[2]) // 1_000_000
        except ValueError:
            speed = None
        out.append({"name": bits[0].strip()[:60], "mac": bits[1].replace("-", ":").lower() or None,
                    "speed": speed if speed and speed > 0 else None, "state": _nic_state(bits[3])})
    return out


async def _get_metrics_linux(server: dict) -> dict:
    def _run():
        client = _connect(server)
        try:
            cmd = "\n".join([
                "set -e",
                'echo "---CPU---"',
                "cpu=$(top -bn2 -d0.5 | grep 'Cpu(s)' | tail -1 | awk '{print $2+$4}' | tr -d '%')",
                'printf "%s\\n" "${cpu:-0}"',
                'echo "---RAM---"',
                "free | awk '/^Mem:/{printf \"%.0f\\n\", ($3/$2)*100}'",
                'SM_T=$(command -v timeout >/dev/null 2>&1 && echo "timeout -k 2 10" || true)',
                'echo "---DISKS---"',
                # Sve realne particije (bez virtuelnih fs kao tmpfs/overlay), format: mount|procenat  [NSRV_DISK_V1: + efivarfs]
                "$SM_T df -l -x tmpfs -x devtmpfs -x squashfs -x overlay -x proc -x sysfs -x cgroup -x cgroup2 -x efivarfs "
                "--output=target,pcent 2>/dev/null | tail -n +2 | awk '{gsub(\"%\",\"\",$NF); print $1\"|\"$NF}'",
                'echo "---UPTIME---"',
                "awk '{print int($1)}' /proc/uptime",
                'echo "---LOAD---"',
                "awk '{print $1,$2,$3}' /proc/loadavg",
                'echo "---NET---"',
                "awk 'NR>2{gsub(\":\",\" \"); if ($1!=\"lo\"){rx+=$2; tx+=$10}} END{print rx\"|\"tx}' /proc/net/dev",
                'echo "---PROCS---"',
                "ps -e --no-headers | wc -l",
                'echo "---OSNAME---"',
                ". /etc/os-release 2>/dev/null && echo \"$PRETTY_NAME\" || uname -sr",
                'echo "---VIRT---"',
                "systemd-detect-virt 2>/dev/null || echo none",
                # RACK_NIC_V1: fizicki NIC-ovi -- ime|mac|brzina(Mb/s)|operstate
                'echo "---NICS---"',
                'for n in /sys/class/net/*; do [ -e "$n/device" ] || continue; '
                'printf "%s|%s|%s|%s\\n" "$(basename $n)" "$(cat $n/address 2>/dev/null)" '
                '"$(cat $n/speed 2>/dev/null)" "$(cat $n/operstate 2>/dev/null)"; done || true',
            ])
            stdout, stderr, code = _exec(client, cmd, deadline=60)
            if code != 0 and stderr and not stdout:
                raise RuntimeError(stderr[:200])

            # Parsiraj izlaz u sekcije po ---MARKER--- oznakama (podrzava vise linija po sekciji)
            sections: dict[str, list[str]] = {}
            current = None
            for raw in stdout.split("\n"):
                line = raw.strip()
                if line.startswith("---") and line.endswith("---") and len(line) > 6:
                    current = line.strip("-")
                    sections[current] = []
                elif current is not None:
                    if line:
                        sections[current].append(line)

            def first(key, default="0"):
                vals = sections.get(key, [])
                return vals[0] if vals else default

            disks = []
            for line in sections.get("DISKS", []):
                if "|" not in line:
                    continue
                name, pct = line.rsplit("|", 1)
                try:
                    disks.append({"name": name, "percent": min(100, max(0, float(pct)))})
                except ValueError:
                    continue
            system_disk = next((d for d in disks if d["name"] == "/"), None)
            disk_percent = system_disk["percent"] if system_disk else max((d["percent"] for d in disks), default=0)

            load = first("LOAD").split()
            net_parts = first("NET").split("|")

            return {
                "cpuPercent":    min(100, max(0, float(first("CPU") or 0))),
                "ramPercent":    min(100, max(0, int(first("RAM") or 0))),
                "diskPercent":   disk_percent,
                "disks":         disks,
                "uptimeSeconds": int(first("UPTIME") or 0),
                "loadAvg1m":     float(load[0]) if load else 0,
                "loadAvg5m":     float(load[1]) if len(load) > 1 else 0,
                "loadAvg15m":    float(load[2]) if len(load) > 2 else 0,
                "netRxBytes":    int(net_parts[0]) if len(net_parts) > 0 and net_parts[0].isdigit() else 0,
                "netTxBytes":    int(net_parts[1]) if len(net_parts) > 1 and net_parts[1].isdigit() else 0,
                "processCount":  int(first("PROCS") or 0),
                "osName":        first("OSNAME") or "Linux",
                "virtType":      first("VIRT", "unknown"),
                "nics":          _parse_nics_linux(sections) if "NICS" in sections else None,
            }
        finally:
            client.close()

    return await asyncio.get_event_loop().run_in_executor(None, _run)


async def _execute_script_linux(server: dict, script_content: str, rid=None, on_chunk=None) -> dict:
    cfg = get_settings()

    def _run():
        start  = time.time()
        client = _connect(server)
        exec_registry.register(rid, client, server=server)
        try:
            rand    = "".join(random.choices(string.ascii_lowercase, k=8))
            ts      = int(time.time() * 1000)
            tmp     = f"/tmp/.sm_{ts}_{rand}.sh"
            pidfile = f"/tmp/.sm_pid_{ts}"
            sudo_pw = server.get("_sudo_password")
            ssh_user = server.get("ssh_user", "")

            wrapped_content = "export DEBIAN_FRONTEND=noninteractive\n" + script_content
            _write_remote(client, tmp, wrapped_content)

            if sudo_pw and ssh_user != "root":
                askpass = f"/tmp/.sm_ask_{ts}.sh"
                wrapper = f"/tmp/.sm_wrap_{ts}.sh"

                _write_remote(client, askpass, f"#!/bin/bash\necho {shlex.quote(sudo_pw)}\n")
                _write_remote(client, wrapper, (
                    f"#!/bin/bash\n"
                    f"echo $$ > {pidfile}\n"
                    f"export SUDO_ASKPASS={askpass}\n"
                    f"sudo -A bash {tmp}\n"
                    f"EC=$?\n"
                    f"rm -f {askpass} {wrapper} {tmp} {pidfile} 2>/dev/null\n"
                    f"exit $EC\n"
                ))
                cmd = f"bash {wrapper}"
            else:
                cmd = f"echo $$ > {pidfile}; bash {tmp}; EC=$?; rm -f {tmp} {pidfile}; exit $EC"

            def _read_pid():
                """Kratak SFTP poll (do ~2s) za pidfile koji skripta upisuje na startu --
                omogucava cancel() da posalje pravi kill signal umesto da samo
                zatvori konekciju (sudo cesto izoluje decu od SIGHUP-a)."""
                for _ in range(20):
                    try:
                        sftp = client.open_sftp()
                        try:
                            with sftp.open(pidfile) as f:
                                pid_str = f.read().decode().strip()
                            if pid_str:
                                exec_registry.set_pid(rid, int(pid_str))
                                return
                        finally:
                            sftp.close()
                    except Exception:
                        pass
                    time.sleep(0.1)

            if on_chunk:
                stdout, stderr, code = _exec_stream(
                    client, cmd, on_chunk,
                    timeout=cfg.ssh_exec_timeout_ms // 1000,
                    on_start=_read_pid,
                )
            else:
                stdout, stderr, code = _exec(
                    client, cmd,
                    timeout=cfg.ssh_exec_timeout_ms // 1000,
                    on_start=_read_pid,
                )
            stderr = "\n".join(
                l for l in stderr.splitlines()
                if not l.startswith("[sudo]")
            ).strip()

            return {"exitCode": code, "stdout": stdout,
                    "stderr": stderr, "durationMs": int((time.time()-start)*1000)}
        except Exception as e:
            if exec_registry.was_cancelled(rid):
                return {"exitCode": -1, "stdout": "",
                        "stderr": "Izvrsavanje otkazano na zahtev korisnika.",
                        "durationMs": int((time.time()-start)*1000),
                        "_status_override": "cancelled"}
            return {"exitCode": -1, "stdout": "",
                    "stderr": f"Greska konekcije: {e}",
                    "durationMs": int((time.time()-start)*1000)}
        finally:
            exec_registry.unregister(rid)
            client.close()

    return await asyncio.get_event_loop().run_in_executor(None, _run)


async def _list_processes_linux(server: dict, limit: int = 50) -> list[dict]:
    # sm_linproc_pct: trenutni CPU % iz dva uzorka /proc (% ukupnog CPU-a, kao Windows grana)
    def _run():
        client = _connect(server)
        try:
            cmd = ("export LC_ALL=C; "
                   "head -1 /proc/stat; cat /proc/[0-9]*/stat 2>/dev/null; echo ===SM===; "
                   "sleep 1; "
                   "head -1 /proc/stat; cat /proc/[0-9]*/stat 2>/dev/null; echo ===SM===; "
                   "grep '^MemTotal:' /proc/meminfo; getconf PAGESIZE 2>/dev/null")
            stdout, stderr, code = _exec(client, cmd, timeout=15)
            if not stdout or "===SM===" not in stdout:
                raise RuntimeError((stderr or "prazan izlaz")[:200])

            parts = stdout.split("===SM===")
            if len(parts) < 3:
                raise RuntimeError("neocekivan izlaz /proc citanja")

            def _parse(block: str):
                total = 0
                procs = {}
                for line in block.strip().split("\n"):
                    if line.startswith("cpu "):
                        vals = line.split()[1:9]
                        total = sum(int(v) for v in vals)
                        continue
                    lp = line.find(" (")
                    rp = line.rfind(")")
                    if lp < 0 or rp < lp:
                        continue
                    try:
                        pid  = int(line[:lp])
                        rest = line[rp + 2:].split()
                        procs[pid] = (line[lp + 2:rp],
                                      int(rest[11]) + int(rest[12]),
                                      int(rest[21]))
                    except (ValueError, IndexError):
                        continue
                return total, procs

            tot1, p1 = _parse(parts[0])
            tot2, p2 = _parse(parts[1])
            mem_kb, page = 0, 4096
            for line in parts[2].strip().split("\n"):
                if line.startswith("MemTotal:"):
                    try: mem_kb = int(line.split()[1])
                    except (ValueError, IndexError): pass
                elif line.strip().isdigit():
                    page = int(line.strip())
            dtot = tot2 - tot1

            out = []
            for pid, (name, t2, rss_pages) in p2.items():
                prev = p1.get(pid)
                d = (t2 - prev[1]) if prev and prev[0] == name else 0
                cpu = round(max(d, 0) * 100.0 / dtot, 1) if dtot > 0 else 0.0
                rss_kb = rss_pages * page // 1024
                mem = round(rss_kb * 100.0 / mem_kb, 1) if mem_kb > 0 else 0.0
                out.append({"pid": pid, "name": name, "cpu": cpu,
                            "mem": mem, "rssKb": rss_kb})
            out.sort(key=lambda p: (p["cpu"], p["rssKb"]), reverse=True)
            return out[:limit]
        finally:
            client.close()

    return await asyncio.get_event_loop().run_in_executor(None, _run)


async def _test_connection_linux(server: dict) -> dict:
    def _run():
        start = time.time()
        client = _connect(server)
        try:
            out, _, _ = _exec(client, "echo sm_ok && hostname", timeout=5)
            ok = out.startswith("sm_ok")
            hn = out.split("\n")[1].strip() if ok and "\n" in out else None
            return {"ok": ok, "hostname": hn,
                    "durationMs": int((time.time()-start)*1000)}
        except Exception as e:
            return {"ok": False, "error": str(e),
                    "durationMs": int((time.time()-start)*1000)}
        finally:
            client.close()

    return await asyncio.get_event_loop().run_in_executor(None, _run)


# WINRM_FB_V1: Windows PowerShell skripte za metrike i procese su zajednicke za
# SSH i WinRM (fallback) -- jedna skripta i jedan parser, da se nacini ne razilaze.
def win_metrics_script() -> str:
    ps_lines = [
        "$ErrorActionPreference='SilentlyContinue'",
        "$cpu=[math]::Round((Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter \"Name='_Total'\").PercentProcessorTime)",
        "$os=Get-CimInstance Win32_OperatingSystem",
        "$ram=[math]::Round((($os.TotalVisibleMemorySize-$os.FreePhysicalMemory)/$os.TotalVisibleMemorySize)*100)",
        "$diskParts=@()",
        "Get-CimInstance Win32_LogicalDisk -Filter \"DriveType=3\" | ForEach-Object {",
        "  if ($_.Size -gt 0) { $p=[math]::Round((($_.Size-$_.FreeSpace)/$_.Size)*100) } else { $p=0 }",
        "  $diskParts += \"$($_.DeviceID)=$p\"",
        "}",
        "$disksStr=($diskParts -join ';'); if (-not $disksStr) { $disksStr='NONE' }",
        "$diskMax=0",
        "foreach ($dp in $diskParts) { $v=[int]($dp.Split('=')[1]); if ($v -gt $diskMax) { $diskMax=$v } }",
        "$up=[int]((Get-Date)-$os.LastBootUpTime).TotalSeconds",
        "$procs=(Get-Process).Count",
        "$netStats=Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface -ErrorAction SilentlyContinue | Where-Object {$_.BytesReceivedPersec -gt 0 -or $_.BytesSentPersec -gt 0}",
        "$rx=($netStats | Measure-Object -Property BytesReceivedPersec -Sum).Sum",
        "$tx=($netStats | Measure-Object -Property BytesSentPersec -Sum).Sum",
        "if (-not $rx) {$rx=0}; if (-not $tx) {$tx=0}",
        "$cs=Get-CimInstance Win32_ComputerSystem",
        "$model=$cs.Model",
        "$mfg=$cs.Manufacturer",
        "Write-Output \"SM_CPU:$cpu|SM_RAM:$ram|SM_DISK:$diskMax|SM_DISKS:$disksStr|SM_UP:$up|SM_PROCS:$procs|SM_RX:$rx|SM_TX:$tx|SM_OS:$($os.Caption)|SM_MODEL:$model|SM_MFG:$mfg\"",
        # RACK_NIC_V1: fizicki adapteri -- ime=mac=brzina(b/s)=status;...
        "$nicParts=@(); Get-NetAdapter -Physical | ForEach-Object { $nicParts += \"$($_.Name)=$($_.MacAddress)=$($_.Speed)=$($_.Status)\" }",
        "$nicsStr=($nicParts -join ';'); if (-not $nicsStr) { $nicsStr='NONE' }",
        "Write-Output \"SM_NICS:$nicsStr\"",
    ]
    return "\r\n".join(ps_lines) + "\r\n"


def parse_win_metrics(stdout: str, stderr: str = "", via: str = "SSH") -> dict:
    if "SM_CPU" not in stdout:
        raise RuntimeError((stderr or "")[:200] or f"Windows metrike neuspesne ({via})")

    def g(k):
        m = re.search(rf"SM_{k}:([^|\r\n]+)", stdout)
        return m.group(1).strip() if m else None

    disks = []
    disks_raw = g("DISKS")
    if disks_raw and disks_raw != "NONE":
        for part in disks_raw.split(";"):
            if "=" not in part:
                continue
            name, pct = part.split("=", 1)
            try:
                disks.append({"name": name, "percent": min(100, max(0, float(pct)))})
            except ValueError:
                continue
    model_str = f"{g('MFG') or ''} {g('MODEL') or ''}".lower()
    if "qemu" in model_str or "kvm" in model_str:
        virt_type = "kvm"
    elif "vmware" in model_str:
        virt_type = "vmware"
    elif "virtual machine" in model_str:
        virt_type = "microsoft"
    elif "virtualbox" in model_str or "innotek" in model_str:
        virt_type = "oracle"
    elif "xen" in model_str:
        virt_type = "xen"
    else:
        virt_type = "none"
    return {
        "cpuPercent": min(100, int(g("CPU") or 0)),
        "ramPercent": min(100, int(g("RAM") or 0)),
        "diskPercent": min(100, int(g("DISK") or 0)),
        "disks": disks,
        "uptimeSeconds": int(g("UP") or 0),
        "loadAvg1m": None, "loadAvg5m": None, "loadAvg15m": None,
        "netRxBytes": int(g("RX") or 0),
        "netTxBytes": int(g("TX") or 0),
        "processCount": int(g("PROCS") or 0),
        "osName": g("OS") or "Windows",
        "virtType": virt_type,
        "nics": _parse_nics_windows(g("NICS")),
    }


async def _get_metrics_windows(server: dict) -> dict:
    """Windows metrike preko SSH (PowerShell skripta se upise kao .ps1 i izvrsi).
    Ista skripta/parser se koristi i za WinRM fallback (winrm.get_metrics)."""
    ps_script = win_metrics_script()

    def _run():
        client = _connect(server)
        try:
            rand = "".join(random.choices(string.ascii_lowercase, k=8))
            ts   = int(time.time() * 1000)
            tmp  = f"C:/Windows/Temp/.sm_{ts}_{rand}.ps1"
            _write_remote(client, tmp, ps_script, mode=0o700)
            cmd = (
                f'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{tmp}"'
            )
            stdout, stderr, code = _exec(client, cmd, timeout=30, deadline=90)
            try:
                sftp = client.open_sftp()
                sftp.remove(tmp)
                sftp.close()
            except Exception:
                pass
            return parse_win_metrics(stdout, stderr, "SSH")
        finally:
            client.close()
    return await asyncio.get_event_loop().run_in_executor(None, _run)


async def get_metrics(server: dict) -> dict:
    """Dispatch po os_type -- Linux, Windows i Hyper-V (host je Windows) idu preko SSH (paramiko)."""
    if server.get("os_type") in ("windows", "hyperv"):
        return await _get_metrics_windows(server)
    return await _get_metrics_linux(server)


async def _execute_script_windows(server: dict, script_content: str, rid=None, on_chunk=None) -> dict:
    """Izvrsava PowerShell skriptu na Windows serveru preko SSH (paramiko).
    Zamena za winrm.execute_script."""
    cfg = get_settings()
    def _run():
        start  = time.time()
        client = _connect(server)
        exec_registry.register(rid, client)
        try:
            rand = "".join(random.choices(string.ascii_lowercase, k=8))
            ts   = int(time.time() * 1000)
            tmp  = f"C:/Windows/Temp/.sm_{ts}_{rand}.ps1"
            _write_remote(client, tmp, script_content, mode=0o700)
            cmd = f'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{tmp}"'
            if on_chunk:
                stdout, stderr, code = _exec_stream(
                    client, cmd, on_chunk, timeout=cfg.ssh_exec_timeout_ms // 1000
                )
            else:
                stdout, stderr, code = _exec(
                    client, cmd, timeout=cfg.ssh_exec_timeout_ms // 1000
                )
            try:
                sftp = client.open_sftp()
                sftp.remove(tmp)
                sftp.close()
            except Exception:
                pass
            return {"exitCode": code, "stdout": stdout,
                    "stderr": stderr, "durationMs": int((time.time()-start)*1000)}
        except Exception as e:
            if exec_registry.was_cancelled(rid):
                return {"exitCode": -1, "stdout": "",
                        "stderr": "Izvrsavanje otkazano na zahtev korisnika.",
                        "durationMs": int((time.time()-start)*1000),
                        "_status_override": "cancelled"}
            return {"exitCode": -1, "stdout": "",
                    "stderr": f"Greska konekcije: {e}",
                    "durationMs": int((time.time()-start)*1000)}
        finally:
            exec_registry.unregister(rid)
            client.close()
    return await asyncio.get_event_loop().run_in_executor(None, _run)


def win_procs_script(limit: int = 50) -> str:
    ps_lines = [
        "$ErrorActionPreference='SilentlyContinue'",
        "$os=Get-CimInstance Win32_OperatingSystem",
        "$totalKB=$os.TotalVisibleMemorySize",
        "# sm_winproc_pct: trenutni CPU % iz dva uzorka (kao Task Manager, % ukupnog CPU-a)",
        "$cores=[Environment]::ProcessorCount",
        "$t1=@{}",
        "foreach($p in Get-Process){ $t1[$p.Id]=$p.TotalProcessorTime.Ticks }",
        "$sw=[Diagnostics.Stopwatch]::StartNew()",
        "Start-Sleep -Milliseconds 1000",
        "$procs=Get-Process",
        "$el=$sw.Elapsed.Ticks",
        "$rows=foreach($p in $procs){",
        "  if($p.Id -eq 0){ continue }",
        "  $a=$t1[$p.Id]; $b=$p.TotalProcessorTime.Ticks; $d=0",
        "  if($null -ne $a -and $null -ne $b){ $d=$b-$a }",
        "  if($d -lt 0){ $d=0 }",
        "  $c=if($el -gt 0 -and $cores -gt 0){[math]::Round(($d/($el*$cores))*100,1)}else{0}",
        "  [pscustomobject]@{P=$p;C=$c}",
        "}",
        f"$rows | Sort-Object @{{e={{$_.C}};Descending=$true}},@{{e={{$_.P.WorkingSet64}};Descending=$true}} | Select-Object -First {int(limit)} | ForEach-Object {{",
        "  $p=$_.P",
        "  $rssKb=[math]::Round($p.WorkingSet64/1KB)",
        "  $memPct=if($totalKB -gt 0){[math]::Round(($rssKb/$totalKB)*100,1)}else{0}",
        "  Write-Output \"$($p.Id)|$($p.ProcessName)|$($_.C)|$memPct|$rssKb\"",
        "}",
    ]
    return "\r\n".join(ps_lines) + "\r\n"


def parse_win_procs(stdout: str, stderr: str = "", code: int = 0) -> list[dict]:
    if code != 0 and stderr and not stdout:
        raise RuntimeError(stderr[:200])
    procs = []
    for line in stdout.strip().split("\n"):
        parts = line.strip().split("|")
        if len(parts) < 5:
            continue
        try:
            procs.append({
                "pid":   int(parts[0]),
                "name":  parts[1],
                "cpu":   float(parts[2]),
                "mem":   float(parts[3]),
                "rssKb": int(parts[4]),
            })
        except ValueError:
            continue
    return procs


async def _list_processes_windows(server: dict, limit: int = 50) -> list[dict]:
    """Lista Windows procesa preko SSH (PowerShell). Ista skripta/parser i za WinRM fallback.
    Koristi .ps1-preko-SFTP izvrsavanje (isti obrazac kao ostale Windows funkcije)
    umesto inline -Command stringa -- izbegava sudar navodnika koji je lomio
    PowerShell parsiranje ("Expressions are only allowed as the first element
    of a pipeline")."""
    ps_script = win_procs_script(limit)

    def _run():
        client = _connect(server)
        try:
            rand = "".join(random.choices(string.ascii_lowercase, k=8))
            ts   = int(time.time() * 1000)
            tmp  = f"C:/Windows/Temp/.sm_{ts}_{rand}.ps1"
            _write_remote(client, tmp, ps_script, mode=0o700)
            cmd = f'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{tmp}"'
            stdout, stderr, code = _exec(client, cmd, timeout=15)
            try:
                sftp = client.open_sftp()
                sftp.remove(tmp)
                sftp.close()
            except Exception:
                pass
            return parse_win_procs(stdout, stderr, code)
        finally:
            client.close()
    return await asyncio.get_event_loop().run_in_executor(None, _run)


async def _test_connection_windows(server: dict) -> dict:
    """Test SSH konekcije ka Windows serveru. Zamena za winrm.test_connection."""
    def _run():
        start = time.time()
        client = _connect(server)
        try:
            out, _, _ = _exec(client, 'powershell -NoProfile -Command "Write-Output sm_ok; hostname"', timeout=10)
            ok = "sm_ok" in out
            hn = None
            if ok:
                lines = [l.strip() for l in out.strip().split("\n") if l.strip()]
                if len(lines) > 1:
                    hn = lines[-1]
            return {"ok": ok, "hostname": hn,
                    "durationMs": int((time.time()-start)*1000)}
        except Exception as e:
            return {"ok": False, "error": str(e),
                    "durationMs": int((time.time()-start)*1000)}
        finally:
            client.close()
    return await asyncio.get_event_loop().run_in_executor(None, _run)


async def list_vms_hyperv(server: dict) -> list[dict]:
    """Lista Hyper-V VM-ova preko SSH (Get-VM cmdlet). IP adresa preko
    Get-VMNetworkAdapter (zahteva Hyper-V Integration Services u gostu,
    isti preduslov kao VMware Tools/QEMU Guest Agent). Velicina diska po
    disku preko Get-VMHardDiskDrive + Get-VHD (konfigurisana/logicka
    velicina, ne fizicka velicina fajla na disku)."""
    ps_lines = [
        "$ErrorActionPreference='SilentlyContinue'",
        "Get-VM | ForEach-Object {",
        "  $vm=$_",
        "  $mem=Get-VMMemory -VM $vm",
        "  $ram=[math]::Round($mem.Startup/1MB)",
        "  $ips=(Get-VMNetworkAdapter -VM $vm | Select-Object -ExpandProperty IPAddresses) -join ','",
        "  if (-not $ips) { $ips='NONE' }",
        "  $diskSizes=@()",
        "  Get-VMHardDiskDrive -VM $vm | ForEach-Object {",
        "    $vhd=Get-VHD -Path $_.Path -ErrorAction SilentlyContinue",
        "    if ($vhd) { $diskSizes += [math]::Round($vhd.Size/1GB) }",
        "  }",
        "  $diskStr=($diskSizes -join ';'); if (-not $diskStr) { $diskStr='NONE' }",
        "  $osName=$null",
        "  try {",
        "    $kvp=Get-CimInstance -Namespace root\\virtualization\\v2 -ClassName Msvm_KvpExchangeComponent -Filter \"SystemName='$($vm.Id)'\" -ErrorAction SilentlyContinue",
        "    foreach ($item in $kvp.GuestIntrinsicExchangeItems) {",
        "      $xml=[xml]$item",
        "      $nameProp=$xml.INSTANCE.PROPERTY | Where-Object { $_.NAME -eq 'Name' -and $_.VALUE -eq 'OSName' }",
        "      if ($nameProp) {",
        "        $dataProp=$xml.INSTANCE.PROPERTY | Where-Object { $_.NAME -eq 'Data' }",
        "        $osName=$dataProp.VALUE",
        "      }",
        "    }",
        "  } catch {}",
        "  if (-not $osName) { $osName='NONE' }",
        "  Write-Output \"$($vm.VMId)|$($vm.Name)|$($vm.State)|$($vm.ProcessorCount)|$ram|$diskStr|$ips|$osName\"",
        "}",
    ]
    ps_script = "\r\n".join(ps_lines) + "\r\n"

    def _run():
        client = _connect(server)
        try:
            rand = "".join(random.choices(string.ascii_lowercase, k=8))
            ts   = int(time.time() * 1000)
            tmp  = f"C:/Windows/Temp/.sm_{ts}_{rand}.ps1"
            _write_remote(client, tmp, ps_script, mode=0o700)
            cmd = f'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{tmp}"'
            stdout, stderr, code = _exec(client, cmd, timeout=45)
            try:
                sftp = client.open_sftp()
                sftp.remove(tmp)
                sftp.close()
            except Exception:
                pass

            state_map = {"running": "running", "off": "stopped", "paused": "paused", "saved": "stopped"}
            vms = []
            for line in stdout.strip().split("\n"):
                parts = line.strip().split("|")
                if len(parts) < 7:
                    continue
                vmid, name, state, cpus, ram_mb, disk_str, ips_str = parts[:7]
                os_name_str = parts[7].strip() if len(parts) > 7 else "NONE"

                disk_sizes = []
                if disk_str.strip() and disk_str.strip() != "NONE":
                    for d in disk_str.strip().split(";"):
                        try:
                            disk_sizes.append(int(float(d)))
                        except ValueError:
                            continue
                disk_gb = sum(disk_sizes) if disk_sizes else None

                ip_address = None
                if ips_str.strip() and ips_str.strip() != "NONE":
                    ip_list = [ip.strip() for ip in ips_str.strip().split(",") if ip.strip()]
                    ipv4s = [ip for ip in ip_list if "." in ip and ":" not in ip]
                    ip_address = (ipv4s[0] if ipv4s else ip_list[0]) if ip_list else None

                try:
                    vms.append({
                        "vmIdOnHost": vmid.strip().strip("{}"),
                        "name": name.strip(),
                        "powerState": state_map.get(state.strip().lower(), "unknown"),
                        "cpuCores": int(cpus.strip()) if cpus.strip().isdigit() else None,
                        "ramMb": int(float(ram_mb.strip())) if ram_mb.strip() else None,
                        "diskGb": disk_gb,
                        "diskSizesGb": disk_sizes or None,
                        "guestOs": os_name_str if os_name_str and os_name_str != "NONE" else None,
                        "ipAddress": ip_address,
                    })
                except ValueError:
                    continue
            return vms
        finally:
            client.close()
    return await asyncio.get_event_loop().run_in_executor(None, _run)


def _fmt_docker_ports(raw: str) -> str:
    """docker ps Ports -> samo objavljeni portovi, bez IPv4/IPv6 duplikata.
    0.0.0.0:8000->8000/tcp i [::]:8000->8000/tcp postaju '8000->8000/tcp';
    vezivanje na konkretnu adresu (127.0.0.1:3000->3000/tcp) ostaje vidljivo;
    neobjavljeni (samo EXPOSE) portovi se izostavljaju."""
    out = []
    for item in (raw or "").split(","):
        item = item.strip()
        if "->" not in item:
            continue
        left, right = item.split("->", 1)
        bind, _, hport = left.rpartition(":")
        if bind in ("", "0.0.0.0", "[::]", "::"):
            entry = f"{hport}->{right}"
        else:
            entry = f"{bind}:{hport}->{right}"
        if entry not in out:
            out.append(entry)
    return ", ".join(out)


async def list_vms_docker(server: dict) -> list[dict]:
    """Lista Docker kontejnera preko SSH (docker ps -a + docker inspect za IP).
    Ako korisnik nije u docker grupi, koristi sudo (askpass sa sudo lozinkom iz
    baze, a ako je nema, sudo -n). Greska se PROPAGIRA -- sync_vms tada
    preskace host i ne brise postojece kontejnere. vm_id_on_host = ime
    kontejnera (ID se menja pri recreate-u). Stack = Compose labela, a ako je
    nema, Swarm labela. IP: sve mreze kontejnera odvojene zarezom; host mreza
    = "host"; docker inspect greska ne obara sync (kontejneri samo bez IP-a)."""
    ps_fmt = ('{{.Names}}|{{.State}}|{{.Status}}|{{.Image}}|'
              '{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.stack.namespace"}}|{{.Ports}}')
    ip_fmt = ('{{.Name}}|{{.HostConfig.NetworkMode}}|'
              '{{range $k,$v := .NetworkSettings.Networks}}{{$v.IPAddress}} {{end}}')
    script = ("docker ps -a --format " + shlex.quote(ps_fmt) + " && echo @@IPS@@ && "
              "{ ids=$(docker ps -aq); if [ -n \"$ids\" ]; then docker inspect --format "
              + shlex.quote(ip_fmt) + " $ids || true; fi; }")
    base = "sh -c " + shlex.quote(script)

    def _map(state: str, status: str) -> str:
        s = state.strip().lower()
        if s == "running":
            return "unhealthy" if "(unhealthy)" in status.lower() else "running"
        return {"exited": "stopped", "created": "stopped", "dead": "stopped",
                "paused": "paused", "restarting": "restarting"}.get(s, "unknown")

    def _run():
        client = _connect(server)
        askpass = None
        try:
            out, err, code = _exec(client, base, timeout=30)
            err = err or ""
            if code != 0 and "permission denied" in err.lower():
                sudo_pw = server.get("_sudo_password")
                if sudo_pw and server.get("ssh_user", "") != "root":
                    rand = "".join(random.choices(string.ascii_lowercase, k=8))
                    askpass = f"/tmp/.sm_ask_{int(time.time() * 1000)}_{rand}.sh"
                    _write_remote(client, askpass, f"#!/bin/bash\necho {shlex.quote(sudo_pw)}\n")
                    cmd = f"SUDO_ASKPASS={askpass} sudo -A {base}; EC=$?; rm -f {askpass}; exit $EC"
                else:
                    cmd = "sudo -n " + base
                out, err, code = _exec(client, cmd, timeout=30)
                err = "\n".join(l for l in (err or "").splitlines() if not l.startswith("[sudo]")).strip()
            if code != 0:
                hint = ""
                if "password is required" in err.lower() and not server.get("_sudo_password"):
                    hint = " -- podesi sudo lozinku za server"
                raise RuntimeError(f"docker ps neuspesan (exit {code}): {err.strip()[:200]}{hint}")
            return out
        finally:
            if askpass:
                try:
                    _exec(client, f"rm -f {askpass}", timeout=10)
                except Exception:
                    pass
            client.close()

    out = await asyncio.get_event_loop().run_in_executor(None, _run)
    ps_part, _, ip_part = out.partition("@@IPS@@")

    ips = {}
    for line in ip_part.splitlines():
        parts = line.split("|")
        if len(parts) < 3:
            continue
        cname = parts[0].strip().lstrip("/")
        addrs = [a for a in parts[2].split() if a]
        if addrs:
            ips[cname] = ", ".join(addrs)
        elif parts[1].strip() == "host":
            ips[cname] = "host"

    vms = []
    for line in ps_part.splitlines():
        parts = line.split("|")
        if len(parts) < 6:
            continue
        name, state, status, image, compose, swarm = [p.strip() for p in parts[:6]]
        ports = _fmt_docker_ports(parts[6] if len(parts) > 6 else "")
        if not name:
            continue
        stack = compose or swarm
        vms.append({
            "vmIdOnHost": name,
            "name": name,
            "powerState": _map(state, status),
            "guestOs": image or None,
            "ipAddress": ips.get(name),
            "ports": ports or None,
            "stackName": stack[:100] if stack else None,
            "vmType": "container",
        })
    return vms


async def execute_script(server: dict, script_content: str, rid=None, on_chunk=None) -> dict:
    """Dispatch po os_type -- izvrsavanje skripti sad uvek preko SSH.
    rid = execution_results.id, opciono -- ako je prosledjen, registruje
    konekciju u exec_registry da bi mogla nasilno da se prekine (hard
    timeout ili rucno otkazivanje).
    on_chunk = opcioni callback(text, stream) za zivi prikaz izlaza dok
    skripta jos radi -- podrzano i za Linux i za Windows (SSH put)."""
    if server.get("os_type") in ("windows", "hyperv"):
        return await _execute_script_windows(server, script_content, rid=rid, on_chunk=on_chunk)
    return await _execute_script_linux(server, script_content, rid=rid, on_chunk=on_chunk)


async def list_processes(server: dict, limit: int = 50) -> list[dict]:
    """Dispatch po os_type -- lista procesa sad uvek preko SSH."""
    if server.get("os_type") in ("windows", "hyperv"):
        return await _list_processes_windows(server, limit)
    return await _list_processes_linux(server, limit)


async def test_connection(server: dict) -> dict:
    """Dispatch po os_type -- test konekcije sad uvek preko SSH."""
    if server.get("os_type") in ("windows", "hyperv"):
        return await _test_connection_windows(server)
    return await _test_connection_linux(server)


def _push_and_verify_key(server: dict, pub_line: str, priv_pem: str, tag: str):
    """Password konekcijom doda javni kljuc u ~/.ssh/authorized_keys, zatim
    OTVORI NOVU konekciju iskljucivo tim kljucem da potvrdi da radi PRE nego
    sto se ista stvar promeni u bazi. Ako verifikacija ne uspe, best-effort
    uklanja upravo dodatu liniju i baca izuzetak -- server ostaje na password
    auth-u, ni baza ni server se ne diraju.

    Pre dodavanja nove linije, uklanja SVAKU raniju liniju sa istim `tag`
    komentarom (npr. ako se generisanje ponovo pokrene na istom serveru) --
    inace se stari auto-generisani kljucevi gomilaju u authorized_keys kao
    beskorisni ostaci posle svakog ponovnog pokretanja."""
    pw_client = _connect(server)
    try:
        setup_cmd = (
            "mkdir -p ~/.ssh && chmod 700 ~/.ssh && "
            "touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && "
            f"(grep -v {shlex.quote(chr(32) + tag)} ~/.ssh/authorized_keys || true) "
            "> ~/.ssh/authorized_keys.sm_tmp && "
            "chmod 600 ~/.ssh/authorized_keys.sm_tmp && "
            "mv ~/.ssh/authorized_keys.sm_tmp ~/.ssh/authorized_keys && "
            f"echo {shlex.quote(pub_line)} >> ~/.ssh/authorized_keys"
        )
        _, err, code = _exec(pw_client, setup_cmd, timeout=15)
        if code != 0:
            raise SSHConnectionError(f"Ne mogu da upisem authorized_keys: {err[:300]}")
    finally:
        pw_client.close()

    verify_server = dict(server)
    verify_server["ssh_auth_type"] = "key"
    verify_server["_private_key"] = priv_pem
    verify_server.pop("_ssh_password", None)

    try:
        v_client = _connect(verify_server)
        v_client.close()
    except Exception as e:
        try:
            rb_client = _connect(server)
            try:
                rb_cmd = (
                    f"(grep -vxF {shlex.quote(pub_line)} ~/.ssh/authorized_keys || true) "
                    "> ~/.ssh/authorized_keys.sm_tmp && "
                    "chmod 600 ~/.ssh/authorized_keys.sm_tmp && "
                    "mv ~/.ssh/authorized_keys.sm_tmp ~/.ssh/authorized_keys"
                )
                _exec(rb_client, rb_cmd, timeout=15)
            finally:
                rb_client.close()
        except Exception:
            pass
        raise SSHConnectionError(
            f"Kljuc je dodat na server ali verifikacija nove konekcije nije uspela "
            f"(linija je uklonjena, server ostaje na lozinci): {e}"
        ) from e


def _generate_and_install_key(server: dict) -> dict:
    """Generise NOVI ed25519 par (cryptography lib, paramiko sam ne ume da
    generise ed25519), instalira javni deo preko password konekcije i
    verifikuje ga PRE nego sto vrati rezultat pozivaocu -- pozivalac (ruter)
    tek posle uspesnog povratka upisuje kljuc u ssh_keys i prebacuje server
    na key auth."""
    priv = ed25519.Ed25519PrivateKey.generate()
    pub  = priv.public_key()

    priv_pem = priv.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.OpenSSH,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode()

    comment  = f"servermanager-auto-{server['id']}"
    pub_line = pub.public_bytes(
        encoding=serialization.Encoding.OpenSSH,
        format=serialization.PublicFormat.OpenSSH,
    ).decode() + f" {comment}"

    _push_and_verify_key(server, pub_line, priv_pem, tag=comment)

    return {"private_key_pem": priv_pem, "public_key": pub_line}


async def generate_and_install_key(server: dict) -> dict:
    return await asyncio.get_event_loop().run_in_executor(None, _generate_and_install_key, server)
