# app/routers/servers.py
from fastapi import APIRouter, HTTPException, Depends, UploadFile, File, Form, Request
from pydantic import BaseModel, field_validator
from app.database import fetch, fetchrow, execute
from app.services.auth import get_current_user, check_tenant_perm
from app.services.crypto import encrypt, decrypt, ssh_fingerprint
from app.services.audit import log_event

router = APIRouter(prefix="/api/tenants", tags=["servers"])

# prazan string -> None
def _n(v): return None if v == "" else v
def _uuid(v): return None if not v or v == "" else v
def _ip(req: Request) -> str | None: return req.client.host if req.client else None


class ServerIn(BaseModel):
    name: str; ipAddress: str; osType: str
    description: str | None = None; hostname: str | None = None
    osName: str | None = None; environment: str = "production"; tags: list[str] = []
    sshPort: int = 22; sshUser: str | None = None; sshAuthType: str = "key"
    sshKeyId: str | None = None; sshPassword: str | None = None; sudoPassword: str | None = None
    winrmPort: int = 5985; winrmHttps: bool = False; winrmAuthType: str = "local"
    winrmUser: str | None = None; winrmPassword: str | None = None
    connectionMethod: str = "auto"
    hvApiHost: str | None = None; hvApiPort: int = 8006; hvAuthId: str | None = None
    hvSecret: str | None = None; hvVerifyTls: bool = True
    pollIntervalSec: int | None = None
    isDockerHost: bool = False
    # NSRV_WARN_V1: pragovi (NULL = globalni, 0 = ne prati) + mejl upozorenja
    warnCpuPct: int | None = None; warnRamPct: int | None = None; warnDiskPct: int | None = None
    emailAlerts: bool = True
    vmLinkId: str | None = None   # VMLINK_V1: id VM na hipervizoru (None/"" = nije povezan)
    # WEBPROXY_SRV_V1: web interfejs servera i upravljacke kartice (iLO/iDRAC/IPMI)
    webScheme: str | None = None; webPort: int | None = None
    mgmtIp: str | None = None; mgmtScheme: str | None = None; mgmtPort: int | None = None
    patchRequireApproval: bool | None = None   # PATCHING_V1: primenu odobrava superadmin

    @field_validator("webScheme", "mgmtScheme", mode="before")
    @classmethod
    def check_web_scheme(cls, v):
        if v in (None, ""):
            return None
        if v not in ("http", "https"):
            raise ValueError("sema mora biti http ili https")
        return v

    @field_validator("webPort", "mgmtPort")
    @classmethod
    def check_web_port(cls, v):
        if v is not None and not (1 <= v <= 65535):
            raise ValueError("Port mora biti 1-65535")
        return v

    @field_validator("mgmtIp", mode="before")
    @classmethod
    def check_mgmt_ip(cls, v):
        if v in (None, ""):
            return None
        import ipaddress
        try:
            return str(ipaddress.ip_address(str(v).strip()))
        except ValueError:
            raise ValueError("Neispravna IP adresa upravljacke kartice")

    @field_validator("warnCpuPct", "warnRamPct", "warnDiskPct")
    @classmethod
    def check_warn_pct(cls, v):
        if v is not None and not (0 <= v <= 100):
            raise ValueError("Prag mora biti 0-100 (0 = ne prati)")
        return v

    @field_validator("pollIntervalSec")
    @classmethod
    def check_poll_interval_create(cls, v):
        if v is not None and v < 10:
            raise ValueError("Minimalni interval osvezavanja je 10 sekundi")
        return v

    @field_validator("osType")
    @classmethod
    def check_os(cls, v):
        if v not in ("linux", "windows", "proxmox", "esxi", "hyperv"):
            raise ValueError("linux, windows, proxmox, esxi ili hyperv")
        return v

    @field_validator("connectionMethod")
    @classmethod
    def check_conn_method(cls, v):
        if v not in ("auto", "ssh", "winrm"): raise ValueError("auto, ssh ili winrm")
        return v

    @field_validator("sshKeyId", "sshPassword", "sudoPassword", "winrmPassword",
                     "winrmUser", "sshUser", "hostname", "description", "osName",
                     "hvApiHost", "hvAuthId", "hvSecret", mode="before")
    @classmethod
    def empty_to_none(cls, v): return None if v == "" else v


class ServerUp(BaseModel):
    name: str | None = None; description: str | None = None; hostname: str | None = None
    ipAddress: str | None = None; osName: str | None = None; environment: str | None = None
    tags: list[str] | None = None
    sshPort: int | None = None; sshUser: str | None = None; sshAuthType: str | None = None
    sshKeyId: str | None = None; sshPassword: str | None = None; sudoPassword: str | None = None
    winrmPort: int | None = None; winrmHttps: bool | None = None; winrmAuthType: str | None = None
    winrmUser: str | None = None; winrmPassword: str | None = None
    connectionMethod: str | None = None
    hvApiHost: str | None = None; hvApiPort: int | None = None; hvAuthId: str | None = None
    hvSecret: str | None = None; hvVerifyTls: bool | None = None
    pollIntervalSec: int | None = None
    isDockerHost: bool | None = None
    warnCpuPct: int | None = None; warnRamPct: int | None = None; warnDiskPct: int | None = None
    emailAlerts: bool | None = None
    vmLinkId: str | None = None   # VMLINK_V1: menja se SAMO ako je polje poslato
    # WEBPROXY_SRV_V1: web interfejs servera i upravljacke kartice (iLO/iDRAC/IPMI)
    webScheme: str | None = None; webPort: int | None = None
    mgmtIp: str | None = None; mgmtScheme: str | None = None; mgmtPort: int | None = None
    patchRequireApproval: bool | None = None   # PATCHING_V1: primenu odobrava superadmin

    @field_validator("webScheme", "mgmtScheme", mode="before")
    @classmethod
    def check_web_scheme(cls, v):
        if v in (None, ""):
            return None
        if v not in ("http", "https"):
            raise ValueError("sema mora biti http ili https")
        return v

    @field_validator("webPort", "mgmtPort")
    @classmethod
    def check_web_port(cls, v):
        if v is not None and not (1 <= v <= 65535):
            raise ValueError("Port mora biti 1-65535")
        return v

    @field_validator("mgmtIp", mode="before")
    @classmethod
    def check_mgmt_ip(cls, v):
        if v in (None, ""):
            return None
        import ipaddress
        try:
            return str(ipaddress.ip_address(str(v).strip()))
        except ValueError:
            raise ValueError("Neispravna IP adresa upravljacke kartice")

    @field_validator("warnCpuPct", "warnRamPct", "warnDiskPct")
    @classmethod
    def check_warn_pct(cls, v):
        if v is not None and not (0 <= v <= 100):
            raise ValueError("Prag mora biti 0-100 (0 = ne prati)")
        return v

    @field_validator("pollIntervalSec")
    @classmethod
    def check_poll_interval_update(cls, v):
        if v is not None and v < 10:
            raise ValueError("Minimalni interval osvezavanja je 10 sekundi")
        return v

    @field_validator("connectionMethod")
    @classmethod
    def check_conn_method(cls, v):
        if v is not None and v not in ("auto", "ssh", "winrm"): raise ValueError("auto, ssh ili winrm")
        return v

    @field_validator("sshKeyId", "sshPassword", "sudoPassword", "winrmPassword",
                     "winrmUser", "sshUser", "hostname", "description", "osName",
                     "ipAddress", "sshAuthType", "winrmAuthType", "environment", "name",
                     "hvApiHost", "hvAuthId", "hvSecret", mode="before")
    @classmethod
    def empty_to_none(cls, v): return None if v == "" else v


# ── Serveri ───────────────────────────────────────────────────────────────────


# VMLINK_V1 (20.11.2026): rucno povezivanje servera sa VM na hipervizoru.
# Bez automatike (Ivanova odluka) -- veza se menja SAMO kroz formu servera.
_HV_TYPES = ("proxmox", "hyperv", "esxi")


async def _validate_vm_link(tid: str, sid: str | None, vm_id: str):
    vm = await fetchrow(
        """SELECT id, hypervisor_id, linked_server_id FROM virtual_machines
           WHERE id::text=$1 AND tenant_id=$2 AND vm_type='vm'""", vm_id, tid)
    if not vm:
        raise HTTPException(400, "VM nije pronadjena u ovom tenantu")
    if sid and str(vm["hypervisor_id"]) == str(sid):
        raise HTTPException(400, "Server ne moze biti povezan sa VM na samom sebi")
    if vm["linked_server_id"] and str(vm["linked_server_id"]) != str(sid):
        raise HTTPException(409, "Ta VM je vec povezana sa drugim serverom")


async def _set_vm_link(tid: str, sid: str, vm_id: str | None):
    if vm_id:
        await _validate_vm_link(tid, sid, vm_id)
    await execute(
        "UPDATE virtual_machines SET linked_server_id=NULL WHERE linked_server_id=$1 AND id IS DISTINCT FROM $2",
        sid, vm_id)
    if vm_id:
        await execute("UPDATE virtual_machines SET linked_server_id=$1 WHERE id=$2", sid, vm_id)


@router.get("/{tid}/vm-link-options")
async def vm_link_options(tid: str, user=Depends(get_current_user)):
    """VM-ovi tenanta za izbor u formi servera (grupisanje po hipervizoru radi frontend)."""
    await check_tenant_perm(tid, user)
    rows = await fetch(
        """SELECT v.id, v.name, v.ip_address, v.linked_server_id,
                  h.id AS host_id, h.name AS host_name, h.os_type AS host_type
           FROM virtual_machines v JOIN servers h ON h.id = v.hypervisor_id
           WHERE v.tenant_id=$1 AND v.vm_type='vm' AND h.active=true
           ORDER BY h.name, v.name""", tid)
    return [dict(r) for r in rows]

@router.get("/{tid}/servers")
async def list_servers(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch(
        """SELECT s.id, s.name, s.description, s.hostname, s.ip_address,
                  s.os_type, s.os_name, s.tags, s.environment,
                  s.ssh_port, s.ssh_user, s.ssh_auth_type, s.ssh_key_id,
                  s.winrm_port, s.winrm_https, s.winrm_auth_type, s.winrm_user,
                  s.connection_method, s.conn_via,
                  s.hv_api_host, s.hv_api_port, s.hv_auth_id, s.hv_verify_tls,
                  s.total_cpu_cores, s.total_ram_mb, s.total_disk_gb, s.virt_type,
                  s.poll_interval_sec, s.is_docker_host,
                  s.warn_cpu_pct, s.warn_ram_pct, s.warn_disk_pct, s.email_alerts,
                  s.web_scheme, s.web_port, host(s.mgmt_ip) AS mgmt_ip, s.mgmt_scheme, s.mgmt_port,
                  s.patch_require_approval,
                  lk.vm_link_id, lk.vm_link_name, lk.vm_host_id, lk.vm_host_name, lk.vm_host_type,
                  s.status, s.last_seen_at, s.last_error, s.active, s.created_at,
                  sk.name AS ssh_key_name,
                  (s.sudo_password IS NOT NULL) AS has_sudo_password,
                  (s.hv_secret_enc IS NOT NULL) AS has_hv_secret,
                  (SELECT COUNT(*) FROM virtual_machines vm WHERE vm.hypervisor_id=s.id AND vm.vm_type='vm') AS vm_count,
                  (SELECT COUNT(*) FROM virtual_machines vm WHERE vm.hypervisor_id=s.id AND vm.vm_type='container') AS container_count,
                  m.cpu_percent, m.ram_percent, m.disk_percent, m.disks, m.uptime_seconds, m.collected_at,
                  m.net_rx_kbps, m.net_tx_kbps, m.process_count
           FROM servers s
           LEFT JOIN ssh_keys sk ON sk.id=s.ssh_key_id
           LEFT JOIN LATERAL (
               SELECT cpu_percent, ram_percent, disk_percent, disks, uptime_seconds, collected_at,
                      net_rx_kbps, net_tx_kbps, process_count
               FROM metrics WHERE server_id=s.id ORDER BY collected_at DESC LIMIT 1
           ) m ON true
           LEFT JOIN LATERAL (
               SELECT v.id AS vm_link_id, v.name AS vm_link_name,
                      h.id AS vm_host_id, h.name AS vm_host_name, h.os_type AS vm_host_type
               FROM virtual_machines v JOIN servers h ON h.id = v.hypervisor_id
               WHERE v.linked_server_id = s.id LIMIT 1
           ) lk ON true
           WHERE s.tenant_id=$1 AND s.active=true ORDER BY s.os_type, s.name""", tid)
    return [dict(r) for r in rows]


@router.post("/{tid}/servers", status_code=201)
async def create_server(tid: str, body: ServerIn, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_servers_manage")
    if body.vmLinkId and body.osType not in _HV_TYPES:
        await _validate_vm_link(tid, None, body.vmLinkId)
    try:
        row = await fetchrow(
            """INSERT INTO servers
                 (tenant_id, name, description, hostname, ip_address, os_type, os_name,
                  tags, environment, ssh_port, ssh_user, ssh_auth_type, ssh_key_id,
                  ssh_password, sudo_password, winrm_port, winrm_https, winrm_auth_type,
                  winrm_user, winrm_password, connection_method,
                  hv_api_host, hv_api_port, hv_auth_id, hv_secret_enc, hv_verify_tls,
                  poll_interval_sec, is_docker_host, created_by,
                  warn_cpu_pct, warn_ram_pct, warn_disk_pct, email_alerts)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,
                       $22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33)
               RETURNING id, name, ip_address, os_type, status""",
            tid, body.name, _n(body.description), _n(body.hostname), body.ipAddress,
            body.osType, _n(body.osName), body.tags, body.environment,
            body.sshPort, _n(body.sshUser), body.sshAuthType, _uuid(body.sshKeyId),
            encrypt(body.sshPassword)  if body.sshPassword  else None,
            encrypt(body.sudoPassword) if body.sudoPassword else None,
            body.winrmPort, body.winrmHttps, body.winrmAuthType,
            _n(body.winrmUser),
            encrypt(body.winrmPassword) if body.winrmPassword else None,
            body.connectionMethod,
            _n(body.hvApiHost), body.hvApiPort, _n(body.hvAuthId),
            encrypt(body.hvSecret) if body.hvSecret else None,
            body.hvVerifyTls,
            body.pollIntervalSec,
            (body.isDockerHost and body.osType == "linux"),
            user["id"],
            body.warnCpuPct, body.warnRamPct, body.warnDiskPct, body.emailAlerts)
        if body.vmLinkId and body.osType not in _HV_TYPES:
            await _set_vm_link(tid, str(row["id"]), body.vmLinkId)
        await _set_web_fields(str(row["id"]), body, set(_WEB_FIELDS))
        await log_event("server.create", user_id=user["id"], username=user.get("username"),
                        tenant_id=tid, ip_address=_ip(req),
                        resource_type="server", resource_id=str(row["id"]),
                        details={"name": body.name, "ipAddress": body.ipAddress, "osType": body.osType})
        return dict(row)
    except HTTPException:
        raise
    except Exception as e:
        if "unique" in str(e).lower(): raise HTTPException(409, "Server vec postoji u ovom tenantu")
        raise HTTPException(500, str(e))


@router.put("/{tid}/servers/{sid}")
async def update_server(tid: str, sid: str, body: ServerUp, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_servers_manage")
    row = await fetchrow(
        """UPDATE servers SET
             name=COALESCE($1,name), description=COALESCE($2,description),
             hostname=COALESCE($3,hostname), ip_address=COALESCE($4,ip_address),
             os_name=COALESCE($5,os_name), tags=COALESCE($6,tags),
             environment=COALESCE($7,environment),
             ssh_port=COALESCE($8,ssh_port), ssh_user=COALESCE($9,ssh_user),
             ssh_auth_type=COALESCE($10,ssh_auth_type), ssh_key_id=COALESCE($11,ssh_key_id),
             ssh_password  = CASE WHEN $12::text IS NOT NULL THEN $12 ELSE ssh_password END,
             sudo_password = CASE WHEN $13::text IS NOT NULL THEN $13 ELSE sudo_password END,
             winrm_port=COALESCE($14,winrm_port), winrm_https=COALESCE($15,winrm_https),
             winrm_auth_type=COALESCE($16,winrm_auth_type), winrm_user=COALESCE($17,winrm_user),
             winrm_password = CASE WHEN $18::text IS NOT NULL THEN $18 ELSE winrm_password END,
             connection_method=COALESCE($19,connection_method),
             hv_api_host=COALESCE($20,hv_api_host), hv_api_port=COALESCE($21,hv_api_port),
             hv_auth_id=COALESCE($22,hv_auth_id),
             hv_secret_enc = CASE WHEN $23::text IS NOT NULL THEN $23 ELSE hv_secret_enc END,
             hv_verify_tls=COALESCE($24,hv_verify_tls),
             poll_interval_sec=$25,
             is_docker_host = CASE WHEN os_type='linux' THEN COALESCE($26, is_docker_host) ELSE false END,
             warn_cpu_pct=$29, warn_ram_pct=$30, warn_disk_pct=$31,
             email_alerts=COALESCE($32, email_alerts)
           WHERE id=$27 AND tenant_id=$28 AND active=true
           RETURNING id, name, ip_address, os_type""",
        _n(body.name), _n(body.description), _n(body.hostname), _n(body.ipAddress),
        _n(body.osName), body.tags, _n(body.environment),
        body.sshPort, _n(body.sshUser), _n(body.sshAuthType), _uuid(body.sshKeyId),
        encrypt(body.sshPassword)   if body.sshPassword   else None,
        encrypt(body.sudoPassword)  if body.sudoPassword  else None,
        body.winrmPort, body.winrmHttps, _n(body.winrmAuthType), _n(body.winrmUser),
        encrypt(body.winrmPassword) if body.winrmPassword else None,
        _n(body.connectionMethod),
        _n(body.hvApiHost), body.hvApiPort, _n(body.hvAuthId),
        encrypt(body.hvSecret) if body.hvSecret else None,
        body.hvVerifyTls,
        body.pollIntervalSec,
        body.isDockerHost,
        sid, tid,
        body.warnCpuPct, body.warnRamPct, body.warnDiskPct, body.emailAlerts)
    if not row: raise HTTPException(404, "Server nije pronadjen")
    if "vmLinkId" in body.model_fields_set and row["os_type"] not in _HV_TYPES:
        await _set_vm_link(tid, sid, body.vmLinkId or None)
    await _set_web_fields(sid, body, body.model_fields_set)
    if body.isDockerHost is False and row["os_type"] == "linux":
        # flag skinut -> kontejneri vise ne pripadaju hostu
        from app.database import execute as _db_execute
        await _db_execute(
            "DELETE FROM virtual_machines WHERE hypervisor_id=$1 AND vm_type='container'", sid)
    await log_event("server.update", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req),
                    resource_type="server", resource_id=sid,
                    details=body.model_dump(exclude={"sshPassword", "sudoPassword", "winrmPassword", "hvSecret"}, exclude_none=True))
    return dict(row)


# WEBPROXY_SRV_V1: polja web interfejsa -- menjaju se samo poslata (null brise)
_WEB_FIELDS = {"webScheme": "web_scheme", "webPort": "web_port", "mgmtIp": "mgmt_ip",
               "mgmtScheme": "mgmt_scheme", "mgmtPort": "mgmt_port",
               "patchRequireApproval": "patch_require_approval"}


async def _set_web_fields(sid: str, body, fields: set):
    cols = [(col, getattr(body, f)) for f, col in _WEB_FIELDS.items() if f in fields]
    # patch_require_approval je NOT NULL -- None (nije poslato pri kreiranju) = false
    cols = [(c, bool(v) if c == "patch_require_approval" else v) for c, v in cols]
    if not cols:
        return
    from app.database import execute as _db_execute
    sets = ", ".join(f"{c}=${i + 2}" + ("::inet" if c == "mgmt_ip" else "") for i, (c, _) in enumerate(cols))
    await _db_execute(f"UPDATE servers SET {sets} WHERE id=$1", sid, *[v for _, v in cols])


_HV_WEB_DEFAULT = {"proxmox": 8006, "esxi": 443}


@router.post("/{tid}/servers/{sid}/web")
async def open_server_web(tid: str, sid: str, req: Request, kind: str = "server",
                          user=Depends(get_current_user)):
    """WEBPROXY_SRV_V1: web interfejs servera (kind=server) ili iLO/iDRAC (kind=mgmt)
    kroz Server Manager. Proxmox/ESXi uvek imaju web; ostali samo ako je podesen."""
    await check_tenant_perm(tid, user, "perm_servers_manage")
    from app.services import webproxy
    from app.config import get_settings
    if kind not in ("server", "mgmt"):
        raise HTTPException(400, "kind mora biti server ili mgmt")
    if not get_settings().webproxy_secret:
        raise HTTPException(503, "Web proxy nije podesen na serveru (WEBPROXY_SECRET)")
    s = await fetchrow(
        """SELECT id, name, os_type, host(ip_address) AS ip, hv_api_host, hv_api_port,
                  web_scheme, web_port, host(mgmt_ip) AS mgmt_ip, mgmt_scheme, mgmt_port
           FROM servers WHERE id=$1 AND tenant_id=$2 AND active=true""", sid, tid)
    if not s:
        raise HTTPException(404, "Server nije pronadjen")
    if kind == "mgmt":
        if not s["mgmt_ip"]:
            raise HTTPException(404, "Upravljacka kartica (iLO/iDRAC) nije podesena u formi servera")
        host, scheme, port = s["mgmt_ip"], s["mgmt_scheme"], s["mgmt_port"]
    elif s["os_type"] in _HV_WEB_DEFAULT:
        host = s["hv_api_host"] or s["ip"]
        scheme = s["web_scheme"] or "https"
        port = s["web_port"] or s["hv_api_port"] or _HV_WEB_DEFAULT[s["os_type"]]
    else:
        if not (s["web_scheme"] or s["web_port"]):
            raise HTTPException(404, "Web interfejs servera nije podesen u formi servera")
        host, scheme, port = s["ip"], s["web_scheme"], s["web_port"]
    client_ip = req.headers.get("x-real-ip") or _ip(req)
    try:
        scheme, port = await webproxy.detect_target(host, scheme, port)
    except LookupError as e:
        raise HTTPException(502, str(e))
    try:
        sess = await webproxy.open_session(
            user=user, tenant_id=tid, resource_type="server" if kind == "server" else "server_mgmt",
            resource_id=sid, client_ip=client_ip, host=host, scheme=scheme, port=port)
    except RuntimeError as e:
        raise HTTPException(503, str(e))
    target = f"{scheme}://{host}:{port}"
    await log_event("server.web_open", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=client_ip, resource_type="server", resource_id=sid,
                    details={"name": s["name"], "kind": kind, "target": target,
                             "proxyPort": sess["port"]})
    return {"port": sess["port"], "token": sess["token"], "target": target,
            "scheme": sess.get("scheme", "http")}   # WEBPROXY_TLS_V1: sema proxy porta


@router.delete("/{tid}/servers/{sid}")
async def delete_server(tid: str, sid: str, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_servers_manage")
    # PATCH_MULTI_V1: patching politika kojoj je ovo bio jedini server brise se zajedno sa njim
    # (prazna lista bi znacila "svi serveri tenanta"); iz ostalih rasporeda server se samo uklanja
    row = await fetchrow(
        """WITH d AS (DELETE FROM servers WHERE id=$1 AND tenant_id=$2 RETURNING id, name),
                p AS (DELETE FROM schedules WHERE tenant_id=$2 AND category='patch'
                        AND server_ids = ARRAY[$1::uuid] AND EXISTS (SELECT 1 FROM d)
                      RETURNING id, name),
                u AS (UPDATE schedules SET server_ids = array_remove(server_ids, d.id)
                      FROM d WHERE d.id = ANY(schedules.server_ids)
                        AND schedules.id NOT IN (SELECT id FROM p))  -- SCHED_UNIFIED_V1
           SELECT id, name,
                  (SELECT array_agg(id::text) FROM p) AS p_ids,
                  (SELECT array_agg(name) FROM p) AS p_names FROM d""", sid, tid)
    if not row: raise HTTPException(404, "Server nije pronadjen")
    if row["p_ids"]:
        from app.services import schedules as sched_core
        for pid, pname in zip(row["p_ids"], row["p_names"]):
            sched_core.unregister(pid)
            await log_event("schedule.delete", user_id=user["id"], username=user.get("username"),
                            tenant_id=tid, ip_address=_ip(req), resource_type="schedule", resource_id=pid,
                            details={"name": pname, "category": "Patching", "deletedWithServer": row["name"]})
    from app.services.webproxy import close_for_resource  # WEBPROXY_SRV_V1
    await close_for_resource(sid)
    await log_event("server.delete", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req),
                    resource_type="server", resource_id=sid, details={"name": row["name"]})
    return {"ok": True}


@router.post("/{tid}/servers/{sid}/generate-ssh-key")
async def generate_ssh_key(tid: str, sid: str, req: Request, user=Depends(get_current_user)):
    """Generise novi ed25519 par, instalira javni deo na server preko
    postojece password konekcije, VERIFIKUJE novom konekcijom iskljucivo
    kljucem -- i tek ako to uspe, upisuje kljuc u ssh_keys i prebacuje
    server na key auth (brise sacuvanu lozinku). Ako bilo koji korak
    pukne, server ostaje NETAKNUT na password auth-u."""
    await check_tenant_perm(tid, user, "perm_servers_manage")
    row = await fetchrow(
        "SELECT * FROM servers WHERE id=$1 AND tenant_id=$2 AND active=true", sid, tid)
    if not row:
        raise HTTPException(404, "Server nije pronadjen")
    srv = dict(row)

    if srv["os_type"] != "linux":
        raise HTTPException(400, "Automatska generacija SSH kljuca trenutno je podrzana samo za Linux servere")
    if srv.get("ssh_auth_type") not in ("password", "key_and_password"):
        raise HTTPException(400, "Server mora biti konfigurisan sa lozinkom (password ili key_and_password)")
    if not srv.get("ssh_password"):
        raise HTTPException(400, "Server nema sacuvanu SSH lozinku")

    srv["_ssh_password"] = decrypt(srv["ssh_password"])

    from app.services.ssh import generate_and_install_key
    try:
        result = await generate_and_install_key(srv)
    except Exception as e:
        await log_event("server.ssh_key_autogenerate_failed", user_id=user["id"], username=user.get("username"),
                        tenant_id=tid, ip_address=_ip(req), resource_type="server", resource_id=sid,
                        details={"name": srv["name"]}, success=False, error_message=str(e))
        raise HTTPException(502, f"Generisanje/instalacija kljuca nije uspela: {e}")

    fp = ssh_fingerprint(result["public_key"])
    key_row = await fetchrow(
        """INSERT INTO ssh_keys (tenant_id, name, description, public_key, private_key_enc,
             key_type, fingerprint, created_by)
           VALUES ($1,$2,$3,$4,$5,'ed25519',$6,$7)
           RETURNING id, name, fingerprint""",
        tid, f"Auto-generisan: {srv['name']}",
        f"Automatski generisan i instaliran pri prelasku sa lozinke na kljuc (server: {srv['name']})",
        result["public_key"], encrypt(result["private_key_pem"]), fp, user["id"])

    await execute(
        "UPDATE servers SET ssh_key_id=$1, ssh_auth_type='key', ssh_password=NULL WHERE id=$2",
        key_row["id"], sid)

    await log_event("server.ssh_key_autogenerated", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="server", resource_id=sid,
                    details={"name": srv["name"], "sshKeyId": str(key_row["id"]), "fingerprint": fp})

    return {"ok": True, "sshKeyId": key_row["id"], "fingerprint": fp,
            "message": "Kljuc generisan, instaliran i verifikovan -- server je prebacen na key autentifikaciju, lozinka je obrisana"}


@router.post("/{tid}/servers/{sid}/test")
async def test_server(tid: str, sid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    row = await fetchrow(
        """SELECT s.*, sk.private_key_enc, sk.key_file_path
           FROM servers s LEFT JOIN ssh_keys sk ON sk.id=s.ssh_key_id
           WHERE s.id=$1 AND s.tenant_id=$2 AND s.active=true""", sid, tid)
    if not row: raise HTTPException(404, "Server nije pronadjen")
    srv = dict(row)
    if srv.get("private_key_enc"): srv["_private_key"]    = decrypt(srv["private_key_enc"])
    if srv.get("ssh_password"):    srv["_ssh_password"]   = decrypt(srv["ssh_password"])
    if srv.get("sudo_password"):   srv["_sudo_password"]  = decrypt(srv["sudo_password"])
    if srv.get("winrm_password"):  srv["_winrm_password"] = decrypt(srv["winrm_password"])
    if srv.get("hv_secret_enc"):   srv["_hv_secret"]      = decrypt(srv["hv_secret_enc"])
    # SSH primarno, auto-fallback na WinRM za Windows ako SSH konekcija ne uspe
    from app.services.conn_dispatch import test_connection
    return await test_connection(srv)


@router.post("/{tid}/servers/{sid}/restart")
async def restart_server(tid: str, sid: str, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_servers_manage")
    row = await fetchrow(
        """SELECT s.*, sk.private_key_enc, sk.key_file_path
           FROM servers s LEFT JOIN ssh_keys sk ON sk.id=s.ssh_key_id
           WHERE s.id=$1 AND s.tenant_id=$2 AND s.active=true""", sid, tid)
    if not row: raise HTTPException(404, "Server nije pronadjen")
    srv = dict(row)
    if srv.get("private_key_enc"): srv["_private_key"]    = decrypt(srv["private_key_enc"])
    if srv.get("ssh_password"):    srv["_ssh_password"]   = decrypt(srv["ssh_password"])
    if srv.get("sudo_password"):   srv["_sudo_password"]  = decrypt(srv["sudo_password"])
    if srv.get("winrm_password"):  srv["_winrm_password"] = decrypt(srv["winrm_password"])
    if srv.get("hv_secret_enc"):   srv["_hv_secret"]      = decrypt(srv["hv_secret_enc"])

    # Odlozena komanda — vraca odgovor PRE nego sto se konekcija prekine usled restarta
    # SSH primarno, auto-fallback na WinRM za Windows ako SSH konekcija ne uspe
    from app.services.conn_dispatch import execute_script
    if srv["os_type"] in ("windows", "hyperv"):
        cmd = 'shutdown /r /t 5 /f; Write-Output "RESTART_INITIATED"'
    else:
        cmd = "nohup bash -c 'sleep 1 && reboot' >/dev/null 2>&1 & disown; echo RESTART_INITIATED"

    try:
        result = await execute_script(srv, cmd)
    except Exception as e:
        result = {"exitCode": -1, "stdout": "", "stderr": str(e)}

    ok = "RESTART_INITIATED" in (result.get("stdout") or "")

    await log_event(
        "server.restart", user_id=user["id"], username=user.get("username"),
        tenant_id=tid, ip_address=req.client.host if req.client else None,
        resource_type="server", resource_id=sid,
        details={"name": srv["name"]}, success=ok,
        error_message=None if ok else (result.get("stderr") or "Komanda nije potvrdjena")
    )

    if not ok:
        raise HTTPException(502, result.get("stderr") or "Restart komanda nije potvrdjena od strane servera")
    return {"ok": True, "message": "Restart komanda poslata — server ce biti nedostupan par minuta"}


@router.get("/{tid}/servers/{sid}/processes")
async def server_processes(tid: str, sid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    row = await fetchrow(
        """SELECT s.*, sk.private_key_enc, sk.key_file_path
           FROM servers s LEFT JOIN ssh_keys sk ON sk.id=s.ssh_key_id
           WHERE s.id=$1 AND s.tenant_id=$2 AND s.active=true""", sid, tid)
    if not row: raise HTTPException(404, "Server nije pronadjen")
    srv = dict(row)
    if srv.get("private_key_enc"): srv["_private_key"]    = decrypt(srv["private_key_enc"])
    if srv.get("ssh_password"):    srv["_ssh_password"]   = decrypt(srv["ssh_password"])
    if srv.get("sudo_password"):   srv["_sudo_password"]  = decrypt(srv["sudo_password"])
    if srv.get("winrm_password"):  srv["_winrm_password"] = decrypt(srv["winrm_password"])
    if srv.get("hv_secret_enc"):   srv["_hv_secret"]      = decrypt(srv["hv_secret_enc"])
    try:
        # SSH primarno, auto-fallback na WinRM za Windows ako SSH konekcija ne uspe
        from app.services.conn_dispatch import list_processes
        procs = await list_processes(srv)
        return {"osType": srv["os_type"], "processes": procs}
    except Exception as e:
        raise HTTPException(502, f"Ne mogu da dobijem listu procesa: {e}")


@router.get("/{tid}/servers/{sid}/vms")
async def server_vms(tid: str, sid: str, vm_type: str | None = None, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    srv = await fetchrow(
        "SELECT id, name, ip_address, is_docker_host FROM servers WHERE id=$1 AND tenant_id=$2 AND active=true", sid, tid)
    if not srv:
        raise HTTPException(404, "Server nije pronadjen")
    if vm_type in ("vm", "container"):
        rows = await fetch(
            """SELECT id, vm_id_on_host, name, power_state, cpu_cores, ram_mb, disk_gb,
                      disk_sizes_gb, guest_os, ip_address, vm_type, linked_server_id, last_seen_at, stack_name, ports,
                      (SELECT name FROM servers WHERE id = linked_server_id) AS linked_server_name
               FROM virtual_machines WHERE hypervisor_id=$1 AND vm_type=$2 ORDER BY name""", sid, vm_type)
    else:
        rows = await fetch(
            """SELECT id, vm_id_on_host, name, power_state, cpu_cores, ram_mb, disk_gb,
                      disk_sizes_gb, guest_os, ip_address, vm_type, linked_server_id, last_seen_at, stack_name, ports,
                      (SELECT name FROM servers WHERE id = linked_server_id) AS linked_server_name
               FROM virtual_machines WHERE hypervisor_id=$1 ORDER BY name""", sid)
    mon_rows = await fetch(
        "SELECT id, monitor_override FROM virtual_machines WHERE hypervisor_id=$1", sid)
    ov = {str(r["id"]): r["monitor_override"] for r in mon_rows}
    st_rows = await fetch(
        "SELECT stack_name, enabled FROM docker_stack_monitoring WHERE hypervisor_id=$1", sid)
    stack_mon = {r["stack_name"]: bool(r["enabled"]) for r in st_rows}
    vms_out = []
    for r in rows:
        d = dict(r)
        o = ov.get(str(d["id"]))
        d["monitor_override"] = o
        d["monitored"] = o if o is not None else stack_mon.get(d.get("stack_name") or "", False)
        vms_out.append(d)
    return {"hypervisorName": srv["name"], "isDockerHost": bool(srv["is_docker_host"]),
            "hypervisorIp": str(srv["ip_address"]) if srv["ip_address"] else None,
            "vms": vms_out, "stackMonitoring": stack_mon}


class MonitorToggle(BaseModel):
    enabled: bool


class StackMonitorToggle(BaseModel):
    stackName: str
    enabled: bool


@router.put("/{tid}/servers/{sid}/docker/stack-monitor")
async def set_stack_monitor(tid: str, sid: str, body: StackMonitorToggle, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_servers_manage")
    srv = await fetchrow(
        "SELECT id FROM servers WHERE id=$1 AND tenant_id=$2 AND active=true AND is_docker_host=true", sid, tid)
    if not srv:
        raise HTTPException(404, "Docker host nije pronadjen")
    from app.database import execute as _db_execute
    await _db_execute(
        """INSERT INTO docker_stack_monitoring (hypervisor_id, stack_name, enabled) VALUES ($1,$2,$3)
           ON CONFLICT (hypervisor_id, stack_name) DO UPDATE SET enabled=EXCLUDED.enabled""",
        sid, body.stackName, body.enabled)
    # prekidac stack-a vazi za sve njegove kontejnere: rucna odstupanja se brisu
    await _db_execute(
        "UPDATE virtual_machines SET monitor_override=NULL WHERE hypervisor_id=$1 AND stack_name=$2",
        sid, body.stackName)
    await log_event("server.docker_stack_monitor", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="server", resource_id=sid,
                    details={"stack": body.stackName, "enabled": body.enabled})
    return {"stackName": body.stackName, "enabled": body.enabled}


@router.put("/{tid}/servers/{sid}/vms/{vid}/monitor")
async def set_vm_monitor(tid: str, sid: str, vid: str, body: MonitorToggle, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_servers_manage")
    row = await fetchrow(
        """SELECT v.id, v.name, COALESCE(m.enabled, false) AS stack_enabled
           FROM virtual_machines v
           JOIN servers s ON s.id=v.hypervisor_id
           LEFT JOIN docker_stack_monitoring m
                  ON m.hypervisor_id=v.hypervisor_id AND m.stack_name=v.stack_name
           WHERE v.id=$1 AND v.hypervisor_id=$2 AND s.tenant_id=$3 AND s.active=true
                 AND v.vm_type='container'""", vid, sid, tid)
    if not row:
        raise HTTPException(404, "Kontejner nije pronadjen")
    # ako trazeno stanje odgovara stack-u, ne treba rucno odstupanje (NULL = nasledjuje)
    override = None if body.enabled == row["stack_enabled"] else body.enabled
    from app.database import execute as _db_execute
    await _db_execute("UPDATE virtual_machines SET monitor_override=$1 WHERE id=$2", override, vid)
    await log_event("server.docker_container_monitor", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="server", resource_id=sid,
                    details={"container": row["name"], "enabled": body.enabled})
    return {"id": vid, "enabled": body.enabled, "override": override}



# ── SSH kljucevi ──────────────────────────────────────────────────────────────

@router.get("/{tid}/ssh-keys")
async def list_keys(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_keys_manage")
    rows = await fetch(
        """SELECT id, name, description, public_key, key_type, fingerprint,
                  key_file_path, created_at, last_used_at,
                  (SELECT COUNT(*) FROM servers WHERE ssh_key_id=ssh_keys.id) AS usage_count
           FROM ssh_keys WHERE tenant_id=$1 ORDER BY name""", tid)
    return [dict(r) for r in rows]


@router.post("/{tid}/ssh-keys", status_code=201)
async def create_key(
    tid: str, req: Request,
    name: str = Form(...), description: str | None = Form(None),
    keyType: str = Form("ed25519"), keyFilePath: str | None = Form(None),
    privateKeyContent: str | None = Form(None), publicKeyContent: str | None = Form(None),
    privateKey: UploadFile | None = File(None), publicKey: UploadFile | None = File(None),
    user=Depends(get_current_user)
):
    await check_tenant_perm(tid, user, "perm_keys_manage")
    pk_enc = pub = fp = None
    if privateKey:
        pk_enc = encrypt((await privateKey.read()).decode())
    elif privateKeyContent:
        pk_enc = encrypt(privateKeyContent)
    elif not keyFilePath:
        raise HTTPException(400, "Potreban je kljuc ili putanja")
    if publicKey:
        pub = (await publicKey.read()).decode(); fp = ssh_fingerprint(pub)
    elif publicKeyContent:
        pub = publicKeyContent; fp = ssh_fingerprint(pub)
    try:
        row = await fetchrow(
            """INSERT INTO ssh_keys (tenant_id, name, description, public_key, private_key_enc,
                 key_type, fingerprint, key_file_path, created_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
               RETURNING id, name, description, public_key, key_type, fingerprint, key_file_path, created_at""",
            tid, name, _n(description), pub, pk_enc, keyType, fp, _n(keyFilePath), user["id"])
        await log_event("sshkey.create", user_id=user["id"], username=user.get("username"),
                        tenant_id=tid, ip_address=_ip(req),
                        resource_type="ssh_key", resource_id=str(row["id"]), details={"name": name})
        return dict(row)
    except Exception as e:
        if "unique" in str(e).lower(): raise HTTPException(409, "Kljuc vec postoji")
        raise HTTPException(500, str(e))


@router.delete("/{tid}/ssh-keys/{kid}")
async def delete_key(tid: str, kid: str, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_keys_manage")
    u = await fetchrow("SELECT COUNT(*) AS c FROM servers WHERE ssh_key_id=$1", kid)
    if u and int(u["c"]) > 0:
        raise HTTPException(409, f"Kljuc je u upotrebi na {u['c']} servera")
    row = await fetchrow("DELETE FROM ssh_keys WHERE id=$1 AND tenant_id=$2 RETURNING id, name", kid, tid)
    if not row: raise HTTPException(404, "Kljuc nije pronadjen")
    await log_event("sshkey.delete", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req),
                    resource_type="ssh_key", resource_id=kid, details={"name": row["name"]})
    return {"ok": True}
