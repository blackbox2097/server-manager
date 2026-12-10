# app/services/monitor.py
import asyncio, logging, time
from datetime import datetime, timezone
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from app.config import get_settings
from app.database import fetch, fetchrow, execute
from app.services.crypto import decrypt
from app.services.ws_manager import ws_manager
from app.services.bgtasks import create_bg_task

logger    = logging.getLogger(__name__)
scheduler = AsyncIOScheduler()

# Memorijski kes za racunanje mrezne brzine (rx/tx su kumulativni brojaci
# od pokretanja mrezne kartice, pa nam treba razlika kroz vreme da dobijemo B/s)
# server_id -> {"rx": int, "tx": int, "ts": float}
_net_prev: dict[str, dict] = {}

# Vreme (time.time()) poslednjeg POKUSAJA poll-a po serveru (uspesnog ili ne) --
# koristi se za per-server interval gating u poll_all(). Odvojeno od last_seen_at
# u bazi (koje pamti samo poslednji USPESAN poll) da ne bi neuspesni/offline
# server bio gadjan na svaki tick umesto na svoj interval.
_last_polled: dict[str, float] = {}

# Debounce kes za promene statusa — izbegava "flapping" alarme za kratke skokove.
# Promena statusa se potvrdjuje tek posle N uzastopnih poll-ova sa istim novim stanjem.
# server_id -> {"candidate": status_str, "count": int}
_status_pending: dict[str, dict] = {}

# NSRV_WARN_V1: broj uzastopnih poll-ova sa CPU iznad praga (server_id -> n)
_cpu_streak: dict[str, int] = {}


def _eval_thresholds(srv: dict, m: dict) -> tuple[bool, str | None]:
    """NSRV_WARN_V1 (20.11.2026): pragovi po serveru (warn_*_pct; NULL = globalni
    iz config.py, 0 = ne prati). RAM i disk -> odmah (pa postojeci debounce).
    CPU -> tek kad je iznad praga server_cpu_sustain_polls poll-ova zaredom;
    debounce statusa se uracunava, pa potvrda pada tacno na N-ti poll
    (Ivanova odluka: 2 uzastopna spajka se tolerisu, treci okida)."""
    cfg = get_settings()
    sid = str(srv["id"])

    def thr(col, default):
        v = srv.get(col)
        return default if v is None else int(v)

    reasons = []
    cpu_t = thr("warn_cpu_pct", cfg.server_warn_cpu_pct)
    cpu = m.get("cpuPercent") or 0
    if cpu_t > 0 and cpu >= cpu_t:
        _cpu_streak[sid] = _cpu_streak.get(sid, 0) + 1
    else:
        _cpu_streak.pop(sid, None)
    need = max(1, cfg.server_cpu_sustain_polls - cfg.status_debounce_polls + 1)
    if _cpu_streak.get(sid, 0) >= need:
        reasons.append(f"CPU {round(cpu)}% (prag {cpu_t}%)")

    ram_t = thr("warn_ram_pct", cfg.server_warn_ram_pct)
    ram = m.get("ramPercent") or 0
    if ram_t > 0 and ram >= ram_t:
        reasons.append(f"RAM {round(ram)}% (prag {ram_t}%)")

    # NSRV_DISK_V1 (20.11.2026): prag se proverava preko SVIH particija/diskova
    # (ranije na Linuxu samo "/"); bez liste diskova (Proxmox) -> diskPercent
    disk_t = thr("warn_disk_pct", cfg.server_warn_disk_pct)
    if disk_t > 0:
        disks = [d for d in (m.get("disks") or []) if isinstance(d, dict)]
        if disks:
            for d in disks:
                pct = d.get("percent") or 0
                if pct >= disk_t:
                    reasons.append(f"Disk {d.get('name', '?')} {round(pct)}% (prag {disk_t}%)")
        else:
            disk = m.get("diskPercent") or 0
            if disk >= disk_t:
                reasons.append(f"Disk {round(disk)}% (prag {disk_t}%)")

    return bool(reasons), (", ".join(reasons) or None)


def _net_rate(server_id: str, rx_bytes: int, tx_bytes: int) -> tuple[float | None, float | None]:
    """Vrati (rx_kbps, tx_kbps) na osnovu razlike od prethodnog poll-a.
    NET_NULL_V1: (None, None) kad brzina ne moze da se izracuna -- prvo merenje
    posle restarta servisa (prethodna vrednost je samo u memoriji), brojac se
    resetovao (reboot servera) ili nema proteklog vremena. Ranije je to bila 0,
    pa je grafikon pokazivao lazan pad na nulu; NULL = rupa koju grafikon preskace."""
    now  = time.time()
    prev = _net_prev.get(server_id)
    _net_prev[server_id] = {"rx": rx_bytes, "tx": tx_bytes, "ts": now}

    if not prev:
        return None, None

    elapsed = now - prev["ts"]
    if elapsed <= 0 or rx_bytes < prev["rx"] or tx_bytes < prev["tx"]:
        return None, None

    rx_delta = rx_bytes - prev["rx"]
    tx_delta = tx_bytes - prev["tx"]

    rx_kbps = round((rx_delta / 1024) / elapsed, 2)
    tx_kbps = round((tx_delta / 1024) / elapsed, 2)
    return rx_kbps, tx_kbps


def _confirm_status(server_id, old_status: str | None, raw_status: str) -> str | None:
    """Debounce logika za promenu statusa.
    Vraca POTVRDJEN novi status ako je promena potvrdjena ovim poll-om
    (raw_status se ponovio dovoljno puta zaredom), ili None ako:
      - nema promene u odnosu na trenutni potvrdjeni status, ili
      - promena je jos u toku potvrdjivanja (treba jos poll-ova).
    Prva klasifikacija servera (old_status prazan/unknown) se potvrdjuje odmah."""
    sid = str(server_id)
    cfg = get_settings()

    if not old_status or old_status == "unknown":
        _status_pending.pop(sid, None)
        return raw_status

    if raw_status == old_status:
        _status_pending.pop(sid, None)
        return None

    pending = _status_pending.get(sid)
    if pending and pending["candidate"] == raw_status:
        pending["count"] += 1
    else:
        pending = {"candidate": raw_status, "count": 1}
    _status_pending[sid] = pending

    if pending["count"] >= cfg.status_debounce_polls:
        _status_pending.pop(sid, None)
        return raw_status
    return None


async def _log_status_transition(srv: dict, old_status: str, new_status: str,
                                  metrics: dict | None = None, error: str | None = None):
    """Upisuje potvrdjenu promenu statusa u audit log i salje email notifikaciju.
    Jasno razlikuje POCETAK problema (status_warning/status_offline) od
    KRAJA problema (recovery), ukljucujuci trajanje incidenta kad je poznato."""
    from app.services.audit import log_event
    from app.services.notify import notify_server_status

    is_recovery = new_status == "online" and old_status in ("warning", "offline")
    action = "server.recovery" if is_recovery else f"server.status_{new_status}"

    # PATCHING_V1: dok traje azuriranje (patch_mute_until) -- samo audit, bez mejla i automatizacije
    mute = srv.get("patch_mute_until")
    muted = bool(mute and mute > datetime.now(timezone.utc))

    # AUTO_EVENTS_V1: automatizacija dobija promenu statusa iz audit upisa ispod (events.on_audit);
    # details["patching"] = True je utisava

    details = {"name": srv["name"], "from": old_status, "to": new_status}
    if muted:
        details["patching"] = True
    if metrics:
        details["cpuPercent"]  = metrics["cpuPercent"]
        details["ramPercent"]  = metrics["ramPercent"]
        details["diskPercent"] = metrics["diskPercent"]

    if is_recovery:
        incident_start = await fetchrow(
            """SELECT occurred_at FROM audit_log
               WHERE resource_id=$1 AND action IN ('server.status_warning','server.status_offline')
               ORDER BY occurred_at DESC LIMIT 1""",
            str(srv["id"])
        )
        if incident_start:
            duration = (datetime.now(timezone.utc) - incident_start["occurred_at"]).total_seconds()
            details["durationSeconds"] = round(duration)

    create_bg_task(log_event(
        action, tenant_id=str(srv["tenant_id"]),
        resource_type="server", resource_id=str(srv["id"]),
        details=details, success=(new_status != "offline"), error_message=error
    ))

    if muted:
        return
    notify_srv = dict(srv)
    if error:
        notify_srv["last_error"] = error
    create_bg_task(notify_server_status(notify_srv, old_status, new_status, metrics=metrics))


async def _save_nics(server_id, nics: list[dict]):
    """RACK_NIC_V1: poslednje vidjeno stanje fizickih NIC-ova servera."""
    seen = {}
    for n in nics:
        seen[n["name"]] = n          # duplikat imena -- poslednji pobedjuje
    names = list(seen)
    if names:
        await execute(
            """INSERT INTO server_nics (server_id, name, mac, speed_mbps, oper_status, last_seen_at)
               SELECT $1, x.name, x.mac, x.speed, x.st, NOW()
               FROM UNNEST($2::text[], $3::text[], $4::int[], $5::text[]) AS x(name, mac, speed, st)
               ON CONFLICT (server_id, name) DO UPDATE SET
                 mac=EXCLUDED.mac, speed_mbps=EXCLUDED.speed_mbps,
                 oper_status=EXCLUDED.oper_status, last_seen_at=NOW()""",
            server_id, names, [seen[k]["mac"] for k in names],
            [seen[k]["speed"] for k in names], [seen[k]["state"] for k in names])
    await execute("DELETE FROM server_nics WHERE server_id=$1 AND NOT (name = ANY($2::text[]))",
                  server_id, names)


async def _track_conn_via(srv: dict):
    """WINRM_FB_V1: pamti kojim putem je poslednji uspesan poll prosao
    (servers.conn_via = ssh | fallback | winrm). Prelazak na WinRM fallback i
    povratak na SSH upisuju se u audit (prvo popunjavanje kolone ne)."""
    via = srv.get("_conn_via")
    old = srv.get("conn_via")
    if not via or via == old:
        return
    await execute("UPDATE servers SET conn_via=$1 WHERE id=$2", via, srv["id"])
    if old is None:
        return
    action = None
    if via == "fallback":
        action = "server.conn_fallback"
    elif old == "fallback" and via == "ssh":
        action = "server.conn_restored"
    if action:
        from app.services.audit import log_event
        create_bg_task(log_event(action, tenant_id=str(srv["tenant_id"]),
                                 resource_type="server", resource_id=str(srv["id"]),
                                 details={"name": srv.get("name"), "from": old, "to": via},
                                 success=(via != "fallback")))


async def _poll(server: dict):
    srv = dict(server)
    old_status = srv.get("status")  # POTVRDJEN status pre ovog poll-a
    if srv.get("private_key_enc"): srv["_private_key"]    = decrypt(srv["private_key_enc"])
    if srv.get("ssh_password"):    srv["_ssh_password"]   = decrypt(srv["ssh_password"])
    if srv.get("sudo_password"):   srv["_sudo_password"]  = decrypt(srv["sudo_password"])
    if srv.get("winrm_password"):  srv["_winrm_password"] = decrypt(srv["winrm_password"])
    if srv.get("hv_secret_enc"):   srv["_hv_secret"]      = decrypt(srv["hv_secret_enc"])
    try:
        # SSH primarno, auto-fallback na WinRM za Windows ako SSH konekcija ne uspe
        from app.services.conn_dispatch import get_metrics
        m = await get_metrics(srv)
        await _track_conn_via(srv)  # WINRM_FB_V1
        # NSRV_WARN_V1: pragovi po serveru umesto fiksnih 90%
        high, warn_reason = _eval_thresholds(srv, m)
        raw_status = "warning" if high else "online"
        # AUTOMATION_MUTE_V1 (4.12.2026): za vreme patchinga (patch_mute_until) se ne okidaju ni
        # pravila za CPU/RAM/disk -- povisena potrosnja tokom azuriranja je ocekivana
        _mute = srv.get("patch_mute_until")
        if not (_mute and _mute > datetime.now(timezone.utc)):
            from app.services.events import emit   # AUTO_EVENTS_V1
            for _ev, _k in (("server.cpu", "cpuPercent"), ("server.ram", "ramPercent"), ("server.disk", "diskPercent")):
                if m.get(_k) is not None:
                    emit(_ev, srv["tenant_id"], "server", srv["id"], srv.get("name"), {"value": m[_k]})

        rx_kbps, tx_kbps = _net_rate(
            str(srv["id"]), m.get("netRxBytes", 0), m.get("netTxBytes", 0)
        )

        # Sirove metrike se UVEK upisuju, bez obzira na debounce statusa
        await execute(
            """INSERT INTO metrics
                 (server_id, cpu_percent, ram_percent, disk_percent, uptime_seconds,
                  load_avg_1m, load_avg_5m, load_avg_15m,
                  net_rx_kbps, net_tx_kbps, process_count, disks)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)""",
            srv["id"], m["cpuPercent"], m["ramPercent"], m["diskPercent"],
            m["uptimeSeconds"], m.get("loadAvg1m"), m.get("loadAvg5m"), m.get("loadAvg15m"),
            rx_kbps, tx_kbps, m.get("processCount"), m.get("disks") or [],
        )
        # RACK_NIC_V1: fizicki NIC-ovi (None = izvor ih ne daje -- ne diraj sacuvane)
        if m.get("nics") is not None:
            try:
                await _save_nics(srv["id"], m["nics"])
            except Exception:
                logger.exception(f"NIC-ovi nisu sacuvani za {srv.get('name')}")

        confirmed = _confirm_status(srv["id"], old_status, raw_status)
        display_status = confirmed or old_status or raw_status
        if display_status == "warning":
            # tokom debounce-a ka online zadrzava se poslednji razlog
            warn_text = warn_reason or srv.get("last_error")
        else:
            warn_text = None

        await execute(
            """UPDATE servers SET status=$1, last_seen_at=NOW(), last_error=$8, os_name=COALESCE($2,os_name),
                 total_cpu_cores=COALESCE($4,total_cpu_cores), total_ram_mb=COALESCE($5,total_ram_mb),
                 total_disk_gb=COALESCE($6,total_disk_gb), virt_type=COALESCE($7,virt_type)
               WHERE id=$3""",
            display_status, m.get("osName"), srv["id"],
            m.get("totalCpuCores"), m.get("totalRamMb"), m.get("totalDiskGb"), m.get("virtType"),
            warn_text,
        )
        await ws_manager.broadcast("metrics", {
            "serverId": str(srv["id"]), "tenantId": str(srv["tenant_id"]),
            "status": display_status, "error": warn_text,
            "connVia": srv.get("_conn_via") or srv.get("conn_via"),
            "metrics": {"cpu": m["cpuPercent"], "ram": m["ramPercent"],
                        "disk": m["diskPercent"], "disks": m.get("disks") or [],
                        "uptime": m["uptimeSeconds"],
                        "netRxKbps": rx_kbps, "netTxKbps": tx_kbps,
                        "processCount": m.get("processCount")},
        }, tenant_id=str(srv["tenant_id"]))

        if confirmed and old_status and old_status != confirmed:
            await _log_status_transition(srv, old_status, confirmed, metrics=m, error=warn_text)
    except Exception as e:
        err = str(e)[:500]
        confirmed = _confirm_status(srv["id"], old_status, "offline")
        display_status = confirmed or old_status or "offline"

        await execute("UPDATE servers SET status=$1, last_error=$2 WHERE id=$3", display_status, err, srv["id"])
        await ws_manager.broadcast("metrics", {
            "serverId": str(srv["id"]), "tenantId": str(srv["tenant_id"]),
            "status": display_status, "error": err,
        }, tenant_id=str(srv["tenant_id"]))
        logger.warning(f"Poll neuspjesan: {srv['name']} - {err}")

        if confirmed and old_status and old_status != "offline":
            await _log_status_transition(srv, old_status, "offline", error=err)


async def _poll_guarded(server: dict):
    """Omotac oko _poll() sa tvrdim watchdog timeout-om. Ako _poll() ikad
    zaglavi bez bacanja izuzetka (npr. mrezni "crni otvor" koji konfigurisani
    connect/exec timeout-i nisu pokrili), ovo garantuje da ce taj SERVER biti
    markiran offline i da ce batch/ciklus nastaviti dalje -- umesto da ceo
    scheduler posao ostane "zauvek zauzet" i da APScheduler tiho preskace sve
    naredne pokusaje (max_instances=1 podrazumevano)."""
    cfg = get_settings()
    _last_polled[str(server["id"])] = time.time()
    try:
        await asyncio.wait_for(_poll(server), timeout=cfg.poll_watchdog_sec)
    except asyncio.TimeoutError:
        err = f"Watchdog timeout ({cfg.poll_watchdog_sec}s) -- poll nije zavrsen na vreme"
        logger.error(f"{server.get('name', server.get('id'))}: {err}")
        try:
            old_status = server.get("status")
            confirmed = _confirm_status(server["id"], old_status, "offline")
            display_status = confirmed or old_status or "offline"
            await execute("UPDATE servers SET status=$1, last_error=$2 WHERE id=$3",
                          display_status, err, server["id"])
            await ws_manager.broadcast("metrics", {
                "serverId": str(server["id"]), "tenantId": str(server["tenant_id"]),
                "status": display_status, "error": err,
            }, tenant_id=str(server["tenant_id"]))
            # WATCHDOG_TRANSITION_V1 (20.11.2026): pad preko watchdoga ide kroz
            # audit/mejl/automatizaciju kao svaki drugi pad (ranije je izostajao)
            if confirmed and old_status and old_status != "offline":
                await _log_status_transition(server, old_status, "offline", error=err)
        except Exception:
            logger.exception(f"Greska pri obradi watchdog timeout-a za {server.get('name')}")


# Neblokirajuci ciklus: tik samo pokrece dospele servere kao zasebne taskove
# i odmah se vraca (nema vise preskakanja tikova). Paralelizam ogranicava
# semafor, a ne grupe -- spor server kasni samo sebi.
_inflight: set[str] = set()
_tasks: set[asyncio.Task] = set()

async def stop_tasks(timeout: float = 1.0):
    """GRACEFUL_SHUTDOWN_V1: otkazuje pollove u toku i ceka njihov kraj (gasenje)."""
    pending = [t for t in _tasks if not t.done()]
    for t in pending:
        t.cancel()
    if pending:
        await asyncio.wait(pending, timeout=timeout)

_sem: asyncio.Semaphore | None = None


def _get_sem() -> asyncio.Semaphore:
    global _sem
    if _sem is None:
        _sem = asyncio.Semaphore(get_settings().monitor_max_parallel)
    return _sem


async def _run_limited(server: dict):
    sid = str(server["id"])
    try:
        async with _get_sem():
            await _poll_guarded(server)
    except Exception:
        logger.exception(f"Poll: neocekivana greska za {server.get('name', sid)}")
    finally:
        _inflight.discard(sid)


async def poll_all():
    """Scheduler 'tik' -- zove se cesto (cfg.poll_tick_sec), ali stvarno
    poll-uje SAMO servere kojima je istekao njihov sopstveni poll_interval_sec
    (ili globalni monitor_interval_sec ako custom interval nije podesen)."""
    cfg = get_settings()
    try:
        rows = await fetch(
            """SELECT s.*, sk.private_key_enc, sk.key_file_path
               FROM servers s LEFT JOIN ssh_keys sk ON sk.id=s.ssh_key_id
               WHERE s.active=true ORDER BY s.tenant_id, s.id"""
        )
    except Exception as e:
        logger.error(f"Greska dohvatanja servera: {e}")
        return
    if not rows:
        return

    now = time.time()
    due = []
    for r in rows:
        sid = str(r["id"])
        if sid in _inflight:
            continue
        interval = r["poll_interval_sec"] or cfg.monitor_interval_sec
        last = _last_polled.get(sid)
        if last is None or (now - last) >= interval:
            due.append(dict(r))
    if not due:
        return

    for r in due:
        _inflight.add(str(r["id"]))
        t = asyncio.create_task(_run_limited(r))
        _tasks.add(t)
        t.add_done_callback(_tasks.discard)


async def poll_single(server_id: str):
    rows = await fetch(
        """SELECT s.*, sk.private_key_enc, sk.key_file_path
           FROM servers s LEFT JOIN ssh_keys sk ON sk.id=s.ssh_key_id
           WHERE s.id=$1 AND s.active=true""", server_id)
    if not rows:
        raise ValueError("Server nije pronadjen")
    await _poll_guarded(dict(rows[0]))
    return {"ok": True}


_CT_CLASS = {"running": "online", "restarting": "warning", "unhealthy": "warning",
             "stopped": "offline", "paused": "offline"}
_CT_STATE_LABEL = {"stopped": "zaustavljen", "paused": "pauziran",
                   "unhealthy": "nezdrav", "restarting": "restartuje se"}


def _ct_monitored(override, stack, stack_on) -> bool:
    """Override kontejnera ima prednost; inace nasledjuje pracenje stack-a."""
    return override if override is not None else stack_on.get(stack or "", False)


async def _alert_container_changes(srv, old_ct, vms, seen_ids, stack_on):
    """Poredi stara stanja kontejnera (pre UPSERT-a) sa novim i za PRACENE
    kontejnere upisuje audit i salje notifikaciju (isti digest kao serveri)."""
    from app.services.audit import log_event
    from app.services.notify import notify_container_changes
    seen = set(seen_ids)
    changes = []
    for vm in vms:
        old = old_ct.get(str(vm["vmIdOnHost"]))
        if not old:
            continue
        stack = vm.get("stackName")
        if not _ct_monitored(old["monitor_override"], stack, stack_on):
            continue
        o, n = _CT_CLASS.get(old["power_state"]), _CT_CLASS.get(vm["powerState"])
        if o and n and o != n:
            changes.append({"id": old["id"], "name": vm["name"], "stack": stack,
                            "old": o, "new": n, "state": _CT_STATE_LABEL.get(vm["powerState"])})
    for key, old in old_ct.items():
        if key in seen:
            continue
        if not _ct_monitored(old["monitor_override"], old["stack_name"], stack_on):
            continue
        o = _CT_CLASS.get(old["power_state"])
        if o and o != "offline":
            changes.append({"id": old["id"], "name": old["name"], "stack": old["stack_name"],
                            "old": o, "new": "offline", "state": "uklonjen"})
    if not changes:
        return
    for c in changes:
        action = "container.recovery" if c["new"] == "online" else f"container.status_{c['new']}"
        try:
            await log_event(action, tenant_id=str(srv["tenant_id"]),
                            resource_type="server", resource_id=str(srv["id"]),
                            details={"container": c["name"], "stack": c["stack"],
                                     "from": c["old"], "to": c["new"], "state": c["state"]},
                            success=(c["new"] != "offline"))
        except Exception as e:
            logger.warning(f"Audit za kontejner {c['name']} neuspesan: {e}")
    await notify_container_changes(srv, changes)


async def sync_vms():
    """Sinhronizuje VM inventar sa svih hipervizora (trenutno samo Proxmox).
    UPSERT po (hypervisor_id, vm_id_on_host); nestali se brisu tek posle
    uspesnog upisa svih. linked_server_id se pri sinhronizaciji ne dira."""
    rows = await fetch(
        """SELECT * FROM servers WHERE active=true AND (os_type IN ('proxmox', 'hyperv', 'esxi') OR is_docker_host=true)"""
    )
    for row in rows:
        srv = dict(row)
        if srv.get("hv_secret_enc"): srv["_hv_secret"] = decrypt(srv["hv_secret_enc"])
        if srv.get("private_key_enc"): srv["_private_key"]  = decrypt(srv["private_key_enc"])
        if srv.get("ssh_password"):    srv["_ssh_password"] = decrypt(srv["ssh_password"])
        # docker sync: sudo lozinka za "sudo -A docker ps" kad korisnik nije u docker grupi
        if srv.get("sudo_password"):   srv["_sudo_password"] = decrypt(srv["sudo_password"])
        try:
            if srv.get("is_docker_host") and srv["os_type"] == "linux":
                from app.services.ssh import list_vms_docker as list_vms
            elif srv["os_type"] == "proxmox":
                from app.services.proxmox import list_vms
            elif srv["os_type"] == "esxi":
                from app.services.esxi import list_vms
            else:
                from app.services.ssh import list_vms_hyperv as list_vms
            vms = await list_vms(srv)
        except Exception as e:
            logger.warning(f"VM sync neuspesan za {srv['name']}: {e}")
            continue
        try:
            is_docker = bool(srv.get("is_docker_host")) and srv["os_type"] == "linux"
            old_ct, stack_on = {}, {}
            if is_docker:
                for r in await fetch(
                        "SELECT id, vm_id_on_host, name, power_state, stack_name, monitor_override "
                        "FROM virtual_machines WHERE hypervisor_id=$1 AND vm_type='container'", srv["id"]):
                    old_ct[r["vm_id_on_host"]] = dict(r)
                for r in await fetch(
                        "SELECT stack_name, enabled FROM docker_stack_monitoring WHERE hypervisor_id=$1", srv["id"]):
                    stack_on[r["stack_name"]] = bool(r["enabled"])
            seen_ids = []
            for vm in vms:
                vm_key = str(vm["vmIdOnHost"])
                seen_ids.append(vm_key)
                await execute(
                    """INSERT INTO virtual_machines
                         (hypervisor_id, tenant_id, vm_id_on_host, name, power_state,
                          cpu_cores, ram_mb, disk_gb, disk_sizes_gb, guest_os, ip_address,
                          vm_type, stack_name, ports, last_seen_at)
                       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW())
                       ON CONFLICT (hypervisor_id, vm_id_on_host) DO UPDATE SET
                          tenant_id=EXCLUDED.tenant_id, name=EXCLUDED.name,
                          power_state=EXCLUDED.power_state, cpu_cores=EXCLUDED.cpu_cores,
                          ram_mb=EXCLUDED.ram_mb, disk_gb=EXCLUDED.disk_gb,
                          disk_sizes_gb=EXCLUDED.disk_sizes_gb, guest_os=EXCLUDED.guest_os,
                          ip_address=EXCLUDED.ip_address, vm_type=EXCLUDED.vm_type,
                          stack_name=EXCLUDED.stack_name, ports=EXCLUDED.ports, last_seen_at=NOW()""",
                    srv["id"], srv["tenant_id"], vm_key, vm["name"], vm["powerState"],
                    vm.get("cpuCores"), vm.get("ramMb"), vm.get("diskGb"), vm.get("diskSizesGb"),
                    vm.get("guestOs"), vm.get("ipAddress"), vm.get("vmType", "vm"),
                    vm.get("stackName"),
                    vm.get("ports"),
                )
            # brisu se samo nestali, tek posle uspesnog upisa svih
            await execute(
                "DELETE FROM virtual_machines WHERE hypervisor_id=$1 AND vm_id_on_host <> ALL($2::text[])",
                srv["id"], seen_ids,
            )
            if is_docker and old_ct:
                try:
                    await _alert_container_changes(srv, old_ct, vms, seen_ids, stack_on)
                except Exception as e:
                    logger.warning(f"Docker alarmi neuspesni za {srv['name']}: {e}")
            logger.info(f"VM sync: {srv['name']} -- {len(vms)} VM/kontejnera")
        except Exception as e:
            logger.error(f"VM upis u bazu neuspesan za {srv['name']}: {e}")


async def get_latest(tenant_id: str) -> list:
    rows = await fetch(
        """SELECT s.id, s.name, s.hostname, s.ip_address, s.os_type, s.os_name, s.is_docker_host,
                  s.status, s.last_seen_at, s.last_error, s.tags, s.environment,
                  m.cpu_percent, m.ram_percent, m.disk_percent, m.disks,
                  m.uptime_seconds, m.load_avg_1m, m.collected_at AS metric_at,
                  m.net_rx_kbps, m.net_tx_kbps, m.process_count
           FROM servers s
           LEFT JOIN LATERAL (
               SELECT cpu_percent, ram_percent, disk_percent, disks, uptime_seconds, load_avg_1m,
                      collected_at, net_rx_kbps, net_tx_kbps, process_count
               FROM metrics WHERE server_id=s.id ORDER BY collected_at DESC LIMIT 1
           ) m ON true
           WHERE s.tenant_id=$1 AND s.active=true ORDER BY s.os_type, s.name""", tenant_id)
    return [dict(r) for r in rows]


async def get_history(server_id: str, limit: int = 60) -> list:
    rows = await fetch(
        """SELECT collected_at, cpu_percent, ram_percent, disk_percent,
                  uptime_seconds, load_avg_1m, net_rx_kbps, net_tx_kbps, process_count
           FROM metrics WHERE server_id=$1 ORDER BY collected_at DESC LIMIT $2""",
        server_id, min(limit, 1440))
    return [dict(r) for r in reversed(rows)]


# MON_RANGE_V1: istorija za izabrani period (minuta) -- raw + rollup, svedeno na
# najvise ~300 tacaka (prosek po vremenskom odsecku), za grafikone na Monitoring-u
async def get_history_range(server_id: str, minutes: int, points: int = 300) -> list:
    step = max(minutes * 60 / points, 1)
    rows = await fetch(
        """WITH src AS (
             SELECT collected_at AS t, cpu_percent AS cpu, ram_percent AS ram, disk_percent AS disk,
                    net_rx_kbps AS rx, net_tx_kbps AS tx
               FROM metrics WHERE server_id=$1 AND collected_at > NOW() - make_interval(mins => $2)
             UNION ALL
             SELECT bucket_start, cpu_avg, ram_avg, disk_avg, net_rx_kbps_avg, net_tx_kbps_avg
               FROM metrics_rollup WHERE server_id=$1 AND bucket_start > NOW() - make_interval(mins => $2))
           SELECT to_timestamp(floor(extract(epoch FROM t) / $3::float8) * $3::float8) AS collected_at,
                  AVG(cpu)::float8 AS cpu_percent, AVG(ram)::float8 AS ram_percent, AVG(disk)::float8 AS disk_percent,
                  AVG(rx)::float8 AS net_rx_kbps, AVG(tx)::float8 AS net_tx_kbps
             FROM src GROUP BY 1 ORDER BY 1""",
        server_id, minutes, step)
    return [dict(r) for r in rows]


def start():
    cfg = get_settings()
    if not cfg.module_monitoring:
        logger.info("Monitoring ISKLJUCEN")
        return
    scheduler.add_job(poll_all, "interval", seconds=cfg.poll_tick_sec, id="poll")
    scheduler.add_job(sync_vms, "interval", seconds=300, id="sync_vms")

    from app.services.audit import cleanup_old_logs
    scheduler.add_job(cleanup_old_logs, "cron", hour=3, minute=15, id="cleanup_logs")
    scheduler.start()
    logger.info(f"Monitoring pokrenut (tick: {cfg.poll_tick_sec}s, default interval: {cfg.monitor_interval_sec}s, debounce: {cfg.status_debounce_polls} poll-a)")
    asyncio.get_event_loop().create_task(poll_all())
    asyncio.get_event_loop().create_task(sync_vms())
