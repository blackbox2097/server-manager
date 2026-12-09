# app/routers/alerts.py
from fastapi import APIRouter, HTTPException, Depends
from pydantic import BaseModel, EmailStr

from app.database import fetchrow, fetch, execute
from app.services.auth import get_current_user, check_tenant_perm
from app.services.notify import send_execution_report

router = APIRouter(prefix="/api/tenants", tags=["alerts"])


class AlertSettingsUp(BaseModel):
    alertsEnabled:            bool | None = None
    alertOnOffline:           bool | None = None
    alertOnRecovery:          bool | None = None
    alertOnWarning:           bool | None = None
    alertNetworkOffline:      bool | None = None
    alertNetworkRecovery:     bool | None = None
    alertNetworkWarning:      bool | None = None
    alertUpsOnBattery:        bool | None = None
    alertUpsOffline:          bool | None = None
    alertUpsRecovery:         bool | None = None
    alertUpsWarning:          bool | None = None
    alertNasOffline:          bool | None = None
    alertNasRecovery:         bool | None = None
    alertNasWarning:          bool | None = None
    alertNasPool:             bool | None = None
    alertNasEvents:           bool | None = None
    alertOnExecutionFailure:  bool | None = None
    alertOnExecutionReport:   bool | None = None


class RecipientIn(BaseModel):
    email: EmailStr
    language: str = "en"   # I18N_V1: jezik mejlova za ovog primaoca


class RecipientUp(BaseModel):
    language: str


_LANGS = ("en", "sr")   # I18N_V1


# ── Podesavanja alarma ───────────────────────────────────────────────────────

@router.get("/{tid}/alert-settings")
async def get_alert_settings(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    row = await fetchrow(
        """SELECT alerts_enabled, alert_on_offline, alert_on_recovery, alert_on_warning,
                  alert_network_offline, alert_network_recovery, alert_network_warning,
                  alert_ups_on_battery, alert_ups_offline, alert_ups_recovery, alert_ups_warning,
                  alert_nas_offline, alert_nas_recovery, alert_nas_warning, alert_nas_pool, alert_nas_events,
                  alert_on_execution_failure, alert_on_execution_report
           FROM tenants WHERE id=$1""", tid)
    if not row:
        raise HTTPException(404, "Tenant nije pronadjen")
    return dict(row)


@router.put("/{tid}/alert-settings")
async def update_alert_settings(tid: str, body: AlertSettingsUp, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_servers_manage")
    row = await fetchrow(
        """UPDATE tenants SET
             alerts_enabled             = COALESCE($1, alerts_enabled),
             alert_on_offline           = COALESCE($2, alert_on_offline),
             alert_on_recovery          = COALESCE($3, alert_on_recovery),
             alert_on_warning           = COALESCE($4, alert_on_warning),
             alert_network_offline      = COALESCE($5, alert_network_offline),
             alert_network_recovery     = COALESCE($6, alert_network_recovery),
             alert_network_warning      = COALESCE($7, alert_network_warning),
             alert_on_execution_failure = COALESCE($8, alert_on_execution_failure),
             alert_on_execution_report  = COALESCE($9, alert_on_execution_report),
             alert_ups_on_battery       = COALESCE($10, alert_ups_on_battery),
             alert_ups_offline          = COALESCE($11, alert_ups_offline),
             alert_ups_recovery         = COALESCE($12, alert_ups_recovery),
             alert_ups_warning          = COALESCE($13, alert_ups_warning),
             alert_nas_offline          = COALESCE($15, alert_nas_offline),
             alert_nas_recovery         = COALESCE($16, alert_nas_recovery),
             alert_nas_warning          = COALESCE($17, alert_nas_warning),
             alert_nas_pool             = COALESCE($18, alert_nas_pool),
             alert_nas_events           = COALESCE($19, alert_nas_events)
           WHERE id=$14
           RETURNING alerts_enabled, alert_on_offline, alert_on_recovery, alert_on_warning,
                     alert_network_offline, alert_network_recovery, alert_network_warning,
                  alert_ups_on_battery, alert_ups_offline, alert_ups_recovery, alert_ups_warning,
                  alert_nas_offline, alert_nas_recovery, alert_nas_warning, alert_nas_pool, alert_nas_events,
                     alert_on_execution_failure, alert_on_execution_report""",
        body.alertsEnabled, body.alertOnOffline, body.alertOnRecovery, body.alertOnWarning,
        body.alertNetworkOffline, body.alertNetworkRecovery, body.alertNetworkWarning,
        body.alertOnExecutionFailure, body.alertOnExecutionReport,
        body.alertUpsOnBattery, body.alertUpsOffline, body.alertUpsRecovery, body.alertUpsWarning,
        tid, body.alertNasOffline, body.alertNasRecovery, body.alertNasWarning,
        body.alertNasPool, body.alertNasEvents)
    if not row:
        raise HTTPException(404, "Tenant nije pronadjen")
    return dict(row)


# ── Primaoci ──────────────────────────────────────────────────────────────────

@router.get("/{tid}/alert-recipients")
async def list_recipients(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch(
        "SELECT id, email, active, created_at, language FROM alert_recipients WHERE tenant_id=$1 ORDER BY email", tid)
    return [dict(r) for r in rows]


@router.post("/{tid}/alert-recipients", status_code=201)
async def add_recipient(tid: str, body: RecipientIn, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_servers_manage")
    if body.language not in _LANGS:
        raise HTTPException(400, "Nepoznat jezik")
    try:
        row = await fetchrow(
            """INSERT INTO alert_recipients (tenant_id, email, created_by, language)
               VALUES ($1,$2,$3,$4) RETURNING id, email, active, created_at, language""",
            tid, str(body.email), user["id"], body.language)
        return dict(row)
    except Exception as e:
        if "unique" in str(e).lower():
            raise HTTPException(409, "Ova email adresa je vec dodata")
        raise HTTPException(500, str(e))


@router.put("/{tid}/alert-recipients/{rid}")
async def update_recipient(tid: str, rid: str, body: RecipientUp, user=Depends(get_current_user)):
    """I18N_V1: promena jezika mejlova za primaoca."""
    await check_tenant_perm(tid, user, "perm_servers_manage")
    if body.language not in _LANGS:
        raise HTTPException(400, "Nepoznat jezik")
    row = await fetchrow(
        """UPDATE alert_recipients SET language=$3 WHERE id=$1 AND tenant_id=$2
           RETURNING id, email, active, created_at, language""", rid, tid, body.language)
    if not row:
        raise HTTPException(404, "Primalac nije pronadjen")
    return dict(row)


@router.delete("/{tid}/alert-recipients/{rid}")
async def delete_recipient(tid: str, rid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_servers_manage")
    row = await fetchrow(
        "DELETE FROM alert_recipients WHERE id=$1 AND tenant_id=$2 RETURNING id", rid, tid)
    if not row:
        raise HTTPException(404, "Primalac nije pronadjen")
    return {"ok": True}


# ── Rucno slanje izvestaja o izvrsavanju ─────────────────────────────────────

@router.post("/{tid}/executions/{eid}/send-report")
async def manual_send_report(tid: str, eid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    try:
        await send_execution_report(eid, tid)
        return {"ok": True}
    except ValueError as e:
        raise HTTPException(400, str(e))
