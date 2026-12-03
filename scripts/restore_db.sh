#!/usr/bin/env bash
# scripts/restore_db.sh — vraca bazu iz backup fajla i restartuje aplikaciju
# Poziva se preko sudo sa aplikacionog korisnika (sudoers: samo ovaj skript).
# Argumenti: $1 = putanja backup fajla (*.dump ili *.smbak), $2 = aplikacioni korisnik (za pm2 komande),
#            $3 = (opciono) privremeni fajl sa ENCRYPTION_KEY iz backup-a -- upisuje se u .env
# BACKUP_KEY_V1:      *.smbak = tar (manifest.json + key.json + db.dump)
# RESTORE_DETACH_V1:  skripta se odvaja od aplikacije (pm2 stop bi je inace ubio zajedno sa aplikacijom)
# RESTORE_V2 (3.12.2026):
#   - stanje za ekran napretka u /var/lib/servermanager/status/restore.json (nginx: /restore-status.json)
#   - sigurnosna kopija trenutne baze pre brisanja; ako restore ne uspe -> automatski vraca nju
#   - baza se PRVO potpuno isprazni (pg_restore --clean ne brise objekte kojih nema u backup-u,
#     npr. novije tabele sa stranim kljucevima -> "cannot drop ... other objects depend on it")
#   - posle vracanja se pokrece backend/schema.sql -> backup starije verzije dobija trenutnu semu
set -euo pipefail

# ── odvajanje od aplikacije (RESTORE_DETACH_V1) ──────────────────────────────
if [[ -z "${SM_RESTORE_DETACHED:-}" ]]; then
    if command -v systemd-run >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
        systemd-run --quiet --collect --unit "sm-restore-$(date +%s)" \
            --setenv=SM_RESTORE_DETACHED=1 /bin/bash "$(readlink -f "$0")" "$@" && exit 0
    fi
    SM_RESTORE_DETACHED=1 setsid --fork /bin/bash "$(readlink -f "$0")" "$@" </dev/null >/dev/null 2>&1
    sleep 1   # da se novi proces sigurno odvoji pre nego sto sudo (use_pty) pocisti svoju grupu procesa
    exit 0
fi

BACKUP_FILE="${1:?Nedostaje putanja backup fajla}"
APP_USER="${2:?Nedostaje aplikacioni korisnik}"
KEY_FILE="${3:-}"
APP_DIR="/opt/servermanager"
ENV_FILE="/etc/servermanager/.env"
SCHEMA_SQL="${APP_DIR}/backend/schema.sql"
LOG="/var/log/servermanager/restore.log"
STATUS_DIR="/var/lib/servermanager/status"
STATUS="${STATUS_DIR}/restore.json"
TS=$(date +%Y%m%d_%H%M%S)
SAFETY="/var/backups/servermanager/servermanager_pre_restore_${TS}.dump"
STEPS=8
STARTED=$(date -Is)
DROPPED=0

DB_NAME=$(grep -E '^DB_NAME=' "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-); DB_NAME=${DB_NAME:-servermanager}
DB_USER=$(grep -E '^DB_USER=' "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-); DB_USER=${DB_USER:-servermanager}
APP_PORT=$(grep -E '^APP_PORT=' "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-); APP_PORT=${APP_PORT:-3000}

log() { echo "$(date -Is) $*" >> "$LOG"; }

# status <state> <step> <percent> <faza> [detalj]   (state: running | done | failed)
status() {
    mkdir -p "$STATUS_DIR"; chmod 755 "$STATUS_DIR"
    python3 - "$STATUS" "$STARTED" "$STEPS" "$BACKUP_FILE" "$LOG" "$@" <<'PY'
import json, os, sys, datetime
path, started, steps, backup, logf, state, step, pct, phase = sys.argv[1:10]
detail = sys.argv[10] if len(sys.argv) > 10 else ""
d = {"state": state, "step": int(step), "steps": int(steps), "percent": int(pct), "phase": phase,
     "detail": detail, "backup": os.path.basename(backup), "started_at": started,
     "updated_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds")}
if state != "running":
    d["finished_at"] = d["updated_at"]
if state == "failed":
    try:
        d["log_tail"] = [l.rstrip("\n") for l in open(logf, encoding="utf-8", errors="replace").readlines()[-15:]]
    except OSError:
        d["log_tail"] = []
tmp = path + ".tmp"
with open(tmp, "w") as f:
    json.dump(d, f, ensure_ascii=False)
os.chmod(tmp, 0o644)
os.replace(tmp, path)
PY
}

start_app() {
    cd "$APP_DIR"
    sudo -u "$APP_USER" -H pm2 start "${APP_DIR}/ecosystem.config.js" >> "$LOG" 2>&1 || true
    sudo -u "$APP_USER" -H pm2 save > /dev/null 2>&1 || true
    local i
    for i in $(seq 1 30); do
        curl -sf "http://127.0.0.1:${APP_PORT}/health" 2>/dev/null | grep -q '"ok"' && return 0
        sleep 2
    done
    return 1
}

fail() {
    trap - ERR
    local msg="$1"
    log "GRESKA: $msg"
    if [[ $DROPPED -eq 1 && -f "$SAFETY" ]]; then
        status running 6 90 "Restore nije uspeo — vraćam prethodno stanje baze" "$msg"
        log "Vracam prethodno stanje iz sigurnosne kopije $SAFETY"
        sudo -u postgres psql -d "$DB_NAME" -q -v ON_ERROR_STOP=1 >> "$LOG" 2>&1 <<SQL || true
DROP SCHEMA public CASCADE; CREATE SCHEMA public;
GRANT USAGE ON SCHEMA public TO ${DB_USER};
SQL
        sudo -u postgres pg_restore --no-owner -d "$DB_NAME" < "$SAFETY" >> "$LOG" 2>&1 || true
        sudo -u postgres psql -d "$DB_NAME" -q < "$SCHEMA_SQL" >> "$LOG" 2>&1 || true
    fi
    if [[ -n "${ENV_BAK:-}" && -f "${ENV_BAK:-}" ]]; then
        cp -p "$ENV_BAK" "$ENV_FILE"; log "Vracen prethodni .env (kljuc za sifrovanje)"
    fi
    rm -f "${TMP_RESTORE:-}"
    start_app || log "UPOZORENJE: aplikacija se nije podigla posle neuspelog restore-a"
    status failed 8 100 "Restore nije uspeo" "$msg"
    log "=== Restore NIJE uspeo ==="
    exit 1
}
trap 'fail "neočekivana greška (linija $LINENO)"' ERR

[[ -f "$BACKUP_FILE" ]] || { log "GRESKA: backup fajl ne postoji: $BACKUP_FILE"; status failed 1 0 "Restore nije uspeo" "Backup fajl ne postoji"; exit 1; }

log "=== Restore pokrenut: $BACKUP_FILE ==="
status running 1 2 "Pripremam restore"

# Sve provere PRE gasenja aplikacije
NEWKEY=""
if [[ -n "$KEY_FILE" ]]; then
    [[ -f "$KEY_FILE" ]] || fail "fajl sa ključem ne postoji"
    NEWKEY="$(tr -d '[:space:]' < "$KEY_FILE")"
    shred -u "$KEY_FILE" 2>/dev/null || rm -f "$KEY_FILE"
    [[ "$NEWKEY" =~ ^[0-9a-f]{64}$ ]] || fail "ključ iz backup-a nije ispravan"
    [[ "$(grep -c '^ENCRYPTION_KEY=' "$ENV_FILE")" == "1" ]] || fail "ENCRYPTION_KEY nije nadjen tacno jednom u $ENV_FILE"
fi
if [[ "$BACKUP_FILE" == *.smbak ]]; then
    tar -tf "$BACKUP_FILE" db.dump > /dev/null 2>&1 || fail "arhiva ne sadrži db.dump"
fi
[[ -f "$SCHEMA_SQL" ]] || fail "nema $SCHEMA_SQL"

# Sacekaj da HTTP odgovor stigne nazad do browsera pre nego sto ugasimo app
sleep 3

status running 1 5 "Zaustavljam aplikaciju"
log "Zaustavljam aplikaciju..."
cd "$APP_DIR"
sudo -u "$APP_USER" -H pm2 stop servermanager >> "$LOG" 2>&1 || true
sleep 1

status running 2 10 "Pripremam backup fajl"
# postgres korisnik nema pravo citanja backup direktorijuma -- radna kopija u /tmp (citljiva)
TMP_RESTORE="/tmp/$(basename "$BACKUP_FILE").restore"
if [[ "$BACKUP_FILE" == *.smbak ]]; then
    tar -xOf "$BACKUP_FILE" db.dump > "$TMP_RESTORE"
else
    cp "$BACKUP_FILE" "$TMP_RESTORE"
fi
chmod 644 "$TMP_RESTORE"
TOTAL=$(sudo -u postgres pg_restore -l "$TMP_RESTORE" 2>/dev/null | grep -c '^[0-9]' || true)
[[ ${TOTAL:-0} -gt 0 ]] || fail "backup nije ispravan pg_dump fajl"

if [[ -n "$NEWKEY" ]]; then
    status running 3 15 "Postavljam ključ za šifrovanje iz backup-a"
    ENV_BAK="${ENV_FILE}.bak-${TS}"
    cp -p "$ENV_FILE" "$ENV_BAK"
    sed -i "s/^ENCRYPTION_KEY=.*/ENCRYPTION_KEY=${NEWKEY}/" "$ENV_FILE"
    log "ENCRYPTION_KEY zamenjen kljucem iz backup-a (prethodni .env sacuvan kao $ENV_BAK)"
fi

status running 4 20 "Pravim sigurnosnu kopiju trenutne baze"
log "Sigurnosna kopija trenutne baze: $SAFETY"
sudo -u postgres pg_dump -Fc -d "$DB_NAME" > "$SAFETY" 2>> "$LOG" || fail "sigurnosna kopija trenutne baze nije uspela"
chown "$APP_USER:$APP_USER" "$SAFETY" 2>/dev/null || true; chmod 640 "$SAFETY"

status running 5 30 "Praznim bazu"
log "Praznim bazu (DROP SCHEMA public CASCADE)..."
DROPPED=1
sudo -u postgres psql -d "$DB_NAME" -q -v ON_ERROR_STOP=1 >> "$LOG" 2>&1 <<SQL || fail "pražnjenje baze nije uspelo"
DROP SCHEMA public CASCADE;
CREATE SCHEMA public;
GRANT USAGE ON SCHEMA public TO ${DB_USER};
SQL

log "Vracam bazu iz backup-a ($TOTAL stavki)..."
status running 6 35 "Vraćam podatke" "0 / $TOTAL"
DONE=0; LAST=0; ERRORS=0
while IFS= read -r line; do
    echo "$line" >> "$LOG"
    case "$line" in
        *"error:"*|*"ERROR:"*) ERRORS=$((ERRORS + 1)) ;;
    esac
    case "$line" in
        "pg_restore: creating "*|"pg_restore: processing data for table "*|"pg_restore: executing "*)
            DONE=$((DONE + 1))
            NOW=$(date +%s)
            if (( NOW != LAST )); then   # najvise jednom u sekundi
                LAST=$NOW
                WHAT="${line#pg_restore: }"; WHAT="${WHAT//\"/}"
                PCT=$(( 35 + 55 * (DONE > TOTAL ? TOTAL : DONE) / TOTAL ))
                status running 6 "$PCT" "Vraćam podatke" "$DONE / $TOTAL -- ${WHAT:0:80}"
            fi ;;
    esac
done < <(sudo -u postgres pg_restore --no-owner --verbose -d "$DB_NAME" "$TMP_RESTORE" 2>&1)
rm -f "$TMP_RESTORE"
log "pg_restore zavrsen ($DONE stavki, gresaka: $ERRORS)"
(( ERRORS == 0 )) || fail "pg_restore je prijavio grešaka: $ERRORS (detalji u restore.log)"

status running 7 92 "Ažuriram šemu baze na trenutnu verziju"
log "Pokrecem schema.sql (sema na trenutnu verziju)..."
sudo -u postgres psql -d "$DB_NAME" -q -v ON_ERROR_STOP=1 < "$SCHEMA_SQL" >> "$LOG" 2>&1 || fail "ažuriranje šeme nije uspelo"

status running 8 96 "Pokrećem aplikaciju"
log "Ponovo pokrecem aplikaciju..."
DROPPED=0
start_app || fail "aplikacija se nije podigla posle restore-a"

status done 8 100 "Restore je završen" "Sigurnosna kopija prethodnog stanja: $(basename "$SAFETY")"
log "=== Restore zavrsen ==="
