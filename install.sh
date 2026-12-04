#!/usr/bin/env bash
# =============================================================================
# Server Manager — Instalacioni skript (Python/FastAPI verzija)
# Ubuntu 24.04 LTS (minimalna instalacija). Novije verzije nisu testirane.
# Pokretanje: sudo bash install.sh
# Ponovno pokretanje je bezbedno: postojeci /etc/servermanager/.env (kljucevi, lozinka baze)
# se ZADRZAVA, firewall pravila se samo dopunjuju.
# Bez pitanja (npr. automatizovano): SM_EXTRA_PORTS="10000 9090" sudo -E bash install.sh
# INSTALL_V1 (3.12.2026): Node/PM2, requirements.txt, build frontenda, cuvanje .env, nginx upload/IP
# =============================================================================

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; NC='\033[0m'

log()  { echo -e "${GREEN}[OK]${NC} $*"; }
info() { echo -e "${CYAN}[..] $*${NC}"; }
warn() { echo -e "${YELLOW}[!!] $*${NC}"; }
die()  { echo -e "${RED}[ERR] $*${NC}" >&2; exit 1; }

# ── Konfiguracija ─────────────────────────────────────────────────────────────
APP_NAME="servermanager"
APP_USER="servermanager"
APP_DIR="/opt/servermanager"
DATA_DIR="/var/lib/servermanager"
LOG_DIR="/var/log/servermanager"
CONFIG_DIR="/etc/servermanager"
VENV_DIR="${APP_DIR}/venv"
APP_PORT=3000
DB_NAME="servermanager"
DB_USER="servermanager"
DB_PASS="${SM_DB_PASS:-}"

# ── Provere ──────────────────────────────────────────────────────────────────
check_prerequisites() {
    info "Proveravam preduslove..."
    [[ $EUID -eq 0 ]] || die "Pokrenuti kao root: sudo bash install.sh"
    . /etc/os-release
    [[ "$ID" == "ubuntu" ]] || die "Samo Ubuntu je podržan"
    local ver="${VERSION_ID%%.*}"
    [[ $ver -ge 24 ]] || die "Potreban Ubuntu 24.04 (detektovano: $VERSION_ID)"
    [[ $ver -eq 24 ]] || warn "Ubuntu $VERSION_ID nije testiran -- podrzan je 24.04 (python3.12)"
    log "Ubuntu $VERSION_ID"
    local free_kb; free_kb=$(df / --output=avail | tail -1)
    [[ $free_kb -ge 2097152 ]] || die "Nedovoljno prostora (min 2GB)"
    curl -sf --max-time 5 https://pypi.org > /dev/null || die "Nema internet konekcije"
    log "Preduslovi OK"
}

# ── Sistemski paketi ──────────────────────────────────────────────────────────
install_system_packages() {
    info "Ažuriram pakete..."
    apt-get update -qq
    info "Instaliram sistemske pakete..."
    apt-get install -y -qq \
        python3.12 python3.12-venv python3.12-dev \
        python3-pip libpq-dev gcc \
        postgresql postgresql-contrib \
        nginx libnginx-mod-http-js ufw fail2ban logrotate \
        curl wget git unzip openssl sudo psmisc ca-certificates gnupg
    log "Sistemski paketi instalirani"
    install_node_pm2
}

# ── Node.js + PM2 (frontend build i process manager) ─────────────────────────
NODE_MAJOR=22
install_node_pm2() {
    local have=0
    if command -v node &>/dev/null; then
        have=$(node --version | sed 's/^v//' | cut -d. -f1)
    fi
    if [[ $have -lt 18 ]]; then
        info "Instaliram Node.js ${NODE_MAJOR} (NodeSource)..."
        mkdir -p /etc/apt/keyrings
        curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
            | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
        echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" \
            > /etc/apt/sources.list.d/nodesource.list
        apt-get update -qq
        apt-get install -y -qq nodejs
    fi
    log "Node.js $(node --version)"
    if ! command -v pm2 &>/dev/null; then
        info "Instaliram PM2..."
        npm install -g --silent pm2@7
    fi
    log "PM2 $(pm2 --version 2>/dev/null | tail -1)"
}

# ── PostgreSQL ────────────────────────────────────────────────────────────────
setup_postgresql() {
    info "Konfigurišem PostgreSQL..."
    systemctl enable postgresql --quiet
    systemctl start postgresql

    if [[ -z "$DB_PASS" ]]; then
        DB_PASS=$(openssl rand -base64 32 | tr -d '/+=')
        warn "Generisana DB lozinka — biće upisana u .env"
    fi

    sudo -u postgres psql -q << SQLEOF
DO \$\$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${DB_USER}') THEN
        CREATE ROLE ${DB_USER} WITH LOGIN PASSWORD '${DB_PASS}';
    ELSE
        ALTER ROLE ${DB_USER} WITH PASSWORD '${DB_PASS}';
    END IF;
END \$\$;

SELECT 'CREATE DATABASE ${DB_NAME} OWNER ${DB_USER} ENCODING ''UTF8'''
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${DB_NAME}')\gexec

GRANT ALL PRIVILEGES ON DATABASE ${DB_NAME} TO ${DB_USER};
SQLEOF

    local PG_VER; PG_VER=$(psql --version | awk '{print $3}' | cut -d. -f1)
    local HBA="/etc/postgresql/${PG_VER}/main/pg_hba.conf"
    if ! grep -q "^local.*${DB_NAME}.*${DB_USER}" "$HBA" 2>/dev/null; then
        sed -i "/^local.*all.*all/i local   ${DB_NAME}   ${DB_USER}   md5" "$HBA"
        systemctl reload postgresql
    fi
    log "PostgreSQL konfigurisan"
    create_schema
}

# ── Baza — šema ───────────────────────────────────────────────────────────────
create_schema() {
    info "Kreiram šemu baze..."
    # SCHEMA_FILE_V1: sema je u backend/schema.sql (koristi je i restore_db.sh posle vracanja backup-a)
    local SCRIPT_DIR; SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    [[ -f "${SCRIPT_DIR}/backend/schema.sql" ]] || die "Nema ${SCRIPT_DIR}/backend/schema.sql"
    # stdin (cita ga root) -- postgres korisnik ne moze da cita fajl iz tudjeg home direktorijuma
    sudo -u postgres psql -d "$DB_NAME" -q -v ON_ERROR_STOP=1 < "${SCRIPT_DIR}/backend/schema.sql"

    # Superadmin lozinka — generisemo hash dinamicki
    info "Kreiram superadmin korisnika..."
    local HASH
    HASH=$("${VENV_DIR}/bin/python" -c "import bcrypt; print(bcrypt.hashpw(b'ChangeMe123!', bcrypt.gensalt(12)).decode())")

    # INSTALL_SUPERADMIN_V1: username ima DELIMICAN unique indeks (WHERE active) -- ON CONFLICT (username)
    # je pucao, a bez ON_ERROR_STOP instalacija je tiho ostajala bez ijednog korisnika
    sudo -u postgres psql -d "$DB_NAME" -q -v ON_ERROR_STOP=1 << SQLEOF
INSERT INTO users (username, password_hash, full_name, role, auth_type)
SELECT 'superadmin', '${HASH}', 'Super Administrator', 'superadmin', 'local'
WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'superadmin' AND active);
SQLEOF
    [[ "$(sudo -u postgres psql -d "$DB_NAME" -Atc "SELECT count(*) FROM users WHERE role='superadmin' AND active")" -ge 1 ]] \
        || die "Superadmin korisnik nije kreiran"

    local TABLE_COUNT
    TABLE_COUNT=$(sudo -u postgres psql -d "$DB_NAME" -t -c \
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE';" \
        | tr -d ' ')
    [[ $TABLE_COUNT -ge 9 ]] || die "Sema nije kompletna (${TABLE_COUNT} tabela)"
    log "Sema kreirana (${TABLE_COUNT} tabela)"
}

# ── App korisnik i direktorijumi ──────────────────────────────────────────────
setup_app_user() {
    info "Kreiram app korisnika i direktorijume..."
    if ! id "$APP_USER" &>/dev/null; then
        useradd --system --no-create-home --shell /usr/sbin/nologin \
            --home-dir "$APP_DIR" "$APP_USER"
    fi
    mkdir -p "$APP_DIR" "$DATA_DIR" "$LOG_DIR" "$CONFIG_DIR"
    mkdir -p "$DATA_DIR/ssh-keys" "$DATA_DIR/uploads"
    mkdir -p "$APP_DIR/backend/app/"{routers,services,models}
    mkdir -p "$APP_DIR/frontend/dist"
    mkdir -p "/var/backups/servermanager"
    chown "$APP_USER:$APP_USER" "/var/backups/servermanager"
    chmod 750 "/var/backups/servermanager"
    chmod 750 "$DATA_DIR/ssh-keys"
    # INSTALL_PERMS_V1: aplikacija (APP_USER) pise logove i podatke -- ranije su ostajali root-ovi
    # ("EACCES: permission denied, open '/var/log/servermanager/app.log'")
    chown -R "$APP_USER:$APP_USER" "$LOG_DIR" "$DATA_DIR"
    chmod 750 "$LOG_DIR"
    log "Direktorijumi kreirani"
}

# ── Python virtualenv ─────────────────────────────────────────────────────────
setup_python() {
    info "Kreiram Python virtualenv..."
    python3.12 -m venv "$VENV_DIR"

    info "Instaliram Python pakete (backend/requirements.txt -- iste verzije kao produkcija)..."
    local SCRIPT_DIR; SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    [[ -f "${SCRIPT_DIR}/backend/requirements.txt" ]] || die "Nema ${SCRIPT_DIR}/backend/requirements.txt"
    "${VENV_DIR}/bin/pip" install --quiet --upgrade pip
    "${VENV_DIR}/bin/pip" install --quiet -r "${SCRIPT_DIR}/backend/requirements.txt"

    # Provera -- svi moduli koje backend importuje
    "${VENV_DIR}/bin/python" -c "
import fastapi, uvicorn, asyncpg, paramiko, pydantic, pydantic_settings, jose, bcrypt, cryptography
import aiohttp, apscheduler, requests, requests_ntlm, psutil, httpx, pysnmp, pyVmomi
print('  Sve zavisnosti OK -- FastAPI', fastapi.__version__, '/ pysnmp', pysnmp.__version__)
"
    chown -R "$APP_USER:$APP_USER" "$VENV_DIR"
    log "Python okruzenje spremno"
}

# ── Tajni kljucevi ────────────────────────────────────────────────────────────
EXISTING_ENV=0
env_get() { grep -E "^$1=" "${CONFIG_DIR}/.env" 2>/dev/null | tail -1 | cut -d= -f2-; }
generate_secrets() {
    if [[ -f "${CONFIG_DIR}/.env" ]]; then
        # Ponovno pokretanje: NOVI ENCRYPTION_KEY bi ucinio sve sacuvane lozinke necitljivim,
        # a nova lozinka baze bi odvojila aplikaciju od baze -- postojeci .env se zadrzava.
        EXISTING_ENV=1
        JWT_SECRET=$(env_get JWT_SECRET)
        ENCRYPTION_KEY=$(env_get ENCRYPTION_KEY)
        DB_PASS="${DB_PASS:-$(env_get DB_PASS)}"
        [[ -n "$JWT_SECRET" && ${#ENCRYPTION_KEY} -eq 64 && -n "$DB_PASS" ]] \
            || die "${CONFIG_DIR}/.env postoji ali je nepotpun (JWT_SECRET/ENCRYPTION_KEY/DB_PASS) -- popravi ga rucno"
        log "Postojeci ${CONFIG_DIR}/.env se zadrzava (kljucevi i lozinka baze)"
        return
    fi
    info "Generisem tajne kljuceve..."
    JWT_SECRET=$(openssl rand -base64 48 | tr -d '/+=')
    ENCRYPTION_KEY=$(openssl rand -hex 32)
    log "Kljucevi generisani -- ENCRYPTION_KEY obavezno cuvati (backup lozinka na stranici Backup ga ukljucuje u backup)"
}

# ── .env ──────────────────────────────────────────────────────────────────────
write_env() {
    if [[ $EXISTING_ENV -eq 1 ]]; then
        chmod 640 "${CONFIG_DIR}/.env"; chown root:"$APP_USER" "${CONFIG_DIR}/.env"
        log ".env zadrzan"
        return
    fi
    info "Pisem konfiguraciju..."
    cat > "${CONFIG_DIR}/.env" << ENVEOF
NODE_ENV=production
APP_PORT=${APP_PORT}

DB_HOST=localhost
DB_PORT=5432
DB_NAME=${DB_NAME}
DB_USER=${DB_USER}
DB_PASS=${DB_PASS}

JWT_SECRET=${JWT_SECRET}
JWT_EXPIRES_IN=8h
ENCRYPTION_KEY=${ENCRYPTION_KEY}

MONITOR_INTERVAL_SEC=30
MONITOR_MAX_PARALLEL=20
METRICS_RETENTION_DAYS=7

SSH_CONNECT_TIMEOUT_MS=10000
SSH_EXEC_TIMEOUT_MS=300000
WINRM_CONNECT_TIMEOUT_MS=15000
WINRM_EXEC_TIMEOUT_MS=300000

DATA_DIR=${DATA_DIR}
LOG_DIR=${LOG_DIR}
SSH_KEYS_DIR=${DATA_DIR}/ssh-keys

MODULE_MONITORING=true
MODULE_SCRIPT_EXEC=true
MODULE_WINRM=true
MODULE_LDAP=false

BACKUP_DIR=/var/backups/servermanager
PM2_USER=${APP_USER}
ENVEOF
    chmod 640 "${CONFIG_DIR}/.env"
    chown root:"$APP_USER" "${CONFIG_DIR}/.env"
    log ".env kreiran"
}

# ── PM2 ecosystem ─────────────────────────────────────────────────────────────
write_pm2() {
    cat > "${APP_DIR}/ecosystem.config.js" << ECOEOF
module.exports = {
  apps: [{
    name:        'servermanager',
    script:      '${VENV_DIR}/bin/uvicorn',
    args:        'app.main:app --host 127.0.0.1 --port ${APP_PORT} --workers 1',
    cwd:         '${APP_DIR}/backend',
    interpreter: 'none',
    watch:       false,
    env: {
      PYTHONPATH: '${APP_DIR}/backend',
    },
    out_file:    '${LOG_DIR}/app.log',
    error_file:  '${LOG_DIR}/error.log',
    log_date_format: 'YYYY-MM-DD HH:mm:ss',
    merge_logs:  true,
    max_restarts: 10,
    min_uptime:  '10s',
    restart_delay: 3000,
    kill_timeout:  8000,
    wait_ready:  false,
  }],
};
ECOEOF
    chown "$APP_USER:$APP_USER" "${APP_DIR}/ecosystem.config.js"
    log "PM2 config kreiran"
}

# ── Nginx ─────────────────────────────────────────────────────────────────────
setup_nginx() {
    info "Konfigurisem Nginx..."
    rm -f /etc/nginx/sites-enabled/default

    cat > "/etc/nginx/sites-available/${APP_NAME}" << 'NGINXEOF'
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
server {
    listen 80;
    listen [::]:80;
    server_name _;

    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;

    gzip on;
    gzip_types text/plain text/css application/json application/javascript;

    root /opt/servermanager/frontend/dist;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    location ~* \.(js|css|png|jpg|ico|svg|woff2)$ {
        expires 1y;
        add_header Cache-Control "public, immutable";
        try_files $uri =404;
    }

    # RESTORE_V2: stanje vracanja baze -- cita ga frontend dok je backend ugasen (restore_db.sh)
    location = /restore-status.json {
        alias /var/lib/servermanager/status/restore.json;
        default_type application/json;
        add_header Cache-Control "no-store" always;
    }

    location /api/ {
        proxy_pass         http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header   Host $host;
        proxy_set_header   X-Real-IP $remote_addr;
        proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;   # IP korisnika u audit logu
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_read_timeout 310s;
        client_max_body_size 512m;   # otpremanje backup-a (*.smbak)
    }

    location /ws {
        proxy_pass         http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header   Upgrade $http_upgrade;
        proxy_set_header   Connection $connection_upgrade;
        proxy_set_header   Host $host;
        proxy_set_header   X-Real-IP $remote_addr;
        proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
    }

    location ~ /\. { deny all; }
}
NGINXEOF

    ln -sf "/etc/nginx/sites-available/${APP_NAME}" "/etc/nginx/sites-enabled/${APP_NAME}"
    nginx -t
    systemctl enable nginx --quiet
    systemctl restart nginx
    log "Nginx konfigurisan"

    # WEBPROXY_V1: web interfejs uredjaja kroz Server Manager (portovi 20000-20100)
    local SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    if [[ -f "${SCRIPT_DIR}/scripts/webproxy-nginx.sh" ]]; then
        bash "${SCRIPT_DIR}/scripts/webproxy-nginx.sh" "${CONFIG_DIR}/.env" "${APP_PORT}" \
            && log "Nginx web proxy konfigurisan" \
            || warn "Nginx web proxy nije konfigurisan -- pokreni rucno scripts/webproxy-nginx.sh"
    fi
}

# ── Firewall ──────────────────────────────────────────────────────────────────
setup_firewall() {
    info "Konfigurisem firewall (postojeca pravila se zadrzavaju)..."
    ufw default deny incoming > /dev/null
    ufw default allow outgoing > /dev/null
    ufw allow ssh   > /dev/null
    ufw allow http  > /dev/null
    ufw allow https > /dev/null
    ufw allow 20000:20100/tcp > /dev/null   # WEBPROXY_V1: web interfejs uredjaja

    if [[ -n "${SM_EXTRA_PORTS:-}" ]]; then
        for p in $SM_EXTRA_PORTS; do ufw allow "${p}/tcp" > /dev/null && log "Port $p otvoren"; done
    elif [[ -t 0 ]]; then
    echo ""
    echo -e "${YELLOW}Da li koristis neke od ovih servisa?${NC}"
    echo "  [1] Webmin (port 10000)"
    echo "  [2] Cockpit (port 9090)"
    echo "  [3] Custom portovi"
    echo "  [0] Nista"
    read -rp "Unesi brojeve odvojene razmakom (Enter za preskakanje): " EXTRA

    for choice in $EXTRA; do
        case $choice in
            1) ufw allow 10000/tcp > /dev/null && log "Webmin port 10000 otvoren" ;;
            2) ufw allow 9090/tcp  > /dev/null && log "Cockpit port 9090 otvoren" ;;
            3)
                read -rp "Unesi portove (npr: 8080 8443): " PORTS
                for p in $PORTS; do ufw allow "${p}/tcp" > /dev/null && log "Port $p otvoren"; done ;;
        esac
    done
    fi

    ufw --force enable > /dev/null
    log "Firewall konfigurisan"
}

# ── Logrotate ─────────────────────────────────────────────────────────────────
setup_logrotate() {
    cat > "/etc/logrotate.d/${APP_NAME}" << LREOF
${LOG_DIR}/*.log {
    daily
    rotate 30
    compress
    delaycompress
    missingok
    notifempty
    create 640 ${APP_USER} ${APP_USER}
}
LREOF
}

# PM2 kao app korisnik -- UVEK iz APP_DIR: sudo zadrzava trenutni direktorijum, a home
# direktorijumi su na Ubuntu 24.04 750 -> "spawn /usr/bin/node EACCES" (INSTALL_PM2CWD_V1)
pm2_app() { (cd "$APP_DIR" && sudo -u "$APP_USER" -H pm2 "$@"); }

# ── Deploy backend ako postoji ────────────────────────────────────────────────
deploy_if_present() {
    local SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    if [[ ! -d "${SCRIPT_DIR}/backend" ]]; then
        warn "backend/ nije pronadjen — kopiraj ga rucno u ${APP_DIR}/backend/"
        return
    fi
    info "Kopiram backend..."
    cp -r "${SCRIPT_DIR}/backend/." "${APP_DIR}/backend/"
    chown -R "$APP_USER:$APP_USER" "${APP_DIR}/backend"

    # FRONTEND_ALWAYS_BUILD_V1 (4.12.2026): frontend se gradi pri SVAKOM pokretanju (i nadogradnji) --
    # ranije samo ako dist/ nije postojao, pa je nadogradnja tiho kopirala stari build
    if [[ -f "${SCRIPT_DIR}/frontend/package.json" ]]; then
        info "Gradim frontend (npm install + npm run build)..."
        # DIST_OWNER_V1: build ide kao vlasnik repoa, ne kao root -- inace node_modules/ i dist/ ostaju
        # root-ovi i kasniji "npm run build" (apply.sh paketi) pada sa EACCES
        local REPO_OWNER; REPO_OWNER="$(stat -c %U "${SCRIPT_DIR}")"
        local AS_OWNER=(); [[ "$REPO_OWNER" != "root" ]] && AS_OWNER=(sudo -u "$REPO_OWNER" -H)
        (cd "${SCRIPT_DIR}/frontend" && "${AS_OWNER[@]}" npm install --no-audit --no-fund --silent \
            && "${AS_OWNER[@]}" npm run build --silent) \
            || die "Build frontenda nije uspeo"
    fi
    if [[ -d "${SCRIPT_DIR}/frontend/dist" ]]; then
        info "Kopiram frontend..."
        cp -r "${SCRIPT_DIR}/frontend/dist/." "${APP_DIR}/frontend/dist/"
        chown -R "$APP_USER:$APP_USER" "${APP_DIR}/frontend"
    fi

    if [[ -d "${SCRIPT_DIR}/scripts" ]]; then
        info "Instaliram backup/restore skripte..."
        mkdir -p "${APP_DIR}/scripts"
        # INSTALL_SCRIPTS_V1 (3.12.2026): ranije tiho (2>/dev/null || true) -- na produkciji
        # backup_db.sh nije bio iskopiran i dugme za backup nikad nije radilo.
        for _s in backup_db.sh restore_db.sh; do
            if [[ -f "${SCRIPT_DIR}/scripts/${_s}" ]]; then
                install -m 700 -o root -g root "${SCRIPT_DIR}/scripts/${_s}" "${APP_DIR}/scripts/${_s}"
            else
                warn "Nedostaje scripts/${_s} u instalacionom direktorijumu -- backup/restore u UI-ju NECE raditi"
            fi
        done

        # Usko ograniceno sudo pravilo — app korisnik sme da pokrene SAMO ova dva
        # konkretna skripta kao root, nista drugo. Neophodno da bi dugmici za
        # backup/restore u UI-ju mogli da funkcionisu.
        cat > /tmp/servermanager-backup-sudoers << SUDOEOF
${APP_USER} ALL=(root) NOPASSWD: ${APP_DIR}/scripts/backup_db.sh, ${APP_DIR}/scripts/restore_db.sh
SUDOEOF
        if visudo -c -f /tmp/servermanager-backup-sudoers &>/dev/null; then
            cp /tmp/servermanager-backup-sudoers /etc/sudoers.d/servermanager-backup
            chmod 440 /etc/sudoers.d/servermanager-backup
            log "Sudo pravilo za backup/restore instalirano"
        else
            warn "Sudo pravilo nije validno — backup/restore dugmici u UI-ju nece raditi. Proveri rucno."
        fi
        rm -f /tmp/servermanager-backup-sudoers
    fi

    chown -R "$APP_USER:$APP_USER" "${APP_DIR}"
    chmod 640 "${CONFIG_DIR}/.env"
    chown root:"$APP_USER" "${CONFIG_DIR}/.env"

    info "Pokrecem aplikaciju..."
    pm2_app delete servermanager 2>/dev/null || true
    sleep 1
    fuser -k ${APP_PORT}/tcp 2>/dev/null || true
    sleep 1
    pm2_app start "${APP_DIR}/ecosystem.config.js" || die "PM2 nije pokrenuo aplikaciju"
    pm2_app save > /dev/null 2>&1
    sleep 3

    info "Podesavam PM2 da automatski startuje aplikaciju pri boot-u sistema..."
    (cd "$APP_DIR" && env PATH=$PATH:/usr/bin pm2 startup systemd -u "$APP_USER" --hp "$APP_DIR") > /tmp/pm2-startup.log 2>&1 || true
    pm2_app save > /dev/null 2>&1
    if systemctl is-enabled "pm2-${APP_USER}" &>/dev/null; then
        log "PM2 startup servis instaliran (pm2-${APP_USER}.service) — aplikacija ce se sama podici posle restarta"
        # PM2_AFTER_PG (20.11.2026): PM2 se podize POSLE PostgreSQL-a i gasi PRE njega
        # (inace pri gasenju sistema pollovi udaraju u bazu koja se gasi)
        mkdir -p "/etc/systemd/system/pm2-${APP_USER}.service.d"
        printf '[Unit]\nAfter=postgresql.service network-online.target\nWants=postgresql.service network-online.target\n' \
            > "/etc/systemd/system/pm2-${APP_USER}.service.d/after-postgres.conf"
        systemctl daemon-reload
    else
        warn "Automatska PM2 startup konfiguracija nije potvrdjena — proveri rucno: cd ${APP_DIR} && sudo -u ${APP_USER} -H pm2 startup"
    fi

    # Health check -- do 60 s; bez odgovora instalacija se NE prijavljuje kao uspesna
    local HEALTH="" i
    for i in $(seq 1 20); do
        HEALTH=$(curl -sf http://localhost:${APP_PORT}/health 2>/dev/null || echo "")
        echo "$HEALTH" | grep -q '"ok"' && break
        sleep 3
    done
    if echo "$HEALTH" | grep -q '"ok"'; then
        log "Aplikacija pokrenuta i radi"
    else
        tail -n 30 "${LOG_DIR}/error.log" 2>/dev/null || true
        die "Aplikacija ne odgovara na /health -- proveri: cd ${APP_DIR} && sudo -u ${APP_USER} -H pm2 logs servermanager"
    fi
}

# ── Zavrsni ispis ─────────────────────────────────────────────────────────────
print_summary() {
    local IP; IP=$(hostname -I | awk '{print $1}')
    echo ""
    echo -e "${BOLD}${GREEN}════════════════════════════════════════════════════${NC}"
    echo -e "${BOLD}  Server Manager — Instalacija zavrsena!${NC}"
    echo -e "${BOLD}${GREEN}════════════════════════════════════════════════════${NC}"
    echo ""
    echo -e "  ${CYAN}Aplikacija:${NC}    http://${IP}"
    echo -e "  ${CYAN}Konfiguracija:${NC} ${CONFIG_DIR}/.env"
    echo -e "  ${CYAN}Logovi:${NC}        ${LOG_DIR}/"
    echo ""
    echo -e "  ${YELLOW}Login:${NC} superadmin / ChangeMe123!"
    echo -e "  ${RED}OBAVEZNO promeniti lozinku pri prvom loginu!${NC}"
    echo ""
    echo -e "${BOLD}${GREEN}════════════════════════════════════════════════════${NC}"
}

# ── Main ──────────────────────────────────────────────────────────────────────
main() {
    echo -e "${BOLD}${CYAN}"
    echo "  ╔═══════════════════════════════════════╗"
    echo "  ║   Server Manager — Python/FastAPI     ║"
    echo "  ║   Ubuntu 24.04 LTS                    ║"
    echo "  ╚═══════════════════════════════════════╝"
    echo -e "${NC}"

    check_prerequisites
    install_system_packages
    setup_app_user
    generate_secrets
    setup_python          # virtualenv mora biti spreman pre generisanja hash-a
    setup_postgresql      # kreira semu i superadmina (koristi virtualenv bcrypt)
    write_env
    write_pm2
    setup_nginx
    setup_firewall
    setup_logrotate
    deploy_if_present
    print_summary
}

main "$@"
