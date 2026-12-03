# app/routers/backup.py
from fastapi import APIRouter, HTTPException, Depends, UploadFile, File, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.services.auth import require_superadmin
from app.services.audit import log_event
from app.services import backup as backup_svc

router = APIRouter(prefix="/api/admin/backup", tags=["backup"])


def _ip(req: Request) -> str | None:
    return req.client.host if req.client else None


@router.get("")
async def list_backups(user=Depends(require_superadmin)):
    return backup_svc.list_backups()


@router.post("", status_code=201)
async def create_backup(req: Request, user=Depends(require_superadmin)):
    try:
        result = await backup_svc.create_backup()
    except Exception as e:
        raise HTTPException(500, str(e))
    await log_event("backup.create", user_id=user["id"], username=user.get("username"),
                    ip_address=_ip(req), resource_type="backup", resource_id=result["filename"],
                    details={"sizeBytes": result["sizeBytes"]})
    return result


# BACKUP_KEY_V1: backup lozinka (stiti ENCRYPTION_KEY u backup fajlu)
@router.get("/settings")
async def backup_settings(user=Depends(require_superadmin)):
    import json as _json
    st = await backup_svc.get_backup_settings()
    w = st["wrapped_key"] if st else None
    if isinstance(w, str):
        w = _json.loads(w)
    return {
        "passphraseSet": bool(w),
        "keyMatches": (w.get("keyFp") == backup_svc.key_fingerprint()) if w else None,
        "updatedAt": st["updated_at"].isoformat() if st and st["updated_at"] else None,
        "updatedBy": st["updated_by"] if st else None,
    }


class PassphraseReq(BaseModel):
    accountPassword: str = ""
    passphrase: str


@router.put("/settings")
async def set_backup_passphrase(body: PassphraseReq, req: Request, user=Depends(require_superadmin)):
    from app.database import fetchrow
    from app.services.auth import verify_password
    if len(body.passphrase) < 12:
        raise HTTPException(400, "Backup lozinka mora imati najmanje 12 karaktera")
    row = await fetchrow("SELECT password_hash, auth_type FROM users WHERE id=$1", user["id"])
    if row and row["auth_type"] != "ldap" and not verify_password(body.accountPassword, row["password_hash"]):
        raise HTTPException(400, "Lozinka tvog naloga nije ispravna")
    await backup_svc.set_backup_passphrase(body.passphrase, user["id"])
    await log_event("backup.passphrase_set", user_id=user["id"], username=user.get("username"),
                    ip_address=_ip(req), resource_type="backup")
    return {"ok": True}


@router.get("/summary")
async def db_summary(user=Depends(require_superadmin)):
    return await backup_svc.get_db_summary()


@router.get("/{filename}/download")
async def download_backup(filename: str, user=Depends(require_superadmin)):
    try:
        path = backup_svc.get_backup_path(filename)
    except (ValueError, FileNotFoundError) as e:
        raise HTTPException(404, str(e))
    return FileResponse(path, filename=filename, media_type="application/octet-stream")


@router.delete("/{filename}")
async def delete_backup(filename: str, req: Request, user=Depends(require_superadmin)):
    try:
        backup_svc.delete_backup(filename)
    except (ValueError, FileNotFoundError) as e:
        raise HTTPException(404, str(e))
    await log_event("backup.delete", user_id=user["id"], username=user.get("username"),
                    ip_address=_ip(req), resource_type="backup", resource_id=filename)
    return {"ok": True}


@router.post("/upload", status_code=201)
async def upload_backup(req: Request, file: UploadFile = File(...), user=Depends(require_superadmin)):
    content = await file.read()
    if len(content) < 100:
        raise HTTPException(400, "Fajl deluje prazan ili nevalidan")
    try:
        result = await backup_svc.save_uploaded_backup(file.filename, content)
    except ValueError as e:
        raise HTTPException(400, str(e))
    await log_event("backup.upload", user_id=user["id"], username=user.get("username"),
                    ip_address=_ip(req), resource_type="backup", resource_id=result["filename"],
                    details={"sizeBytes": result["sizeBytes"], "originalName": file.filename})
    return result


class RestoreConfirm(BaseModel):
    confirmText: str
    passphrase: str | None = None


@router.post("/{filename}/restore")
async def restore_backup(filename: str, body: RestoreConfirm, req: Request, user=Depends(require_superadmin)):
    if body.confirmText != "RESTORE":
        raise HTTPException(400, 'Potrebno je uneti tacno "RESTORE" da potvrdis ovu akciju')
    try:
        path = backup_svc.get_backup_path(filename)
    except (ValueError, FileNotFoundError) as e:
        raise HTTPException(404, str(e))
    try:
        key_file = backup_svc.prepare_key_file(path, body.passphrase)
    except ValueError as e:
        raise HTTPException(400, str(e))

    await log_event("backup.restore", user_id=user["id"], username=user.get("username"),
                    ip_address=_ip(req), resource_type="backup", resource_id=filename,
                    details={"warning": "Baza je vracena na stanje iz backup-a, aplikacija je restartovana",
                             "keyReplaced": bool(key_file)})

    backup_svc.trigger_restore(filename, key_file)
    return {"ok": True, "message": "Restore pokrenut — aplikacija ce biti nedostupna par minuta"}
