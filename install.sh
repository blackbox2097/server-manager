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
        nginx ufw fail2ban logrotate \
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
    sudo -u postgres psql -d "$DB_NAME" -q << 'SCHEMA'
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS schema_versions (
    version     INTEGER      PRIMARY KEY,
    description TEXT         NOT NULL,
    applied_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tenants (
    id          UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    name        TEXT         NOT NULL,
    slug        TEXT         NOT NULL,
    color       TEXT         NOT NULL DEFAULT '#378ADD',
    description TEXT,
    active      BOOLEAN      NOT NULL DEFAULT TRUE,
    alerts_enabled              BOOLEAN NOT NULL DEFAULT FALSE,
    alert_on_offline            BOOLEAN NOT NULL DEFAULT TRUE,
    alert_on_recovery           BOOLEAN NOT NULL DEFAULT TRUE,
    alert_on_warning            BOOLEAN NOT NULL DEFAULT FALSE,
    alert_on_execution_failure  BOOLEAN NOT NULL DEFAULT TRUE,
    alert_on_execution_report   BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT tenants_slug_format CHECK (slug ~ '^[a-z0-9][a-z0-9\-]{1,48}[a-z0-9]$')
);

CREATE TABLE IF NOT EXISTS users (
    id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    username        TEXT        NOT NULL,
    password_hash   TEXT,
    full_name       TEXT,
    email           TEXT,
    role            TEXT        NOT NULL DEFAULT 'operator',
    auth_type       TEXT        NOT NULL DEFAULT 'local',
    ldap_dn         TEXT,
    active          BOOLEAN     NOT NULL DEFAULT TRUE,
    last_login_at   TIMESTAMPTZ,
    last_login_ip   TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by      UUID        REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT users_role_check CHECK (role IN ('superadmin', 'operator')),
    CONSTRAINT users_auth_type_check CHECK (auth_type IN ('local', 'ldap')),
    CONSTRAINT users_password_or_ldap CHECK (
        (auth_type = 'local' AND password_hash IS NOT NULL) OR
        (auth_type = 'ldap'  AND ldap_dn IS NOT NULL)
    )
);

CREATE TABLE IF NOT EXISTS operator_tenants (
    id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    operator_id         UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_id           UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    perm_view           BOOLEAN     NOT NULL DEFAULT TRUE,
    perm_scripts_run    BOOLEAN     NOT NULL DEFAULT FALSE,
    perm_scripts_manage BOOLEAN     NOT NULL DEFAULT FALSE,
    perm_servers_manage BOOLEAN     NOT NULL DEFAULT FALSE,
    perm_keys_manage    BOOLEAN     NOT NULL DEFAULT FALSE,
    assigned_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    assigned_by         UUID        REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT operator_tenants_unique UNIQUE (operator_id, tenant_id)
);

CREATE TABLE IF NOT EXISTS ldap_configs (
    id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID        REFERENCES tenants(id) ON DELETE CASCADE,
    name            TEXT        NOT NULL DEFAULT 'Active Directory',
    url             TEXT        NOT NULL,
    bind_dn         TEXT        NOT NULL,
    bind_password   TEXT        NOT NULL,
    base_dn         TEXT        NOT NULL,
    user_filter     TEXT        NOT NULL DEFAULT '(sAMAccountName={{username}})',
    group_filter    TEXT,
    tls_enabled     BOOLEAN     NOT NULL DEFAULT FALSE,
    tls_verify_cert BOOLEAN     NOT NULL DEFAULT TRUE,
    active          BOOLEAN     NOT NULL DEFAULT TRUE,
    last_tested_at  TIMESTAMPTZ,
    last_test_ok    BOOLEAN,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ssh_keys (
    id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name            TEXT        NOT NULL,
    description     TEXT,
    public_key      TEXT,
    private_key_enc TEXT        NOT NULL,
    key_type        TEXT        NOT NULL DEFAULT 'ed25519',
    fingerprint     TEXT,
    key_file_path   TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by      UUID        REFERENCES users(id) ON DELETE SET NULL,
    last_used_at    TIMESTAMPTZ,
    CONSTRAINT ssh_keys_name_tenant_unique UNIQUE (tenant_id, name),
    CONSTRAINT ssh_keys_type_check CHECK (key_type IN ('ed25519', 'rsa', 'ecdsa')),
    CONSTRAINT ssh_keys_source_check CHECK (private_key_enc IS NOT NULL OR key_file_path IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS servers (
    id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name              TEXT        NOT NULL,
    description       TEXT,
    hostname          TEXT,
    ip_address        INET        NOT NULL,
    os_type           TEXT        NOT NULL DEFAULT 'linux',
    os_name           TEXT,
    tags              TEXT[]      NOT NULL DEFAULT '{}',
    environment       TEXT        NOT NULL DEFAULT 'production',
    ssh_port          INTEGER     NOT NULL DEFAULT 22,
    ssh_user          TEXT,
    ssh_auth_type     TEXT        DEFAULT 'key',
    ssh_key_id        UUID,
    ssh_password      TEXT,
    winrm_port        INTEGER     NOT NULL DEFAULT 5985,
    winrm_https       BOOLEAN     NOT NULL DEFAULT FALSE,
    winrm_auth_type   TEXT        DEFAULT 'local',
    winrm_user        TEXT,
    winrm_password    TEXT,
    status            TEXT        NOT NULL DEFAULT 'unknown',
    last_seen_at      TIMESTAMPTZ,
    last_error        TEXT,
    active            BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by        UUID        REFERENCES users(id) ON DELETE SET NULL,
    sudo_password     TEXT,
    connection_method TEXT        NOT NULL DEFAULT 'auto',
    hv_api_host       TEXT,
    hv_api_port       INTEGER,
    hv_auth_id        TEXT,
    hv_secret_enc     TEXT,
    hv_verify_tls     BOOLEAN     NOT NULL DEFAULT TRUE,
    total_cpu_cores   INTEGER,
    total_ram_mb      INTEGER,
    total_disk_gb     INTEGER,
    virt_type         TEXT,
    poll_interval_sec INTEGER,
    CONSTRAINT servers_os_type_check  CHECK (os_type IN ('linux', 'windows', 'proxmox', 'esxi', 'hyperv')),
    CONSTRAINT servers_status_check   CHECK (status IN ('online', 'offline', 'warning', 'unknown')),
    CONSTRAINT servers_env_check      CHECK (environment IN ('production', 'staging', 'dev')),
    CONSTRAINT servers_poll_interval_check CHECK (poll_interval_sec IS NULL OR poll_interval_sec >= 10),
    CONSTRAINT servers_ssh_auth_check CHECK (os_type <> 'linux' OR ssh_auth_type IN ('key', 'password', 'key_and_password')),
    CONSTRAINT servers_winrm_auth_check CHECK (os_type <> 'windows' OR winrm_auth_type IN ('local', 'domain'))
);
ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_ssh_key_fk;
ALTER TABLE servers
    ADD CONSTRAINT servers_ssh_key_fk FOREIGN KEY (ssh_key_id) REFERENCES ssh_keys(id) ON DELETE SET NULL NOT VALID;

CREATE TABLE IF NOT EXISTS metrics (
    id              BIGSERIAL   PRIMARY KEY,
    server_id       UUID        NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    collected_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    cpu_percent     NUMERIC(5,2),
    ram_percent     NUMERIC(5,2),
    disk_percent    NUMERIC(5,2),
    uptime_seconds  BIGINT,
    load_avg_1m     NUMERIC(6,2),
    load_avg_5m     NUMERIC(6,2),
    load_avg_15m    NUMERIC(6,2),
    net_rx_kbps     NUMERIC(12,2),
    net_tx_kbps     NUMERIC(12,2),
    process_count   INTEGER,
    disks           JSONB,
    raw_data        JSONB
);
CREATE INDEX IF NOT EXISTS idx_metrics_server_time ON metrics (server_id, collected_at DESC);

CREATE OR REPLACE FUNCTION cleanup_old_metrics() RETURNS void AS $$
BEGIN
    DELETE FROM metrics WHERE collected_at < NOW() - INTERVAL '7 days';
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS scripts (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name        TEXT        NOT NULL,
    description TEXT,
    os_type     TEXT        NOT NULL DEFAULT 'linux',
    content     TEXT        NOT NULL,
    is_builtin  BOOLEAN     NOT NULL DEFAULT FALSE,
    timeout_sec INTEGER,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by  UUID        REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT scripts_os_type_check CHECK (os_type IN ('linux', 'windows', 'both')),
    CONSTRAINT scripts_name_tenant_unique UNIQUE (tenant_id, name),
    CONSTRAINT scripts_timeout_check CHECK (timeout_sec IS NULL OR (timeout_sec BETWEEN 60 AND 3600))
);

CREATE TABLE IF NOT EXISTS executions (
    id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    script_id       UUID        REFERENCES scripts(id) ON DELETE SET NULL,
    script_name     TEXT        NOT NULL,
    script_content  TEXT        NOT NULL,
    started_by      UUID        REFERENCES users(id) ON DELETE SET NULL,
    started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at     TIMESTAMPTZ,
    status          TEXT        NOT NULL DEFAULT 'running',
    server_count    INTEGER     NOT NULL DEFAULT 0,
    success_count   INTEGER     NOT NULL DEFAULT 0,
    error_count     INTEGER     NOT NULL DEFAULT 0,
    rule_id         UUID,
    trigger_source  TEXT        NOT NULL DEFAULT 'manual',
    CONSTRAINT executions_status_check CHECK (status IN ('running','done','failed','cancelled'))
);


CREATE TABLE IF NOT EXISTS alert_recipients (
    id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    email      TEXT        NOT NULL,
    active     BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by UUID        REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT alert_recipients_unique UNIQUE (tenant_id, email)
);

CREATE TABLE IF NOT EXISTS smtp_settings (
    id           INTEGER     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    host         TEXT,
    port         INTEGER     NOT NULL DEFAULT 587,
    username     TEXT,
    password_enc TEXT,
    from_email   TEXT,
    from_name    TEXT        NOT NULL DEFAULT 'Server Manager',
    use_tls      BOOLEAN     NOT NULL DEFAULT TRUE,
    configured   BOOLEAN     NOT NULL DEFAULT FALSE,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO smtp_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS execution_results (
    id              BIGSERIAL   PRIMARY KEY,
    execution_id    UUID        NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
    server_id       UUID        REFERENCES servers(id) ON DELETE SET NULL,
    server_name     TEXT        NOT NULL,
    server_ip       TEXT        NOT NULL,
    status          TEXT        NOT NULL DEFAULT 'pending',
    exit_code       INTEGER,
    stdout          TEXT,
    stderr          TEXT,
    started_at      TIMESTAMPTZ,
    finished_at     TIMESTAMPTZ,
    duration_ms     INTEGER,
    CONSTRAINT exec_results_status_check CHECK (status IN ('pending','running','success','error','timeout','cancelled'))
);

CREATE TABLE IF NOT EXISTS audit_log (
    id              BIGSERIAL   PRIMARY KEY,
    occurred_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    user_id         UUID        REFERENCES users(id) ON DELETE SET NULL,
    username        TEXT,
    tenant_id       UUID        REFERENCES tenants(id) ON DELETE SET NULL,
    ip_address      TEXT,
    action          TEXT        NOT NULL,
    resource_type   TEXT,
    resource_id     TEXT,
    details         JSONB,
    success         BOOLEAN     NOT NULL DEFAULT TRUE,
    error_message   TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_occurred ON audit_log (occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_user     ON audit_log (user_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_tenant   ON audit_log (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action   ON audit_log (action);
CREATE INDEX IF NOT EXISTS idx_audit_log_login_failed ON audit_log (username, occurred_at) WHERE action = 'auth.login_failed';

CREATE TABLE IF NOT EXISTS user_sessions (
    id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    refresh_token   TEXT        NOT NULL UNIQUE,
    ip_address      TEXT,
    user_agent      TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at      TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 days'),
    revoked_at      TIMESTAMPTZ,
    CONSTRAINT sessions_not_expired CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_sessions_token   ON user_sessions (refresh_token);
CREATE INDEX IF NOT EXISTS idx_sessions_user    ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON user_sessions (expires_at);

CREATE TABLE IF NOT EXISTS automation_rules (
    id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    operator_id         UUID        NOT NULL REFERENCES users(id),
    server_id           UUID        REFERENCES servers(id) ON DELETE CASCADE,
    name                TEXT        NOT NULL,
    trigger_type        TEXT        NOT NULL,
    threshold_percent   INTEGER,
    script_id           UUID        NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
    cooldown_minutes    INTEGER     NOT NULL DEFAULT 15,
    enabled             BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT automation_rules_trigger_type_check CHECK (
        trigger_type IN ('offline','recovery','cpu_high','ram_high','disk_high','exec_failed','scheduled_exec_failed')
    )
);
CREATE INDEX IF NOT EXISTS idx_automation_rules_tenant ON automation_rules (tenant_id);
CREATE INDEX IF NOT EXISTS idx_automation_rules_server ON automation_rules (server_id);

ALTER TABLE executions DROP CONSTRAINT IF EXISTS executions_rule_id_fkey;
ALTER TABLE executions
    ADD CONSTRAINT executions_rule_id_fkey FOREIGN KEY (rule_id) REFERENCES automation_rules(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS automation_last_run (
    rule_id      UUID        NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
    server_id    UUID        NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    last_run_at  TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (rule_id, server_id)
);

CREATE TABLE IF NOT EXISTS dashboard_dismissals (
    id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    operator_id   UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    server_id     UUID        NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    dismissed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT dashboard_dismissals_unique UNIQUE (operator_id, server_id)
);
CREATE INDEX IF NOT EXISTS idx_dismissals_operator ON dashboard_dismissals (operator_id);

CREATE TABLE IF NOT EXISTS virtual_machines (
    id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    hypervisor_id     UUID        NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    tenant_id         UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    vm_id_on_host     TEXT        NOT NULL,
    name              TEXT        NOT NULL,
    power_state       TEXT        NOT NULL DEFAULT 'unknown',
    cpu_cores         INTEGER,
    ram_mb            INTEGER,
    disk_gb           INTEGER,
    guest_os          TEXT,
    ip_address        TEXT,
    linked_server_id  UUID        REFERENCES servers(id) ON DELETE SET NULL,
    last_seen_at      TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    disk_sizes_gb     INTEGER[],
    vm_type           VARCHAR(20) NOT NULL DEFAULT 'vm',
    CONSTRAINT virtual_machines_hypervisor_id_vm_id_on_host_key UNIQUE (hypervisor_id, vm_id_on_host),
    CONSTRAINT virtual_machines_vm_type_check CHECK (vm_type IN ('vm', 'container'))
);
CREATE INDEX IF NOT EXISTS idx_vm_hypervisor ON virtual_machines (hypervisor_id);
CREATE INDEX IF NOT EXISTS idx_vm_tenant     ON virtual_machines (tenant_id);
-- VMLINK_V1 (20.11.2026): rucno povezivanje -- server moze biti povezan sa najvise jednom VM
CREATE UNIQUE INDEX IF NOT EXISTS uq_vm_linked_server ON virtual_machines (linked_server_id)
    WHERE linked_server_id IS NOT NULL;

-- Docker hostovi i grupisanje kontejnera po stack-u
ALTER TABLE servers ADD COLUMN IF NOT EXISTS is_docker_host BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE virtual_machines ADD COLUMN IF NOT EXISTS stack_name VARCHAR(100);
ALTER TABLE virtual_machines ADD COLUMN IF NOT EXISTS ports TEXT;
ALTER TABLE virtual_machines ADD COLUMN IF NOT EXISTS monitor_override BOOLEAN;
CREATE TABLE IF NOT EXISTS docker_stack_monitoring (
    hypervisor_id UUID         NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    stack_name    VARCHAR(100) NOT NULL,
    enabled       BOOLEAN      NOT NULL DEFAULT false,
    PRIMARY KEY (hypervisor_id, stack_name)
);

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['tenants','users','ldap_configs','servers','ssh_keys','scripts']
    LOOP
        EXECUTE format(
            'DROP TRIGGER IF EXISTS trg_updated_at ON %I;
             CREATE TRIGGER trg_updated_at BEFORE UPDATE ON %I
             FOR EACH ROW EXECUTE FUNCTION set_updated_at();', t, t);
    END LOOP;
END $$;

-- Parcijalni unique indeksi — ogranicenje vazi SAMO za aktivne redove,
-- tako da "obrisano" (active=false) ime/username/slug ponovo postaje slobodno.
CREATE UNIQUE INDEX IF NOT EXISTS tenants_name_active_unique  ON tenants (name) WHERE active = true;
CREATE UNIQUE INDEX IF NOT EXISTS tenants_slug_active_unique  ON tenants (slug) WHERE active = true;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_active_unique ON users (username) WHERE active = true;
CREATE UNIQUE INDEX IF NOT EXISTS servers_name_tenant_active_unique ON servers (tenant_id, name) WHERE active = true;

-- ── Dozvola za upravljanje mreznim uredjajima (SNMP modul) ────────────────
ALTER TABLE operator_tenants ADD COLUMN IF NOT EXISTS perm_network_manage BOOLEAN NOT NULL DEFAULT FALSE;

-- NSRV_WARN_V1 (20.11.2026): pragovi upozorenja po serveru (NULL = globalni
-- iz config.py, 0 = ne prati) i prekidac mejla za upozorenja
ALTER TABLE servers ADD COLUMN IF NOT EXISTS warn_cpu_pct  SMALLINT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS warn_ram_pct  SMALLINT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS warn_disk_pct SMALLINT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS email_alerts  BOOLEAN NOT NULL DEFAULT true;

-- ── Raw+rollup retention konfiguracija po serveru (isti duh kao poll_interval_sec) ──
ALTER TABLE servers ADD COLUMN IF NOT EXISTS raw_retention_hours   INTEGER NOT NULL DEFAULT 72;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS rollup_bucket_minutes INTEGER NOT NULL DEFAULT 1;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS rollup_retention_days INTEGER NOT NULL DEFAULT 90;
ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_retention_check;
ALTER TABLE servers ADD CONSTRAINT servers_retention_check CHECK (
    raw_retention_hours > 0 AND rollup_bucket_minutes > 0 AND rollup_retention_days > 0
);

CREATE TABLE IF NOT EXISTS metrics_rollup (
    id              BIGSERIAL   PRIMARY KEY,
    server_id       UUID        NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    bucket_start    TIMESTAMPTZ NOT NULL,
    bucket_minutes  INTEGER     NOT NULL,
    sample_count    INTEGER     NOT NULL,
    cpu_avg NUMERIC(5,2), cpu_min NUMERIC(5,2), cpu_max NUMERIC(5,2),
    ram_avg NUMERIC(5,2), ram_min NUMERIC(5,2), ram_max NUMERIC(5,2),
    disk_avg NUMERIC(5,2), disk_min NUMERIC(5,2), disk_max NUMERIC(5,2),
    net_rx_kbps_avg NUMERIC(12,2), net_tx_kbps_avg NUMERIC(12,2),
    CONSTRAINT metrics_rollup_unique UNIQUE (server_id, bucket_start, bucket_minutes)
);
CREATE INDEX IF NOT EXISTS idx_metrics_rollup_server_time ON metrics_rollup (server_id, bucket_start DESC);

-- ── SNMP: mrezni uredjaji ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS network_devices (
    id                      UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id               UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name                    TEXT        NOT NULL,
    description             TEXT,
    ip_address              INET        NOT NULL,
    device_type             TEXT        NOT NULL DEFAULT 'other',
    vendor                  TEXT,
    snmp_port               INTEGER     NOT NULL DEFAULT 161,
    snmp_version            TEXT        NOT NULL DEFAULT 'v2c',
    community_enc           TEXT,
    v3_username             TEXT,
    v3_security_level       TEXT,
    v3_auth_protocol        TEXT,
    v3_auth_password_enc    TEXT,
    v3_priv_protocol        TEXT,
    v3_priv_password_enc    TEXT,
    poll_interval_sec       INTEGER     NOT NULL DEFAULT 60,
    raw_retention_hours     INTEGER     NOT NULL DEFAULT 72,
    rollup_bucket_minutes   INTEGER     NOT NULL DEFAULT 60,
    rollup_retention_days   INTEGER     NOT NULL DEFAULT 90,
    status                  TEXT        NOT NULL DEFAULT 'unknown',
    sys_descr               TEXT,
    sys_uptime_ticks        BIGINT,
    last_seen_at            TIMESTAMPTZ,
    last_error              TEXT,
    active                  BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by              UUID        REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT network_devices_snmp_version_check CHECK (snmp_version IN ('v2c', 'v3')),
    CONSTRAINT network_devices_status_check CHECK (status IN ('online', 'offline', 'warning', 'unknown')),
    CONSTRAINT network_devices_poll_interval_check CHECK (poll_interval_sec >= 10),
    CONSTRAINT network_devices_retention_check CHECK (
        raw_retention_hours > 0 AND rollup_bucket_minutes > 0 AND rollup_retention_days > 0
    )
);
ALTER TABLE network_devices ALTER COLUMN rollup_bucket_minutes SET DEFAULT 60;
CREATE UNIQUE INDEX IF NOT EXISTS network_devices_name_tenant_active_unique
    ON network_devices (tenant_id, name) WHERE active = true;

-- Lokacija (fizicka/logicka grupa, npr. filijala/sajt) -- prosto tekstualno
-- polje sa autocomplete na frontend-u, ne posebna normalizovana tabela
-- (isti duh kao vendor polje) -- odluka od 11.8.2026, moze se kasnije
-- promoviti u posebnu tabelu ako zatreba.
ALTER TABLE network_devices ADD COLUMN IF NOT EXISTS location TEXT;
CREATE INDEX IF NOT EXISTS idx_network_devices_location ON network_devices (tenant_id, location);

-- Model uredjaja (npr. "RB4011", "Catalyst 2960") -- prosto tekstualno polje,
-- isti duh kao vendor/location. Odluka od 11.8.2026.
ALTER TABLE network_devices ADD COLUMN IF NOT EXISTS model TEXT;

-- sysObjectID (SNMPv2-MIB) -- za automatsko prepoznavanje modela uredjaja
-- (rack modul / biblioteka modela). SNMP_CLEANUP_R1, 13.11.2026.
ALTER TABLE network_devices ADD COLUMN IF NOT EXISTS sys_object_id TEXT;

-- Alarmi za mrezne uredjaje -- odvojeni toggle-i od server alarma (odluka od
-- 11.8.2026, ista podela kao alert_on_offline/recovery/warning za servere).
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS alert_network_offline BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS alert_network_recovery BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS alert_network_warning BOOLEAN NOT NULL DEFAULT false;

-- Dashboard "problematicni mrezni uredjaji" panel -- dashboard_dismissals
-- prosiren da podrzi i device_id (pored postojeceg server_id), tacno jedan
-- od ta dva mora biti postavljen. Odluka od 11.8.2026.
ALTER TABLE dashboard_dismissals ALTER COLUMN server_id DROP NOT NULL;
ALTER TABLE dashboard_dismissals ADD COLUMN IF NOT EXISTS device_id UUID REFERENCES network_devices(id) ON DELETE CASCADE;
ALTER TABLE dashboard_dismissals DROP CONSTRAINT IF EXISTS dashboard_dismissals_target_check;
ALTER TABLE dashboard_dismissals ADD CONSTRAINT dashboard_dismissals_target_check CHECK (
    (server_id IS NOT NULL AND device_id IS NULL) OR (server_id IS NULL AND device_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS dashboard_dismissals_device_unique
    ON dashboard_dismissals (operator_id, device_id) WHERE device_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS network_device_interfaces (
    id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id       UUID        NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
    if_index        INTEGER     NOT NULL,
    if_name         TEXT,
    if_descr        TEXT,
    if_alias        TEXT,
    if_type         TEXT,
    if_speed_bps    BIGINT,
    mac_address     TEXT,
    admin_status    TEXT,
    oper_status     TEXT,
    last_change_at  TIMESTAMPTZ,
    last_polled_at  TIMESTAMPTZ,
    CONSTRAINT network_device_interfaces_unique UNIQUE (device_id, if_index)
);
CREATE INDEX IF NOT EXISTS idx_ndi_device ON network_device_interfaces (device_id);
-- NW_WARN_V1 (20.11.2026): network warning logika
-- warning po interfejsu: 'errors' | 'discards' | NULL
ALTER TABLE network_device_interfaces ADD COLUMN IF NOT EXISTS warning TEXT;
-- vrsta POTVRDJENOG warninga uredjaja (za odluku o mejlu) i prekidac mejla
-- za upozorenja po uredjaju (offline/oporavak idu po tenant prekidacima)
ALTER TABLE network_devices ADD COLUMN IF NOT EXISTS warning_kind TEXT;
ALTER TABLE network_devices ADD COLUMN IF NOT EXISTS email_alerts BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS network_device_interface_metrics (
    id              BIGSERIAL   PRIMARY KEY,
    interface_id    UUID        NOT NULL REFERENCES network_device_interfaces(id) ON DELETE CASCADE,
    collected_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    in_kbps         NUMERIC(12,2),
    out_kbps        NUMERIC(12,2),
    in_errors       BIGINT,
    out_errors      BIGINT,
    in_discards     BIGINT,
    out_discards    BIGINT,
    oper_status     TEXT
);
CREATE INDEX IF NOT EXISTS idx_ndim_iface_time ON network_device_interface_metrics (interface_id, collected_at DESC);

CREATE TABLE IF NOT EXISTS network_device_interface_metrics_rollup (
    id              BIGSERIAL   PRIMARY KEY,
    interface_id    UUID        NOT NULL REFERENCES network_device_interfaces(id) ON DELETE CASCADE,
    bucket_start    TIMESTAMPTZ NOT NULL,
    bucket_minutes  INTEGER     NOT NULL,
    sample_count    INTEGER     NOT NULL,
    in_kbps_avg NUMERIC(12,2), in_kbps_min NUMERIC(12,2), in_kbps_max NUMERIC(12,2),
    out_kbps_avg NUMERIC(12,2), out_kbps_min NUMERIC(12,2), out_kbps_max NUMERIC(12,2),
    in_errors_sum BIGINT, out_errors_sum BIGINT,
    in_discards_sum BIGINT, out_discards_sum BIGINT,
    CONSTRAINT ndim_rollup_unique UNIQUE (interface_id, bucket_start, bucket_minutes)
);
CREATE INDEX IF NOT EXISTS idx_ndim_rollup_iface_time ON network_device_interface_metrics_rollup (interface_id, bucket_start DESC);
CREATE TABLE IF NOT EXISTS pending_notifications (
    id              BIGSERIAL   PRIMARY KEY,
    tenant_id       UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    resource_type   TEXT        NOT NULL,
    resource_id     UUID        NOT NULL,
    resource_name   TEXT        NOT NULL,
    old_status      TEXT        NOT NULL,
    new_status      TEXT        NOT NULL,
    error_message   TEXT,
    cpu_percent     NUMERIC(5,2),
    ram_percent     NUMERIC(5,2),
    disk_percent    NUMERIC(5,2),
    occurred_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pending_notifications_tenant ON pending_notifications (tenant_id, occurred_at);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_updated_at' AND tgrelid = 'network_devices'::regclass) THEN
        CREATE TRIGGER trg_updated_at BEFORE UPDATE ON network_devices
            FOR EACH ROW EXECUTE FUNCTION set_updated_at();
    END IF;
END $$;

GRANT USAGE ON SCHEMA public TO servermanager;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO servermanager;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO servermanager;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO servermanager;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO servermanager;

INSERT INTO schema_versions (version, description)
VALUES (1, 'Inicijalna sema')
ON CONFLICT (version) DO NOTHING;

-- UPS uredjaji -- SOPSTVENA kategorija, ne mrezni uredjaji (nemaju funkciju
-- u mrezi). Odluka 9.11.2026. Prva faza samo NUT izvor (source='nut'),
-- SNMP (RFC 1628 / vendor MIB) se dodaje kad bude uredjaja za test.
CREATE TABLE IF NOT EXISTS ups_devices (
    id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name                  TEXT        NOT NULL,
    description           TEXT,
    location              TEXT,
    source                TEXT        NOT NULL DEFAULT 'nut',
    host                  TEXT        NOT NULL,
    port              INTEGER     NOT NULL DEFAULT 3493,
    device_name          TEXT        NOT NULL DEFAULT 'ups',
    username          TEXT,
    password_enc      TEXT,
    poll_interval_sec     INTEGER     NOT NULL DEFAULT 15,
    raw_retention_hours   INTEGER     NOT NULL DEFAULT 72,
    rollup_bucket_minutes INTEGER     NOT NULL DEFAULT 5,
    rollup_retention_days INTEGER     NOT NULL DEFAULT 90,
    status                TEXT        NOT NULL DEFAULT 'unknown',
    ups_status_raw        TEXT,
    replace_battery       BOOLEAN     NOT NULL DEFAULT FALSE,
    manufacturer          TEXT,
    model                 TEXT,
    firmware              TEXT,
    ups_type              TEXT,
    raw_vars              JSONB,
    last_seen_at          TIMESTAMPTZ,
    last_error            TEXT,
    active                BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by            UUID        REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT ups_devices_source_check CHECK (source IN ('nut', 'viewpower')),
    CONSTRAINT ups_devices_status_check CHECK (status IN
        ('online', 'warning', 'on_battery', 'low_battery', 'offline', 'unknown')),
    CONSTRAINT ups_devices_poll_interval_check CHECK (poll_interval_sec >= 10),
    CONSTRAINT ups_devices_retention_check CHECK (
        raw_retention_hours > 0 AND rollup_bucket_minutes > 0 AND rollup_retention_days > 0)
);
CREATE INDEX IF NOT EXISTS idx_ups_devices_tenant ON ups_devices (tenant_id);

-- ups_devices_rename_2026_11: neutralna imena kolona (vise izvora: NUT, ViewPower...)
-- i 'viewpower' kao dozvoljen izvor. Idempotentno za postojece instalacije.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='ups_devices' AND column_name='nut_port') THEN
    ALTER TABLE ups_devices RENAME COLUMN nut_port TO port;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='ups_devices' AND column_name='nut_ups_name') THEN
    ALTER TABLE ups_devices RENAME COLUMN nut_ups_name TO device_name;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='ups_devices' AND column_name='nut_username') THEN
    ALTER TABLE ups_devices RENAME COLUMN nut_username TO username;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='ups_devices' AND column_name='nut_password_enc') THEN
    ALTER TABLE ups_devices RENAME COLUMN nut_password_enc TO password_enc;
  END IF;
END $$;
ALTER TABLE ups_devices DROP CONSTRAINT IF EXISTS ups_devices_source_check;
ALTER TABLE ups_devices ADD CONSTRAINT ups_devices_source_check CHECK (source IN ('nut', 'viewpower'));
-- 13.11.2026: dnevnik dogadjaja izvora (ViewPower) i poll 15s
ALTER TABLE ups_devices ADD COLUMN IF NOT EXISTS last_event_id BIGINT;
ALTER TABLE ups_devices ALTER COLUMN poll_interval_sec SET DEFAULT 15;

-- Raw UPS metrike. battery_charge je NULL kad je vrednost nepouzdana
-- (npr. Megatec drajver javlja napon po celiji -> charge 0 uz OL bez LB).
CREATE TABLE IF NOT EXISTS ups_metrics (
    id                  BIGSERIAL   PRIMARY KEY,
    ups_id              UUID        NOT NULL REFERENCES ups_devices(id) ON DELETE CASCADE,
    collected_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    status              TEXT,
    battery_charge      NUMERIC(5,1),
    battery_runtime_sec INTEGER,
    battery_voltage     NUMERIC(7,2),
    load_percent        NUMERIC(5,1),
    input_voltage       NUMERIC(6,1),
    output_voltage      NUMERIC(6,1),
    input_frequency     NUMERIC(5,2),
    temperature         NUMERIC(5,1)
);
CREATE INDEX IF NOT EXISTS idx_ups_metrics_ups_time ON ups_metrics (ups_id, collected_at DESC);

CREATE TABLE IF NOT EXISTS ups_metrics_rollup (
    id                  BIGSERIAL   PRIMARY KEY,
    ups_id              UUID        NOT NULL REFERENCES ups_devices(id) ON DELETE CASCADE,
    bucket_start        TIMESTAMPTZ NOT NULL,
    bucket_minutes      INTEGER     NOT NULL,
    sample_count        INTEGER     NOT NULL,
    load_avg NUMERIC(5,1), load_min NUMERIC(5,1), load_max NUMERIC(5,1),
    charge_avg NUMERIC(5,1), charge_min NUMERIC(5,1),
    runtime_min_sec INTEGER,
    input_v_avg NUMERIC(6,1), input_v_min NUMERIC(6,1), input_v_max NUMERIC(6,1),
    output_v_avg NUMERIC(6,1),
    temp_avg NUMERIC(5,1), temp_max NUMERIC(5,1),
    on_battery_samples  INTEGER     NOT NULL DEFAULT 0,
    CONSTRAINT ups_rollup_unique UNIQUE (ups_id, bucket_start, bucket_minutes)
);

-- Alarmi za UPS -- odvojen set toggle-a (odluka 9.11.2026).
-- on_battery pokriva i on_battery i low_battery; ti statusi i oporavak
-- posle baterije idu mejlom ODMAH (mimo digest kasnjenja).
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS alert_ups_on_battery BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS alert_ups_offline    BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS alert_ups_recovery   BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS alert_ups_warning    BOOLEAN NOT NULL DEFAULT false;

-- Dozvola za upravljanje UPS uredjajima -- odvojena od perm_network_manage.
ALTER TABLE operator_tenants ADD COLUMN IF NOT EXISTS perm_ups_manage BOOLEAN NOT NULL DEFAULT FALSE;

-- ── Infrastruktura: lokacije (sobe), rackovi, uredjaji u racku (13.11.2026) ──
-- Fizicka dokumentacija -- nista ovde ne menja mrezu. Sve je po tenantu.
-- Izgled uredjaja dolazi iz biblioteke modela (backend/app/device_models),
-- infra_devices.model_id je MEKA referenca na id modela (nije FK).

CREATE TABLE IF NOT EXISTS infra_rooms (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name        TEXT        NOT NULL,
    location    TEXT,                       -- zgrada / adresa (isti duh kao network_devices.location)
    floor       TEXT,
    notes       TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT infra_rooms_name_unique UNIQUE (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS infra_racks (
    id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id         UUID        NOT NULL REFERENCES infra_rooms(id) ON DELETE CASCADE,
    name            TEXT        NOT NULL,
    height_u        INTEGER     NOT NULL DEFAULT 42,
    units_from_top  BOOLEAN     NOT NULL DEFAULT FALSE,  -- U1 na vrhu (kako je odstampano na racku)
    sort_order      INTEGER     NOT NULL DEFAULT 0,
    notes           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT infra_racks_name_unique UNIQUE (room_id, name),
    CONSTRAINT infra_racks_height_check CHECK (height_u BETWEEN 1 AND 60)
);
CREATE INDEX IF NOT EXISTS idx_infra_racks_room ON infra_racks (room_id);

-- Uredjaj u sobi: u racku (rack_id + rack_position) ili "bez mesta" u sobi.
-- rack_position = NAJNIZI broj U koji uredjaj zauzima (nezavisno od smera
-- numeracije racka). Preklapanje se proverava u aplikaciji (u transakciji,
-- uz zakljucan red racka).
-- Veza sa monitoringom: najvise jedna od tri (mreza / server / UPS); brisanje
-- monitorisanog uredjaja NE brise dokumentaciju (SET NULL).
CREATE TABLE IF NOT EXISTS infra_devices (
    id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    room_id            UUID        NOT NULL REFERENCES infra_rooms(id) ON DELETE CASCADE,
    rack_id            UUID        REFERENCES infra_racks(id) ON DELETE SET NULL,
    rack_position      INTEGER,
    height_u           INTEGER     NOT NULL DEFAULT 1,  -- kopija iz modela pri dodavanju
    model_id           TEXT,
    name               TEXT        NOT NULL,
    serial_number      TEXT,
    notes              TEXT,
    network_device_id  UUID        REFERENCES network_devices(id) ON DELETE SET NULL,
    server_id          UUID        REFERENCES servers(id) ON DELETE SET NULL,
    ups_id             UUID        REFERENCES ups_devices(id) ON DELETE SET NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT infra_devices_place_check CHECK ((rack_id IS NULL) = (rack_position IS NULL)),
    CONSTRAINT infra_devices_pos_check CHECK (rack_position IS NULL OR rack_position >= 1),
    CONSTRAINT infra_devices_height_check CHECK (height_u BETWEEN 1 AND 60),
    CONSTRAINT infra_devices_link_check CHECK (num_nonnulls(network_device_id, server_id, ups_id) <= 1)
);
CREATE INDEX IF NOT EXISTS idx_infra_devices_room ON infra_devices (room_id);
CREATE INDEX IF NOT EXISTS idx_infra_devices_rack ON infra_devices (rack_id);
CREATE UNIQUE INDEX IF NOT EXISTS infra_devices_netdev_unique ON infra_devices (network_device_id) WHERE network_device_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS infra_devices_server_unique ON infra_devices (server_id) WHERE server_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS infra_devices_ups_unique    ON infra_devices (ups_id) WHERE ups_id IS NOT NULL;

-- Kad rack nestane (ON DELETE SET NULL) pozicija gubi smisao -- brise se i ona,
-- inace bi infra_devices_place_check oborio brisanje racka.
CREATE OR REPLACE FUNCTION infra_devices_clear_position() RETURNS trigger AS $$
BEGIN
    IF NEW.rack_id IS NULL THEN
        NEW.rack_position := NULL;
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_infra_devices_clear_position ON infra_devices;
CREATE TRIGGER trg_infra_devices_clear_position
    BEFORE UPDATE OF rack_id ON infra_devices
    FOR EACH ROW EXECUTE FUNCTION infra_devices_clear_position();

GRANT SELECT, INSERT, UPDATE, DELETE ON infra_rooms, infra_racks, infra_devices TO servermanager;

-- ── Infrastruktura: podaci o portovima i kablovi (pecovanje) (13.11.2026) ──
-- Portovi se NE prepisuju u bazu -- spisak portova uvek dolazi iz modela.
-- Ovde se cuva samo ono sto korisnik unese (modul u SFP slotu, oznaka) i
-- kablovi. Port se identifikuje kljucem iz modela (port_key): ime porta, a
-- za combo SFP "ime@sfp" (combo deli ime sa RJ45 parom).

CREATE TABLE IF NOT EXISTS infra_port_info (
    device_id   UUID        NOT NULL REFERENCES infra_devices(id) ON DELETE CASCADE,
    port_key    TEXT        NOT NULL,
    module      TEXT,                   -- SFP: 'none' = prazan slot, inace tip modula
    label       TEXT,
    notes       TEXT,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (device_id, port_key)
);

-- Kabl ima tacno dva kraja. Strana (front/rear) je bitna samo kod panela
-- (patch / opticki): prednja strana = patch kabl, zadnja = instalacija.
-- Ostali uredjaji imaju samo 'front' (sam port).
CREATE TABLE IF NOT EXISTS infra_cables (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    cable_type  TEXT,
    color       TEXT,
    length_m    NUMERIC(7,2),
    label       TEXT,
    notes       TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT infra_cables_length_check CHECK (length_m IS NULL OR length_m > 0)
);
CREATE INDEX IF NOT EXISTS idx_infra_cables_tenant ON infra_cables (tenant_id);

CREATE TABLE IF NOT EXISTS infra_cable_ends (
    cable_id    UUID        NOT NULL REFERENCES infra_cables(id) ON DELETE CASCADE,
    end_no      SMALLINT    NOT NULL,
    device_id   UUID        NOT NULL REFERENCES infra_devices(id) ON DELETE CASCADE,
    port_key    TEXT        NOT NULL,
    side        TEXT        NOT NULL DEFAULT 'front',
    PRIMARY KEY (cable_id, end_no),
    CONSTRAINT infra_cable_ends_end_check  CHECK (end_no IN (1, 2)),
    CONSTRAINT infra_cable_ends_side_check CHECK (side IN ('front', 'rear')),
    -- jedan kabl po strani porta
    CONSTRAINT infra_cable_ends_port_unique UNIQUE (device_id, port_key, side)
);

-- Kad nestane uredjaj, nestaje i kraj kabla (CASCADE) -- kabl sa jednim
-- krajem nema smisla, brise se ceo.
CREATE OR REPLACE FUNCTION infra_cable_ends_cleanup() RETURNS trigger AS $$
BEGIN
    DELETE FROM infra_cables c WHERE c.id = OLD.cable_id
       AND (SELECT COUNT(*) FROM infra_cable_ends e WHERE e.cable_id = OLD.cable_id) < 2;
    RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_infra_cable_ends_cleanup ON infra_cable_ends;
CREATE TRIGGER trg_infra_cable_ends_cleanup
    AFTER DELETE ON infra_cable_ends
    FOR EACH ROW EXECUTE FUNCTION infra_cable_ends_cleanup();

GRANT SELECT, INSERT, UPDATE, DELETE ON infra_port_info, infra_cables, infra_cable_ends TO servermanager;

-- RACK_NIC_V1 (20.11.2026): mrezni portovi servera u racku (samo Zoom prikaz).
-- server_nics: fizicki NIC-ovi iz monitoringa (poslednje vidjeno stanje).
CREATE TABLE IF NOT EXISTS server_nics (
    server_id     UUID        NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name          TEXT        NOT NULL,
    mac           TEXT,
    speed_mbps    INTEGER,
    oper_status   TEXT,
    last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (server_id, name)
);
-- infra_device_nics: rucno dodati portovi stavke u racku (iLO/iDRAC, nemonitorisani)
CREATE TABLE IF NOT EXISTS infra_device_nics (
    device_id  UUID     NOT NULL REFERENCES infra_devices(id) ON DELETE CASCADE,
    name       TEXT     NOT NULL,
    type       TEXT     NOT NULL DEFAULT 'rj45',
    sort       SMALLINT NOT NULL DEFAULT 0,
    PRIMARY KEY (device_id, name),
    CONSTRAINT infra_device_nics_type_check CHECK (type IN ('rj45', 'sfp', 'sfp+', 'sfp28', 'qsfp+'))
);
GRANT SELECT, INSERT, UPDATE, DELETE ON server_nics, infra_device_nics TO servermanager;

-- ── Infrastruktura: lokacija (objekat) -> prostorija -> rack (13.11.2026) ──
-- infra_rooms su do sada bile "lokacije"; sada su PROSTORIJE unutar lokacije.
-- Postojece prostorije dobijaju lokaciju po polju "Zgrada / adresa"
-- (infra_rooms.location); bez njega idu u "Glavna lokacija".

CREATE TABLE IF NOT EXISTS infra_sites (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name        TEXT        NOT NULL,
    address     TEXT,
    notes       TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT infra_sites_name_unique UNIQUE (tenant_id, name)
);

ALTER TABLE infra_rooms ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES infra_sites(id) ON DELETE RESTRICT;

INSERT INTO infra_sites (tenant_id, name)
SELECT DISTINCT tenant_id, COALESCE(NULLIF(btrim(location), ''), 'Glavna lokacija')
FROM infra_rooms WHERE site_id IS NULL
ON CONFLICT (tenant_id, name) DO NOTHING;

UPDATE infra_rooms r SET site_id = s.id
FROM infra_sites s
WHERE r.site_id IS NULL AND s.tenant_id = r.tenant_id
  AND s.name = COALESCE(NULLIF(btrim(r.location), ''), 'Glavna lokacija');

ALTER TABLE infra_rooms ALTER COLUMN site_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_infra_rooms_site ON infra_rooms (site_id);

-- naziv prostorije je jedinstven u okviru lokacije (ne vise celog tenanta)
ALTER TABLE infra_rooms DROP CONSTRAINT IF EXISTS infra_rooms_name_unique;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'infra_rooms_site_name_unique') THEN
        ALTER TABLE infra_rooms ADD CONSTRAINT infra_rooms_site_name_unique UNIQUE (site_id, name);
    END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON infra_sites TO servermanager;

-- ── RACK_ATTACH_V1: logicka veza stavki u racku (20.11.2026) ──
-- npr. ekstenzija (JBOD) -> NAS/server. Nije kabl: ne ulazi u pecovanje ni trace.
ALTER TABLE infra_devices ADD COLUMN IF NOT EXISTS attached_to_id UUID REFERENCES infra_devices(id) ON DELETE SET NULL;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'infra_devices_attach_self_check') THEN
        ALTER TABLE infra_devices ADD CONSTRAINT infra_devices_attach_self_check
            CHECK (attached_to_id IS NULL OR attached_to_id <> id);
    END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_infra_devices_attached ON infra_devices (attached_to_id) WHERE attached_to_id IS NOT NULL;

-- ── WEBPROXY_V1: web interfejs uredjaja kroz Server Manager (2.12.2026) ──
-- port iz opsega (Nginx) vezan za korisnika, IP i token; istice posle neaktivnosti
CREATE TABLE IF NOT EXISTS web_proxy_sessions (
    port            INTEGER     PRIMARY KEY,
    token           TEXT        NOT NULL,
    client_ip       INET        NOT NULL,
    user_id         UUID        REFERENCES users(id) ON DELETE CASCADE,
    username        TEXT,
    tenant_id       UUID        REFERENCES tenants(id) ON DELETE CASCADE,
    resource_type   TEXT        NOT NULL,
    resource_id     UUID        NOT NULL,
    target_scheme   TEXT        NOT NULL CHECK (target_scheme IN ('http', 'https')),
    target_host     TEXT        NOT NULL,
    target_port     INTEGER     NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_web_proxy_sessions_resource ON web_proxy_sessions (resource_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON web_proxy_sessions TO servermanager;

-- web interfejs mreznog uredjaja: NULL = automatski (HTTPS 443 pa HTTP 80)
ALTER TABLE network_devices ADD COLUMN IF NOT EXISTS web_scheme TEXT;
ALTER TABLE network_devices ADD COLUMN IF NOT EXISTS web_port   INTEGER;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'network_devices_web_check') THEN
        ALTER TABLE network_devices ADD CONSTRAINT network_devices_web_check CHECK (
            (web_scheme IS NULL OR web_scheme IN ('http', 'https')) AND
            (web_port IS NULL OR web_port BETWEEN 1 AND 65535));
    END IF;
END $$;

-- ── WEBPROXY_SRV_V1: web interfejs servera + upravljacka kartica (iLO/iDRAC/IPMI) ──
-- web_*: Proxmox/ESXi imaju podrazumevani web (8006/443), ostali samo ako je podeseno
ALTER TABLE servers ADD COLUMN IF NOT EXISTS web_scheme  TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS web_port    INTEGER;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS mgmt_ip     INET;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS mgmt_scheme TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS mgmt_port   INTEGER;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'servers_web_check') THEN
        ALTER TABLE servers ADD CONSTRAINT servers_web_check CHECK (
            (web_scheme  IS NULL OR web_scheme  IN ('http', 'https')) AND
            (mgmt_scheme IS NULL OR mgmt_scheme IN ('http', 'https')) AND
            (web_port  IS NULL OR web_port  BETWEEN 1 AND 65535) AND
            (mgmt_port IS NULL OR mgmt_port BETWEEN 1 AND 65535));
    END IF;
END $$;

-- ── PATCHING_V1: rucni patching servera (2.12.2026) ──
-- patch_require_approval: primenu (ne proveru) mora da odobri superadmin
-- patch_mute_until: dok traje azuriranje (+10 min) nema mejla/automatizacije za promene statusa
ALTER TABLE servers ADD COLUMN IF NOT EXISTS patch_require_approval BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS patch_mute_until TIMESTAMPTZ;
-- WINRM_FB_V1: kojim putem je prosao poslednji uspesan poll (ssh | fallback | winrm)
ALTER TABLE servers ADD COLUMN IF NOT EXISTS conn_via VARCHAR(10);

-- BACKUP_KEY_V1: ENCRYPTION_KEY sifrovan backup lozinkom (scrypt + AES-GCM) -- ide u svaki
-- *.smbak backup; sama backup lozinka se NE cuva. Jedan red (id=1).
CREATE TABLE IF NOT EXISTS backup_settings (
    id          INTEGER     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    wrapped_key JSONB,
    updated_at  TIMESTAMPTZ,
    updated_by  UUID        REFERENCES users(id) ON DELETE SET NULL
);
GRANT SELECT, INSERT, UPDATE, DELETE ON backup_settings TO servermanager;
CREATE TABLE IF NOT EXISTS patch_runs (
    id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    server_id          UUID        NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    os_family          TEXT,                    -- debian | rhel | alpine | windows
    status             TEXT        NOT NULL DEFAULT 'checking',
    packages           JSONB,                   -- rezultat provere
    held_back          JSONB,                   -- apt "kept back"
    selected           JSONB,                   -- NULL = sve
    pause_updaters     BOOLEAN     NOT NULL DEFAULT false,
    paused_units       JSONB,
    blockers           JSONB,                   -- {locks, updaters} pri proveri
    check_output       TEXT,
    apply_output       TEXT,
    error              TEXT,
    failure_reason     JSONB,                   -- {code, title, detail, hint}
    reboot_required    BOOLEAN,
    reboot_packages    JSONB,
    remote             JSONB,                   -- {platform, mode} kad je azuriranje pokrenuto na serveru
    checked_by         UUID        REFERENCES users(id) ON DELETE SET NULL,
    checked_by_name    TEXT,
    requested_by       UUID        REFERENCES users(id) ON DELETE SET NULL,
    requested_by_name  TEXT,
    approved_by        UUID        REFERENCES users(id) ON DELETE SET NULL,
    approved_by_name   TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    check_done_at      TIMESTAMPTZ,
    requested_at       TIMESTAMPTZ,
    started_at         TIMESTAMPTZ,
    completed_at       TIMESTAMPTZ,
    CONSTRAINT patch_runs_status_check CHECK (status IN ('checking', 'check_failed', 'up_to_date', 'available',
        'pending_approval', 'running', 'completed', 'failed', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_patch_runs_server ON patch_runs (server_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_patch_runs_tenant ON patch_runs (tenant_id, created_at DESC);
-- najvise jedna provera ili primena u toku po serveru
CREATE UNIQUE INDEX IF NOT EXISTS patch_runs_one_active ON patch_runs (server_id) WHERE status IN ('checking', 'running');
GRANT SELECT, INSERT, UPDATE, DELETE ON patch_runs TO servermanager;

-- ── PATCHING_REBOOT_V1: restart posle primene (2.12.2026) ──
-- restart postoji samo posle primene; gde primenu odobrava superadmin, odobrava i restart
ALTER TABLE patch_runs ADD COLUMN IF NOT EXISTS auto_reboot             BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE patch_runs ADD COLUMN IF NOT EXISTS reboot_status           TEXT;  -- pending_approval|rebooting|done|failed
ALTER TABLE patch_runs ADD COLUMN IF NOT EXISTS reboot_requested_by_name TEXT;
ALTER TABLE patch_runs ADD COLUMN IF NOT EXISTS reboot_approved_by_name TEXT;
ALTER TABLE patch_runs ADD COLUMN IF NOT EXISTS reboot_started_at       TIMESTAMPTZ;
ALTER TABLE patch_runs ADD COLUMN IF NOT EXISTS reboot_done_at          TIMESTAMPTZ;
ALTER TABLE patch_runs ADD COLUMN IF NOT EXISTS reboot_error            TEXT;
ALTER TABLE patch_runs ADD COLUMN IF NOT EXISTS reboot_downtime_sec     INTEGER;
ALTER TABLE patch_runs ADD COLUMN IF NOT EXISTS reboot_boot_id          TEXT;  -- boot id pre restarta (heartbeat)
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patch_runs_reboot_status_check') THEN
        ALTER TABLE patch_runs ADD CONSTRAINT patch_runs_reboot_status_check CHECK (
            reboot_status IS NULL OR reboot_status IN ('pending_approval', 'rebooting', 'done', 'failed'));
    END IF;
END $$;

-- ── PATCHING_SCHED_V2: zakazani patching -- politike sa cron rasporedom (2.12.2026) ──
-- zamenjuje SCHED_V1 (prozori + politika) iz istog dana -- ciscenje ako je V1 primenjen
ALTER TABLE patch_runs DROP COLUMN IF EXISTS window_run_id;
DROP TABLE IF EXISTS patch_window_runs;
DROP TABLE IF EXISTS patch_policies;
ALTER TABLE servers DROP COLUMN IF EXISTS patch_window_id;
DROP TABLE IF EXISTS patch_windows;
ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_patch_mode_check;
ALTER TABLE servers DROP COLUMN IF EXISTS patch_mode;
ALTER TABLE servers DROP COLUMN IF EXISTS patch_auto_reboot;
ALTER TABLE servers DROP COLUMN IF EXISTS patch_pause_updaters;
ALTER TABLE servers DROP COLUMN IF EXISTS patch_policy_by_superadmin;
ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_patch_scope_check;
ALTER TABLE servers DROP COLUMN IF EXISTS patch_scope;
DO $$ BEGIN   -- probna verzija sa poljem "frequency" (nije izlazila van razvoja)
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'patch_schedules' AND column_name = 'frequency') THEN
        ALTER TABLE patch_runs DROP COLUMN IF EXISTS schedule_run_id;
        DROP TABLE IF EXISTS patch_schedule_runs;
        DROP TABLE IF EXISTS patch_schedules;
    END IF;
END $$;


-- server bez automatskog patchinga (ni tenantske ni sopstvene politike)
ALTER TABLE servers ADD COLUMN IF NOT EXISTS patch_automation_off BOOLEAN NOT NULL DEFAULT false;


ALTER TABLE patch_runs ADD COLUMN IF NOT EXISTS triggered_by    TEXT NOT NULL DEFAULT 'user';  -- user | schedule

-- ── SCHED_UNIFIED_V1: objedinjeno zakazivanje (3.12.2026) ──────────────────
-- Jedna tabela rasporeda za sve kategorije (script | patch) + zajednicka istorija.
-- Zamenjuje scheduled_jobs (skripte) i patch_schedules/patch_schedule_runs (patching);
-- postojeci redovi se prenose SA ISTIM ID-jevima, stare tabele ostaju kao *_old do 1.0.
-- cron: standardnih 5 polja (dan u nedelji 0/7 = nedelja, kao u cron-u); dan u mesecu
-- moze i "2nd-wed" / "last-sat". run_once_at = jednokratno (umesto crona).
-- patching params: action, duration_min, auto_reboot, pause_updaters, max_parallel
CREATE TABLE IF NOT EXISTS schedules (
    id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    category          TEXT        NOT NULL CHECK (category IN ('script', 'patch')),
    name              TEXT        NOT NULL,
    cron_expression   TEXT,
    run_once_at       TIMESTAMPTZ,
    active            BOOLEAN     NOT NULL DEFAULT true,
    notify_on_failure BOOLEAN     NOT NULL DEFAULT true,
    notify_always     BOOLEAN     NOT NULL DEFAULT false,
    script_id         UUID        REFERENCES scripts(id) ON DELETE CASCADE,   -- skripte
    server_ids        UUID[]      NOT NULL DEFAULT '{}',                       -- skripte
    server_id         UUID        REFERENCES servers(id) ON DELETE CASCADE,   -- patching: jedan server (NULL = tenant)
    params            JSONB       NOT NULL DEFAULT '{}',
    set_by_superadmin BOOLEAN     NOT NULL DEFAULT false,
    created_by        UUID        REFERENCES users(id) ON DELETE SET NULL,
    updated_by_name   TEXT,
    last_run_at       TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT schedules_name_tenant_unique UNIQUE (tenant_id, name),
    CONSTRAINT schedules_when_check CHECK ((cron_expression IS NULL) <> (run_once_at IS NULL)),
    CONSTRAINT schedules_script_check CHECK (category <> 'script' OR script_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_schedules_tenant ON schedules (tenant_id, category);
DROP TRIGGER IF EXISTS trg_updated_at ON schedules;
CREATE TRIGGER trg_updated_at BEFORE UPDATE ON schedules FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON schedules TO servermanager;

CREATE TABLE IF NOT EXISTS schedule_runs (
    id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    schedule_id   UUID        REFERENCES schedules(id) ON DELETE SET NULL,
    category      TEXT        NOT NULL,
    schedule_name TEXT        NOT NULL,
    server_name   TEXT,                           -- patching politika servera
    occurrence    TIMESTAMPTZ NOT NULL,           -- planirani pocetak
    ends_at       TIMESTAMPTZ,                    -- patching: kraj trajanja
    manual        BOOLEAN     NOT NULL DEFAULT false,
    status        TEXT        NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled', 'interrupted', 'skipped')),
    summary       JSONB,                          -- patching: [{server, result, note, runId}]
    execution_id  UUID        REFERENCES executions(id) ON DELETE SET NULL,   -- skripte
    emailed       BOOLEAN     NOT NULL DEFAULT false,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at    TIMESTAMPTZ,
    finished_at   TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS schedule_runs_once ON schedule_runs (schedule_id, occurrence);
CREATE INDEX IF NOT EXISTS idx_schedule_runs_tenant ON schedule_runs (tenant_id, occurrence DESC);
GRANT SELECT, INSERT, UPDATE, DELETE ON schedule_runs TO servermanager;

ALTER TABLE patch_runs ADD COLUMN IF NOT EXISTS schedule_run_id UUID;

-- migracija (idempotentna: radi samo dok stare tabele postoje pod starim imenom)
DO $$ BEGIN
    IF to_regclass('public.scheduled_jobs') IS NOT NULL THEN
        INSERT INTO schedules (id, tenant_id, category, name, cron_expression, active, notify_on_failure,
                               notify_always, script_id, server_ids, created_by, last_run_at, created_at, updated_at)
        SELECT id, tenant_id, 'script', name, cron_expression, active, notify_on_failure,
               notify_always, script_id, server_ids, created_by, last_run_at, created_at, updated_at
          FROM scheduled_jobs
        ON CONFLICT (id) DO NOTHING;
        -- poslednje izvrsavanje skripte postaje prvi red istorije
        INSERT INTO schedule_runs (tenant_id, schedule_id, category, schedule_name, occurrence, status,
                                   execution_id, started_at, finished_at)
        SELECT sj.tenant_id, sj.id, 'script', sj.name, COALESCE(e.started_at, sj.last_run_at),
               CASE e.status WHEN 'running' THEN 'interrupted' ELSE e.status END,
               e.id, e.started_at, e.finished_at
          FROM scheduled_jobs sj JOIN executions e ON e.id = sj.last_execution_id
        ON CONFLICT (schedule_id, occurrence) DO NOTHING;
        IF to_regclass('public.scheduled_jobs_old') IS NULL THEN
            ALTER TABLE scheduled_jobs RENAME TO scheduled_jobs_old;
        ELSE
            DROP TABLE scheduled_jobs;
        END IF;
    END IF;

    IF to_regclass('public.patch_schedules') IS NOT NULL THEN
        INSERT INTO schedules (id, tenant_id, category, name, cron_expression, active, notify_on_failure,
                               notify_always, server_id, params, set_by_superadmin, created_by,
                               updated_by_name, last_run_at, created_at, updated_at)
        SELECT p.id, p.tenant_id, 'patch',
               CASE WHEN p.rn > 1 OR EXISTS (SELECT 1 FROM schedules x WHERE x.tenant_id = p.tenant_id AND x.name = p.name)
                    THEN p.name || ' (patching' || CASE WHEN p.rn > 1 THEN ' ' || p.rn ELSE '' END || ')'
                    ELSE p.name END,
               p.cron_expression, p.active, p.notify_on_failure, p.notify_always, p.server_id,
               jsonb_build_object('action', p.action, 'duration_min', p.duration_min, 'auto_reboot', p.auto_reboot,
                                  'pause_updaters', p.pause_updaters, 'max_parallel', p.max_parallel),
               p.set_by_superadmin, p.created_by, p.updated_by_name, p.last_run_at, p.created_at, p.updated_at
          FROM (SELECT *, row_number() OVER (PARTITION BY tenant_id, name ORDER BY created_at) AS rn
                  FROM patch_schedules) p
        ON CONFLICT (id) DO NOTHING;
    END IF;

    IF to_regclass('public.patch_schedule_runs') IS NOT NULL THEN
        INSERT INTO schedule_runs (id, tenant_id, schedule_id, category, schedule_name, server_name, occurrence,
                                   ends_at, manual, status, summary, emailed, created_at, started_at, finished_at)
        SELECT r.id, r.tenant_id, CASE WHEN EXISTS (SELECT 1 FROM schedules x WHERE x.id = r.schedule_id) THEN r.schedule_id END,
               'patch', r.schedule_name, r.server_name, r.occurrence, r.ends_at, r.manual, r.status, r.summary,
               r.emailed, r.created_at, r.started_at, r.finished_at
          FROM patch_schedule_runs r
        ON CONFLICT (id) DO NOTHING;
        ALTER TABLE patch_runs DROP CONSTRAINT IF EXISTS patch_runs_schedule_run_id_fkey;
        UPDATE patch_runs SET schedule_run_id = NULL
         WHERE schedule_run_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM schedule_runs x WHERE x.id = patch_runs.schedule_run_id);
        IF to_regclass('public.patch_schedule_runs_old') IS NULL THEN
            ALTER TABLE patch_schedule_runs RENAME TO patch_schedule_runs_old;
        ELSE
            DROP TABLE patch_schedule_runs;
        END IF;
    END IF;

    IF to_regclass('public.patch_schedules') IS NOT NULL THEN
        IF to_regclass('public.patch_schedules_old') IS NULL THEN
            ALTER TABLE patch_schedules RENAME TO patch_schedules_old;
        ELSE
            DROP TABLE patch_schedules;
        END IF;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patch_runs_schedule_run_id_fkey') THEN
        ALTER TABLE patch_runs ADD CONSTRAINT patch_runs_schedule_run_id_fkey
            FOREIGN KEY (schedule_run_id) REFERENCES schedule_runs(id) ON DELETE SET NULL;
    END IF;
END $$;
SCHEMA

    # Superadmin lozinka — generisemo hash dinamicki
    info "Kreiram superadmin korisnika..."
    local HASH
    HASH=$("${VENV_DIR}/bin/python" -c "import bcrypt; print(bcrypt.hashpw(b'ChangeMe123!', bcrypt.gensalt(12)).decode())")

    sudo -u postgres psql -d "$DB_NAME" -q << SQLEOF
INSERT INTO users (username, password_hash, full_name, role, auth_type)
VALUES ('superadmin', '${HASH}', 'Super Administrator', 'superadmin', 'local')
ON CONFLICT (username) DO NOTHING;
SQLEOF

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

    if [[ ! -f "${SCRIPT_DIR}/frontend/dist/index.html" && -f "${SCRIPT_DIR}/frontend/package.json" ]]; then
        info "Gradim frontend (npm install + npm run build)..."
        (cd "${SCRIPT_DIR}/frontend" && npm install --no-audit --no-fund --silent && npm run build --silent) \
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
    sudo -u "$APP_USER" pm2 delete servermanager 2>/dev/null || true
    sleep 1
    fuser -k ${APP_PORT}/tcp 2>/dev/null || true
    sleep 1
    sudo -u "$APP_USER" pm2 start "${APP_DIR}/ecosystem.config.js"
    sudo -u "$APP_USER" pm2 save > /dev/null 2>&1
    sleep 3

    info "Podesavam PM2 da automatski startuje aplikaciju pri boot-u sistema..."
    env PATH=$PATH:/usr/bin pm2 startup systemd -u "$APP_USER" --hp "$APP_DIR" > /tmp/pm2-startup.log 2>&1 || true
    sudo -u "$APP_USER" pm2 save > /dev/null 2>&1
    if systemctl is-enabled "pm2-${APP_USER}" &>/dev/null; then
        log "PM2 startup servis instaliran (pm2-${APP_USER}.service) — aplikacija ce se sama podici posle restarta"
        # PM2_AFTER_PG (20.11.2026): PM2 se podize POSLE PostgreSQL-a i gasi PRE njega
        # (inace pri gasenju sistema pollovi udaraju u bazu koja se gasi)
        mkdir -p "/etc/systemd/system/pm2-${APP_USER}.service.d"
        printf '[Unit]\nAfter=postgresql.service network-online.target\nWants=postgresql.service network-online.target\n' \
            > "/etc/systemd/system/pm2-${APP_USER}.service.d/after-postgres.conf"
        systemctl daemon-reload
    else
        warn "Automatska PM2 startup konfiguracija nije potvrdjena — proveri rucno: sudo -u ${APP_USER} pm2 startup"
    fi

    # Health check
    local HEALTH
    HEALTH=$(curl -sf http://localhost:${APP_PORT}/health 2>/dev/null || echo "")
    if echo "$HEALTH" | grep -q "ok"; then
        log "Aplikacija pokrenuta i radi"
    else
        warn "Aplikacija nije odmah odgovorila — proverite: sudo -u ${APP_USER} pm2 logs servermanager"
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
