# app/services/patch_os.py
# PATCHING_V1 (2.12.2026): komande, parseri i dijagnoza po OS familiji -- bez I/O-a.
# Logika za Linux preuzeta i prilagodjena iz InfraLoom-a (github.com/Krajcara/InfraLoom,
# MIT licenca, Copyright (c) 2026 Krajcara): patchService.js, patchInspect.js,
# patchDiagnosis.js, detachedRun.js.
# Razlike: do servera se ide direktno SSH-om (ne preko hipervizora); apt koristi
# --with-new-pkgs (inace se novi kernel "zadrzi"); moze se izabrati podskup paketa;
# Windows instalacija ide kroz scheduled task pod SYSTEM-om (iz SSH sesije
# Windows Update downloader vraca 0x80070005).
import re

PKG_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9+._:~-]{0,200}$")
WIN_ID_RE = re.compile(r"^[0-9a-fA-F-]{36}$")

# ── detekcija OS-a (Linux) ────────────────────────────────────────────────────
DETECT_LINUX = (
    "if [ -f /etc/debian_version ]; then echo debian; "
    "elif [ -f /etc/redhat-release ]; then echo rhel; "
    "elif [ -f /etc/alpine-release ]; then echo alpine; else echo unknown; fi"
)

# ── provera (dry-run) ─────────────────────────────────────────────────────────
CHECK = {
    "debian": "export DEBIAN_FRONTEND=noninteractive; apt-get update -qq 2>&1; "
              "apt-get -s -o Debug::NoLocking=1 upgrade --with-new-pkgs 2>&1",
    "rhel": "(command -v dnf >/dev/null && dnf -q check-update || yum -q check-update) 2>&1; true",
    "alpine": "apk update -q 2>&1; apk upgrade --simulate 2>&1",
}

# Windows: pretraga radi i iz SSH sesije (WSUS politika servera se postuje).
# Jedna linija po azuriranju: UPD|<UpdateID>|<KB>|<MB>|<security 0/1>|<reboot 0/1>|<naslov>
CHECK_WINDOWS = r"""
$ErrorActionPreference = 'Stop'
try {
  $s = New-Object -ComObject Microsoft.Update.Session
  $s.ClientApplicationID = 'ServerManager'
  $sr = $s.CreateUpdateSearcher()
  Write-Output 'Trazim azuriranja (Windows Update / WSUS)...'
  $r = $sr.Search("IsInstalled=0 and Type='Software' and IsHidden=0")
  Write-Output "Pretraga zavrsena: ResultCode=$($r.ResultCode), azuriranja: $($r.Updates.Count)"
  foreach ($u in $r.Updates) {
    $kb = if ($u.KBArticleIDs.Count -gt 0) { 'KB' + $u.KBArticleIDs.Item(0) } else { '' }
    $sec = 0; foreach ($c in $u.Categories) { if ($c.Name -match 'Security') { $sec = 1 } }
    $rb = if ($u.InstallationBehavior.RebootBehavior -gt 0) { 1 } else { 0 }
    $mb = [math]::Round($u.MaxDownloadSize / 1MB, 1)
    $t = ($u.Title -replace '[\r\n|]', ' ')
    Write-Output ("UPD|{0}|{1}|{2}|{3}|{4}|{5}" -f $u.Identity.UpdateID, $kb, $mb, $sec, $rb, $t)
  }
} catch {
  Write-Output "___SEARCH_FAILED___ $($_.Exception.Message)"
}
$p = (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') -or
     (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending')
Write-Output ("REBOOT:" + $(if ($p) { 'yes' } else { 'no' }))
Write-Output 'INSPECT_DONE'
"""


def parse_debian_check(out: str) -> tuple[list[dict], list[str]]:
    """apt-get -s upgrade: 'Inst ime [stara] (nova izvor [arch])'; novi paket nema [stara]."""
    pkgs, seen = [], set()
    for m in re.finditer(r"^Inst\s+(\S+)(?:\s+\[([^\]]*)\])?\s+\((\S+)\s*([^\[\)]*)", out, re.M):
        name = m.group(1)
        if name in seen:
            continue
        seen.add(name)
        repo = (m.group(4) or "").strip()
        pkgs.append({"name": name, "current": m.group(2) or None, "new": m.group(3),
                     "security": "security" in repo.lower(), "isNew": not m.group(2),
                     "source": repo or None})
    held = []
    hm = re.search(r"The following packages have been kept back:\n((?:\s+.+\n?)+)", out)
    if hm:
        held = hm.group(1).split()
    return pkgs, held


def parse_rhel_check(out: str) -> tuple[list[dict], list[str]]:
    pkgs = []
    for line in out.splitlines():
        m = re.match(r"^(\S+)\.(\S+)\s+(\S+)\s+(\S+)\s*$", line)
        if m and not line.startswith(("Last metadata", "Obsoleting", "Security:")):
            pkgs.append({"name": m.group(1), "current": None, "new": m.group(3),
                         "security": False, "isNew": False, "source": m.group(4)})
    return pkgs, []


def parse_alpine_check(out: str) -> tuple[list[dict], list[str]]:
    pkgs = []
    for m in re.finditer(r"^(?:\(\d+/\d+\)\s+)?Upgrading\s+(\S+)\s+\((\S+)\s*->\s*([^)\s]+)\)", out, re.M):
        pkgs.append({"name": m.group(1), "current": m.group(2), "new": m.group(3),
                     "security": False, "isNew": False, "source": None})
    return pkgs, []


def parse_windows_check(out: str) -> tuple[list[dict], list[str]]:
    pkgs = []
    for line in out.splitlines():
        parts = line.strip().split("|", 6)
        if len(parts) == 7 and parts[0] == "UPD" and WIN_ID_RE.match(parts[1]):
            try:
                mb = float(parts[3].replace(",", "."))
            except ValueError:
                mb = None
            pkgs.append({"name": parts[6].strip(), "id": parts[1], "kb": parts[2] or None,
                         "sizeMb": mb, "security": parts[4] == "1", "reboot": parts[5] == "1",
                         "current": None, "new": parts[2] or None, "isNew": False, "source": None})
    return pkgs, []


PARSERS = {"debian": parse_debian_check, "rhel": parse_rhel_check,
           "alpine": parse_alpine_check, "windows": parse_windows_check}

# ── stanje pre/posle (Linux): ko drzi apt lock, koji automatski updateri rade, treba li restart ──
UPDATER_UNITS = ["unattended-upgrades.service", "packagekit.service",
                 "apt-daily.timer", "apt-daily-upgrade.timer"]

_PREFLIGHT = "; ".join([
    "for u in " + " ".join(UPDATER_UNITS) + "; do s=$(systemctl is-active $u 2>/dev/null); "
    "case \"$s\" in active) echo \"SVC:$u\";; esac; done",
    "lslocks -n -r -o PID,COMMAND,PATH 2>/dev/null | while read pid cmd path; do case \"$path\" in "
    "/var/lib/dpkg/lock*|/var/lib/apt/lists/lock|/var/cache/apt/archives/lock) "
    "echo \"LOCK:$pid:$cmd\";; esac; done",
])
_REBOOT_DEBIAN = "; ".join([
    "run=$(uname -r)",
    "if [ -f /var/run/reboot-required ]; then echo \"REBOOT:yes\"; [ -f /var/run/reboot-required.pkgs ] "
    "&& sort -u /var/run/reboot-required.pkgs | head -20 | sed \"s/^/PKG:/\"",
    "else fl=${run#*-}; fl=${fl#*-}; latest=$(ls /boot/vmlinuz-*-$fl 2>/dev/null | sed \"s|.*/vmlinuz-||\" "
    "| sort -V | tail -1); if [ -n \"$latest\" ] && [ \"$latest\" != \"$run\" ]; then echo \"REBOOT:yes\"; "
    "echo \"PKG:kernel $latest instaliran, radi $run\"; else echo \"REBOOT:no\"; fi; fi",
])
_REBOOT_RHEL = ("if command -v needs-restarting >/dev/null 2>&1; then needs-restarting -r >/dev/null 2>&1; "
                "rc=$?; if [ $rc -eq 1 ]; then echo \"REBOOT:yes\"; elif [ $rc -eq 0 ]; then echo \"REBOOT:no\"; "
                "else echo \"REBOOT:unknown\"; fi; else echo \"REBOOT:unknown\"; fi")
INSPECT = {
    "debian": f"{_PREFLIGHT}; {_REBOOT_DEBIAN}; echo INSPECT_DONE",
    "rhel": f"{_REBOOT_RHEL}; echo INSPECT_DONE",
}


def parse_inspect(out: str) -> dict:
    r = {"complete": "INSPECT_DONE" in (out or ""), "locks": [], "updaters": [],
         "reboot": None, "rebootPackages": []}
    seen = set()
    for raw in (out or "").splitlines():
        l = raw.strip()
        if l.startswith("SVC:"):
            u = l[4:]
            if u in UPDATER_UNITS and u not in r["updaters"]:
                r["updaters"].append(u)
        elif l.startswith("LOCK:"):
            _, pid, *rest = l.split(":")
            if pid not in seen:
                seen.add(pid)
                r["locks"].append({"pid": pid, "name": ":".join(rest) or "?"})
        elif l.startswith("REBOOT:"):
            v = l[7:]
            r["reboot"] = True if v == "yes" else False if v == "no" else None
        elif l.startswith("PKG:"):
            r["rebootPackages"].append(l[4:])
    return r


def units_command(verb: str, units: list[str]) -> str:
    ok = [u for u in dict.fromkeys(units) if u in UPDATER_UNITS]
    if not ok:
        raise ValueError("Nema poznatih updater jedinica")
    return f"systemctl {verb} {' '.join(ok)}"


# ── primena ───────────────────────────────────────────────────────────────────
# Debian: bez terminala dpkg ne sme da stane na pitanju o konfiguraciji (confdef/confold),
# a ako ga je raniji prekinut run ostavio polu-konfigurisanog -- prvo se popravlja.
_DEB_HEAD = [
    "export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a",
    'O="-o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold -o DPkg::Lock::Timeout=120"',
    'if [ -n "$(dpkg --audit 2>/dev/null)" ] || ls /var/lib/dpkg/updates 2>/dev/null | grep -q "^[0-9][0-9]*$"',
    'then echo "[ServerManager] dpkg je ostao polu-konfigurisan posle prekinutog rada -- prvo popravka (dpkg --configure -a)"',
    'dpkg --force-confdef --force-confold --configure -a 2>&1 && apt-get -y -f $O install 2>&1 || { echo "___EXIT_$?___"; exit 1; }',
    "fi",
    "apt-get update -qq 2>&1",
]


def apply_command(family: str, packages: list[str] | None) -> str:
    """packages=None -> sve; inace samo izabrani (imena se proveravaju)."""
    if packages is not None:
        bad = [p for p in packages if not PKG_NAME_RE.match(p)]
        if bad or not packages:
            raise ValueError(f"Neispravno ime paketa: {bad[:3]}")
    names = " ".join(packages or [])
    if family == "debian":
        step = ("apt-get -y $O upgrade --with-new-pkgs 2>&1" if packages is None
                else f"apt-get -y $O install --only-upgrade {names} 2>&1")
        return "; ".join(_DEB_HEAD + [step, 'echo "___EXIT_$?___"'])
    if family == "rhel":
        tgt = f" {names}" if packages else ""
        return f'(command -v dnf >/dev/null && dnf -y upgrade{tgt} || yum -y upgrade{tgt}) 2>&1; echo "___EXIT_$?___"'
    if family == "alpine":
        step = "apk upgrade 2>&1" if packages is None else f"apk add -u {names} 2>&1"
        return f'apk update -q 2>&1; {step}; echo "___EXIT_$?___"'
    raise ValueError(f"Nepodrzana OS familija: {family}")


def windows_apply_script(run_id: str, ids: list[str] | None, log_path: str, rc_path: str) -> str:
    """Skripta koju pokrece scheduled task pod SYSTEM-om; pise log i rc fajl."""
    if ids is not None:
        bad = [i for i in ids if not WIN_ID_RE.match(i)]
        if bad or not ids:
            raise ValueError("Neispravan ID azuriranja")
    id_list = ",".join(f"'{i}'" for i in (ids or []))
    return f"""$ErrorActionPreference = 'Stop'
$log = '{log_path}'; $rcf = '{rc_path}'
$enc = New-Object System.Text.UTF8Encoding($false)
function L($m) {{ [IO.File]::AppendAllText($log, ("[{{0}}] {{1}}`r`n" -f (Get-Date -Format 'HH:mm:ss'), $m), $enc) }}
$code = 1
try {{
  $ids = @({id_list})
  L 'Server Manager: Windows Update (SYSTEM), run {run_id}'
  $s = New-Object -ComObject Microsoft.Update.Session
  $s.ClientApplicationID = 'ServerManager'
  $sr = $s.CreateUpdateSearcher()
  L 'Trazim azuriranja...'
  $r = $sr.Search("IsInstalled=0 and Type='Software' and IsHidden=0")
  $coll = New-Object -ComObject Microsoft.Update.UpdateColl
  foreach ($u in $r.Updates) {{
    if ($ids.Count -eq 0 -or $ids -contains $u.Identity.UpdateID) {{
      if (-not $u.EulaAccepted) {{ $u.AcceptEula() }}
      [void]$coll.Add($u); L "Na listi: $($u.Title)"
    }}
  }}
  if ($coll.Count -eq 0) {{ L 'Nema azuriranja za instalaciju'; $code = 0 }}
  else {{
    L "Preuzimam $($coll.Count) azuriranja..."
    $d = $s.CreateUpdateDownloader(); $d.Updates = $coll; $dr = $d.Download()
    L "Preuzimanje zavrseno: ResultCode=$($dr.ResultCode)"
    $inst = New-Object -ComObject Microsoft.Update.UpdateColl
    for ($k = 0; $k -lt $coll.Count; $k++) {{ if ($coll.Item($k).IsDownloaded) {{ [void]$inst.Add($coll.Item($k)) }} else {{ L "NIJE PREUZETO: $($coll.Item($k).Title)" }} }}
    if ($inst.Count -eq 0) {{ L 'Nijedno azuriranje nije preuzeto'; $code = 1 }}
    else {{
      L "Instaliram $($inst.Count) azuriranja..."
      $i = $s.CreateUpdateInstaller(); $i.Updates = $inst; $ir = $i.Install()
      for ($k = 0; $k -lt $inst.Count; $k++) {{
        $x = $ir.GetUpdateResult($k)
        L ("  {{0}} -> ResultCode={{1}} HResult=0x{{2:X8}}" -f $inst.Item($k).Title, $x.ResultCode, $x.HResult)
      }}
      L "Instalacija zavrsena: ResultCode=$($ir.ResultCode)"
      if ($ir.RebootRequired) {{ L 'REBOOT_REQUIRED' }}
      $code = if ($ir.ResultCode -eq 2) {{ 0 }} elseif ($ir.ResultCode -eq 3) {{ 2 }} else {{ 1 }}
      if ($inst.Count -lt $coll.Count -and $code -eq 0) {{ $code = 2 }}
    }}
  }}
}} catch {{
  L ("GRESKA: {{0}} (HResult=0x{{1:X8}})" -f $_.Exception.Message, $_.Exception.HResult)
  $code = 1
}}
L "___EXIT_${{code}}___"
[IO.File]::WriteAllText($rcf, "$code", $enc)
"""


# ── dijagnoza neuspelog rada ──────────────────────────────────────────────────
def diagnose(output: str) -> dict | None:
    """Iz izlaza neuspelog rada izvlaci uzrok u jednoj recenici + savet. None ako nista ne prepozna."""
    t = (output or "")[-60000:]
    m = re.search(r"Could not get lock (\S+?)\.?\s+It is held by process (\d+) \(([^)]+)\)", t)
    if m:
        return {"code": "lock", "title": "Radio je drugi package manager",
                "detail": f"{m.group(3)} (PID {m.group(2)}) drzi {m.group(1)}",
                "hint": "Server Manager ceka do 10 minuta pre pocetka. Ako se ponavlja, ukljuci 'Pauziraj automatske updatere'. apt/dpkg se nikad ne ubija -- to je ono sto kvari bazu paketa."}
    if re.search(r"Unable to acquire the dpkg (frontend )?lock", t):
        return {"code": "lock", "title": "Radio je drugi package manager", "detail": None,
                "hint": "Pokreni ponovo za par minuta ili ukljuci 'Pauziraj automatske updatere'."}
    if "dpkg was interrupted" in t:
        return {"code": "dpkg_interrupted", "title": "dpkg je ostao u prekinutom stanju", "detail": None,
                "hint": "Server Manager automatski pokusava 'dpkg --configure -a'. Ako i dalje ne prolazi, pokreni to na serveru i procitaj prvu gresku."}
    m = (re.search(r'invoke-rc\.d: initscript (\S+), action "(?:re)?start" failed', t)
         or re.search(r"Job for (\S+?)\.service failed", t))
    if m:
        svc = m.group(1)
        return {"code": "service_restart", "title": f'Servis "{svc}" nije hteo da se podigne tokom azuriranja',
                "detail": svc,
                "hint": f'Na serveru: "systemctl status {svc}" i "journalctl -xeu {svc}". Obicno ga nesto sprecava (zaglavljen proces, zauzet port, losa konfiguracija).'}
    m = re.search(r"dpkg: error processing package (\S+)", t)
    if m:
        why = re.search(r"(?:pre|post)-(?:installation|removal) script (?:subprocess )?returned error exit status (\d+)", t)
        return {"code": "package_error", "title": f'Paket "{m.group(1)}" nije uspeo da se instalira',
                "detail": f"skripta paketa je izasla sa statusom {why.group(1)}" if why else None,
                "hint": "Procitaj linije iznad greske u konzoli; skripta obicno kaze sta nije mogla. Popravi to na serveru, pa 'dpkg --configure -a' i ponovo azuriranje."}
    if "No space left on device" in t or "0x80070070" in t.upper():
        return {"code": "disk_full", "title": "Serveru je ponestalo prostora na disku", "detail": None,
                "hint": "Oslobodi prostor (apt-get clean, stari kerneli, prosiri disk) i pokreni ponovo."}
    if re.search(r"NO_PUBKEY|is not signed|does not have a Release file|is not valid yet|Clearsigned file isn.t valid|signatures couldn.t be verified", t):
        d = re.search(r"(NO_PUBKEY \S+|Release file for \S+)", t)
        return {"code": "repository", "title": "Repozitorijum ne moze da se verifikuje",
                "detail": d.group(1) if d else None,
                "hint": "Nedostaje kljuc za potpis, repozitorijum vise nije podrzan ili je pogresno vreme na serveru ('not valid yet'). Prvo proveri datum i vreme."}
    m = re.search(r"(Temporary failure resolving '([^']+)'|Could not resolve '([^']+)'|Failed to fetch (\S+)|Connection timed out|Unable to connect to (\S+))", t)
    if m or re.search(r"0x8024402C|0x80072EE2|0x80072EFD|0x8024401C", t, re.I):
        return {"code": "network", "title": "Server ne moze da dodje do izvora azuriranja",
                "detail": (m and (m.group(2) or m.group(3) or m.group(4) or m.group(5))) or None,
                "hint": "Proveri DNS, gateway/firewall i proxy na serveru (za Windows i WSUS adresu), pa pokreni ponovo."}
    if re.search(r"Unmet dependencies|held broken packages|apt --fix-broken install", t):
        return {"code": "broken_packages", "title": "Paketi su u pokvarenom ili zadrzanom stanju", "detail": None,
                "hint": "Na serveru pokreni 'apt-get -f install' i procitaj sta kaze; ukloni ili otpusti paket na koji se zali."}
    if re.search(r"0x80070005", t):
        return {"code": "access_denied", "title": "Windows Update je odbio pristup (0x80070005)", "detail": None,
                "hint": "Instalacija ide kroz scheduled task pod SYSTEM-om; proveri da SSH korisnik sme da pravi zakazane zadatke (clan Administrators)."}
    if re.search(r"0x80240022|0x8024200D|0x80073712", t, re.I):
        return {"code": "windows_update", "title": "Windows Update nije uspeo da instalira azuriranje", "detail": None,
                "hint": "Na serveru: 'DISM /Online /Cleanup-Image /RestoreHealth' pa 'sfc /scannow', zatim pokreni ponovo."}
    if "timed out" in t.lower() or "isteklo vreme" in t.lower():
        return {"code": "timeout", "title": "Isteklo je vreme", "detail": None,
                "hint": "Server mozda jos radi -- proveri ga pre nego sto pokrenes novo azuriranje."}
    return None
