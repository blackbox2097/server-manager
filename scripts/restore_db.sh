#!/usr/bin/env bash
# scripts/restore_db.sh — vraca bazu iz backup fajla i restartuje aplikaciju
# Poziva se preko sudo sa aplikacionog korisnika, ali radi DETACHED (u pozadini)
# jer ce ugasiti proces koji ga je pokrenuo.
# Argumenti: $1 = putanja backup fajla (*.dump ili *.smbak), $2 = aplikacioni korisnik (za pm2 komande),
#            $3 = (opciono) privremeni fajl sa ENCRYPTION_KEY iz backup-a -- upisuje se u .env
# BACKUP_KEY_V1 (3.12.2026): *.smbak = tar (manifest.json + key.json + db.dump)
set -euo pipefail

BACKUP_FILE="${1:?Nedostaje putanja backup fajla}"
APP_USER="${2:?Nedostaje aplikacioni korisnik}"
KEY_FILE="${3:-}"
APP_DIR="/opt/servermanager"
ENV_FILE="/etc/servermanager/.env"
LOG="/var/log/servermanager/restore.log"

log() { echo "$(date -Is) $*" >> "$LOG"; }

[[ -f "$BACKUP_FILE" ]] || { log "GRESKA: backup fajl ne postoji: $BACKUP_FILE"; exit 1; }

log "=== Restore pokrenut: $BACKUP_FILE ==="

# Sve provere PRE gasenja aplikacije
NEWKEY=""
if [[ -n "$KEY_FILE" ]]; then
    [[ -f "$KEY_FILE" ]] || { log "GRESKA: fajl sa kljucem ne postoji"; exit 1; }
    NEWKEY="$(tr -d '[:space:]' < "$KEY_FILE")"
    shred -u "$KEY_FILE" 2>/dev/null || rm -f "$KEY_FILE"
    [[ "$NEWKEY" =~ ^[0-9a-f]{64}$ ]] || { log "GRESKA: kljuc iz backup-a nije ispravan -- PREKID"; exit 1; }
    [[ "$(grep -c '^ENCRYPTION_KEY=' "$ENV_FILE")" == "1" ]] || { log "GRESKA: ENCRYPTION_KEY nije nadjen tacno jednom u $ENV_FILE -- PREKID"; exit 1; }
fi
if [[ "$BACKUP_FILE" == *.smbak ]]; then
    tar -tf "$BACKUP_FILE" db.dump > /dev/null 2>&1 || { log "GRESKA: arhiva ne sadrzi db.dump -- PREKID"; exit 1; }
fi

# Sacekaj da HTTP odgovor stigne nazad do browsera pre nego sto ugasimo app
sleep 3

log "Zaustavljam aplikaciju..."
sudo -u "$APP_USER" pm2 stop servermanager >> "$LOG" 2>&1 || true
sleep 1

# postgres korisnik nema pravo citanja originalnog backup fajla (vlasnistvo APP_USER-a),
# pa ga prvo kopiramo u /tmp (citljivo za sve) — ovaj skript radi kao root pa to moze.
TMP_RESTORE="/tmp/$(basename "$BACKUP_FILE").restore"
if [[ "$BACKUP_FILE" == *.smbak ]]; then
    tar -xOf "$BACKUP_FILE" db.dump > "$TMP_RESTORE"
else
    cp "$BACKUP_FILE" "$TMP_RESTORE"
fi
chmod 644 "$TMP_RESTORE"

if [[ -n "$NEWKEY" ]]; then
    ENV_BAK="${ENV_FILE}.bak-$(date +%Y%m%d_%H%M%S)"
    cp -p "$ENV_FILE" "$ENV_BAK"
    sed -i "s/^ENCRYPTION_KEY=.*/ENCRYPTION_KEY=${NEWKEY}/" "$ENV_FILE"
    log "ENCRYPTION_KEY zamenjen kljucem iz backup-a (prethodni .env sacuvan kao $ENV_BAK)"
fi

log "Vracam bazu iz backup-a (postojeci podaci se BRISU)..."
if sudo -u postgres pg_restore --clean --if-exists --no-owner -d servermanager "$TMP_RESTORE" >> "$LOG" 2>&1; then
    log "pg_restore zavrsen uspesno"
else
    log "UPOZORENJE: pg_restore je vratio gresku (moguce da su neki objekti vec obrisani — cesto bezopasno, proveri log)"
fi
rm -f "$TMP_RESTORE"

log "Ponovo pokrecem aplikaciju..."
sudo -u "$APP_USER" pm2 start "${APP_DIR}/ecosystem.config.js" >> "$LOG" 2>&1
sudo -u "$APP_USER" pm2 save > /dev/null 2>&1 || true

log "=== Restore zavrsen ==="
