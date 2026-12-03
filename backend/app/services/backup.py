# app/services/backup.py
import asyncio
import logging
import os
import subprocess
from datetime import datetime
from pathlib import Path

from app.config import get_settings
from app.database import fetchval, fetchrow, execute

# BACKUP_KEY_V1 (3.12.2026): novi format backupa *.smbak = tar arhiva sa
#   manifest.json -- format, verzija aplikacije, otisak ENCRYPTION_KEY-a
#   db.dump       -- pg_dump -Fc (kao ranije)
#   key.json      -- ENCRYPTION_KEY sifrovan BACKUP LOZINKOM (scrypt + AES-256-GCM)
# Server backup lozinku NE cuva: kad se lozinka podesi, ENCRYPTION_KEY se jednom
# "zamota" njome i cuva se samo taj omot (tabela backup_settings). Zato backup ne
# trazi lozinku pri pravljenju, a ukraden backup fajl bez lozinke ne otkriva tajne.
# Stari *.dump backupi (samo baza) i dalje mogu da se vrate.
import io, json, tarfile, tempfile, hashlib, base64 as _b64
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

SMBAK_FORMAT = "smbak/1"
_EXTS = (".dump", ".smbak")
_SCRYPT = {"n": 2**15, "r": 8, "p": 1}


def key_fingerprint(hex_key: str | None = None) -> str:
    """Kratak otisak ENCRYPTION_KEY-a (sha256, 16 hex) -- za poredjenje bez otkrivanja kljuca."""
    k = hex_key or get_settings().encryption_key
    return hashlib.sha256(bytes.fromhex(k)).hexdigest()[:16]


def _kdf(passphrase: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    return Scrypt(salt=salt, length=32, n=n, r=r, p=p).derive(passphrase.encode("utf-8"))


def wrap_key(passphrase: str) -> dict:
    """Sifruje trenutni ENCRYPTION_KEY backup lozinkom."""
    salt, nonce = os.urandom(16), os.urandom(12)
    k = _kdf(passphrase, salt, **_SCRYPT)
    ct = AESGCM(k).encrypt(nonce, get_settings().encryption_key.encode(), b"servermanager-backup-key")
    e = lambda b: _b64.b64encode(b).decode()
    return {"kdf": "scrypt", **_SCRYPT, "salt": e(salt), "nonce": e(nonce), "ct": e(ct),
            "keyFp": key_fingerprint()}


def unwrap_key(wrapped: dict, passphrase: str) -> str:
    d = lambda k: _b64.b64decode(wrapped[k])
    k = _kdf(passphrase, d("salt"), int(wrapped["n"]), int(wrapped["r"]), int(wrapped["p"]))
    try:
        key = AESGCM(k).decrypt(d("nonce"), d("ct"), b"servermanager-backup-key").decode()
    except Exception:
        raise ValueError("Pogresna backup lozinka")
    if len(key) != 64 or any(c not in "0123456789abcdefABCDEF" for c in key):
        raise ValueError("Kljuc iz backup-a nije ispravan")
    return key.lower()


async def get_backup_settings() -> dict | None:
    return await fetchrow(
        """SELECT b.wrapped_key, b.updated_at, u.username AS updated_by
             FROM backup_settings b LEFT JOIN users u ON u.id=b.updated_by WHERE b.id=1""")


async def set_backup_passphrase(passphrase: str, user_id: str):
    w = wrap_key(passphrase)
    await execute(
        """INSERT INTO backup_settings (id, wrapped_key, updated_at, updated_by)
           VALUES (1, $1::jsonb, NOW(), $2)
           ON CONFLICT (id) DO UPDATE SET wrapped_key=EXCLUDED.wrapped_key,
             updated_at=NOW(), updated_by=EXCLUDED.updated_by""",
        json.dumps(w), user_id)


def read_backup_info(path: Path) -> dict:
    """Sta backup fajl sadrzi -- za prikaz u listi i odluku da li restore trazi lozinku."""
    if path.suffix == ".dump":
        return {"format": "dump", "keyIncluded": False, "keyMatches": None, "appVersion": None}
    with tarfile.open(path, "r") as t:
        man = json.load(t.extractfile("manifest.json"))
    fp = man.get("keyFp")
    return {"format": man.get("format"), "keyIncluded": bool(man.get("keyIncluded")),
            "keyMatches": (fp == key_fingerprint()) if fp else None,
            "appVersion": man.get("appVersion")}


def read_wrapped_key(path: Path) -> dict:
    with tarfile.open(path, "r") as t:
        return json.load(t.extractfile("key.json"))

logger = logging.getLogger(__name__)

SCRIPTS_DIR = "/opt/servermanager/scripts"


def _backup_dir() -> Path:
    cfg = get_settings()
    p = Path(cfg.backup_dir)
    p.mkdir(parents=True, exist_ok=True)
    return p


async def create_backup() -> dict:
    """Pokreće pg_dump preko sudo-ograničenog skripta. Ceka da se zavrsi (obicno par sekundi)."""
    cfg = get_settings()
    st = await get_backup_settings()
    if not st or not st["wrapped_key"]:
        raise RuntimeError("Backup lozinka nije podesena -- bez nje backup ne moze da sadrzi "
                           "kljuc za sifrovanje (ENCRYPTION_KEY). Podesi je na stranici Backup.")
    wrapped = st["wrapped_key"]
    if isinstance(wrapped, str):
        wrapped = json.loads(wrapped)
    if wrapped.get("keyFp") != key_fingerprint():
        raise RuntimeError("Backup lozinka je podesena za drugi ENCRYPTION_KEY -- podesi je ponovo.")

    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    filename = f"servermanager_{ts}.smbak"
    final_path = _backup_dir() / filename
    out_path = _backup_dir() / f".work_{ts}.dump"

    proc = await asyncio.create_subprocess_exec(
        "sudo", f"{SCRIPTS_DIR}/backup_db.sh", str(out_path), cfg.pm2_user,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    stdout, stderr = await proc.communicate()

    if proc.returncode != 0:
        logger.error(f"Backup neuspesan: {stderr.decode()}")
        raise RuntimeError(f"Backup nije uspeo: {stderr.decode()[:300]}")

    def _pack():
        from app.version import __version__
        man = {"format": SMBAK_FORMAT, "appVersion": __version__,
               "createdAt": datetime.now().isoformat(), "keyIncluded": True,
               "keyFp": key_fingerprint()}
        tmp = final_path.with_name(final_path.name + ".tmp")
        try:
            with tarfile.open(tmp, "w") as t:   # bez kompresije -- pg_dump -Fc je vec kompresovan
                for name, data in (("manifest.json", json.dumps(man, indent=2).encode()),
                                   ("key.json", json.dumps(wrapped).encode())):
                    ti = tarfile.TarInfo(name); ti.size = len(data); ti.mtime = int(datetime.now().timestamp())
                    t.addfile(ti, io.BytesIO(data))
                t.add(out_path, arcname="db.dump")
            os.chmod(tmp, 0o640)
            tmp.rename(final_path)
        finally:
            out_path.unlink(missing_ok=True)
            tmp.unlink(missing_ok=True)
    await asyncio.get_event_loop().run_in_executor(None, _pack)

    size = final_path.stat().st_size if final_path.exists() else 0
    logger.info(f"Backup kreiran: {filename} ({size} bajtova)")
    return {"filename": filename, "sizeBytes": size, "createdAt": datetime.now().isoformat()}


def list_backups() -> list[dict]:
    d = _backup_dir()
    items = []
    files = [f for f in d.glob("servermanager_*") if f.suffix in _EXTS]
    for f in sorted(files, key=lambda x: x.stat().st_mtime, reverse=True):
        stat = f.stat()
        try:
            info = read_backup_info(f)
        except Exception:
            info = {"format": "invalid", "keyIncluded": False, "keyMatches": None, "appVersion": None}
        items.append({
            "filename": f.name,
            "sizeBytes": stat.st_size,
            "createdAt": datetime.fromtimestamp(stat.st_mtime).isoformat(),
            **info,
        })
    return items


def get_backup_path(filename: str) -> Path:
    # Sprecava path traversal — dozvoljena su samo imena fajlova iz naseg formata
    safe_name = os.path.basename(filename)
    if not safe_name.startswith("servermanager_") or not safe_name.endswith(_EXTS):
        raise ValueError("Neispravno ime backup fajla")
    path = _backup_dir() / safe_name
    if not path.exists():
        raise FileNotFoundError("Backup fajl nije pronadjen")
    return path


def delete_backup(filename: str):
    path = get_backup_path(filename)
    path.unlink()


async def save_uploaded_backup(filename: str, content: bytes) -> dict:
    safe_name = os.path.basename(filename or "")
    ext = ".smbak" if safe_name.endswith(".smbak") or content[257:262] == b"ustar" else ".dump"
    if not safe_name.endswith(ext):
        safe_name += ext
    if not safe_name.startswith("servermanager_"):
        safe_name = f"servermanager_uploaded_{datetime.now().strftime('%Y%m%d_%H%M%S')}{ext}"
    path = _backup_dir() / safe_name
    path.write_bytes(content)
    os.chmod(path, 0o640)
    try:
        info = read_backup_info(path)
        if ext == ".smbak" and info.get("format") != SMBAK_FORMAT:
            raise ValueError("nepoznat format")
    except Exception as e:
        path.unlink(missing_ok=True)
        raise ValueError(f"Fajl nije ispravan Server Manager backup ({e})")
    return {"filename": safe_name, "sizeBytes": len(content), "createdAt": datetime.now().isoformat()}


async def get_db_summary() -> dict:
    """Trenutno stanje baze — za upozorenje pre restore-a."""
    tables = {
        "tenants":  "SELECT COUNT(*) FROM tenants WHERE active=true",
        "servers":  "SELECT COUNT(*) FROM servers WHERE active=true",
        "users":    "SELECT COUNT(*) FROM users",
        "scripts":  "SELECT COUNT(*) FROM scripts",
        "executions": "SELECT COUNT(*) FROM executions",
        "sshKeys":  "SELECT COUNT(*) FROM ssh_keys",
    }
    out = {}
    for key, query in tables.items():
        try:
            out[key] = await fetchval(query)
        except Exception:
            out[key] = None
    return out


def prepare_key_file(path: Path, passphrase: str | None) -> str | None:
    """Za *.smbak ciji kljuc NIJE isti kao trenutni: otvara kljuc backup lozinkom i
    upisuje ga u privremeni fajl (0600) koji restore_db.sh procita, upise u .env i obrise.
    Vraca None kad kljuc nije potrebno menjati."""
    info = read_backup_info(path)
    if not info["keyIncluded"] or info["keyMatches"]:
        return None
    if not passphrase:
        raise ValueError("Ovaj backup je napravljen sa drugim kljucem za sifrovanje -- "
                         "unesi backup lozinku koja je vazila kad je backup napravljen.")
    key = unwrap_key(read_wrapped_key(path), passphrase)
    fd, kp = tempfile.mkstemp(prefix="sm_restore_key_", dir="/tmp")
    with os.fdopen(fd, "w") as f:
        f.write(key)
    os.chmod(kp, 0o600)
    return kp


def trigger_restore(filename: str, key_file: str | None = None):
    """Pokrece restore SKRIPT u pozadini (detached) — nastavlja da radi
    i posle sto ovaj (FastAPI) proces bude ugasen od strane same skripte.
    key_file = privremeni fajl sa ENCRYPTION_KEY iz backup-a (samo kad se razlikuje)."""
    cfg = get_settings()
    path = get_backup_path(filename)

    log_dir = Path(cfg.log_dir)
    log_dir.mkdir(parents=True, exist_ok=True)

    subprocess.Popen(
        ["sudo", f"{SCRIPTS_DIR}/restore_db.sh", str(path), cfg.pm2_user] + ([key_file] if key_file else []),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        start_new_session=True,  # odvaja od procesa roditelja — prezivljava gasenje FastAPI-ja
    )
    logger.info(f"Restore pokrenut u pozadini za: {filename}")
