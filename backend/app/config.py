# app/config.py
from pydantic_settings import BaseSettings
from pydantic import field_validator
from functools import lru_cache


class Settings(BaseSettings):
    db_host: str = "localhost"
    db_port: int = 5432
    db_name: str = "servermanager"
    db_user: str = "servermanager"
    db_pass: str = ""
    db_pool_min: int = 5
    db_pool_max: int = 25

    jwt_secret:     str = ""
    jwt_expires_in: str = "8h"
    encryption_key: str = ""

    app_port:  int = 3000
    node_env:  str = "production"

    monitor_interval_sec:   int = 30
    monitor_max_parallel:   int = 20
    poll_tick_sec:          int = 5   # koliko cesto scheduler proverava koji serveri su "dospeli"
    poll_watchdog_sec:      int = 120  # tvrdi limit po serveru -- sprecava da jedan zaglavljeni
                                        # poll (bez bacenog izuzetka) zamrzne ceo monitoring ciklus
    snmp_poll_tick_sec:     int = 5    # isti duh kao poll_tick_sec, za mrezne uredjaje
    snmp_poll_watchdog_sec: int = 30   # SNMP je UDP, ne treba mu 120s kao SSH -- brz timeout/retry
    snmp_max_parallel:      int = 20
    snmp_iface_poll_interval_sec: int = 300  # koliko cesto se radi SKUPI interface walk
                                        # (portovi/kbps/errori) -- ODVOJENO od liveness (sys
                                        # GET) provere koja ostaje na poll_interval_sec. Interface
                                        # walk je izvor pyasn1 BER decode opterecenja na glavnoj
                                        # niti (potvrdjeno py-spy dump-om) -- dok nisu definisani
                                        # per-vendor MIB-ovi/alerti po interfejsima, prioritet je
                                        # samo liveness, pa se walk radi rede.
    metrics_retention_days: int = 7   # NAPOMENA: vise se ne koristi za metrics cleanup
                                        # (zamenjeno per-server raw+rollup retention engine-om
                                        # u services/retention.py) -- ostavljeno zbog .env
                                        # kompatibilnosti, ne brisati bez provere .env fajlova.
    retention_tick_sec:     int = 300  # koliko cesto raw+rollup retention posao proverava
                                        # istekle metrike (per-server pragovi, ne globalni)
    notification_digest_interval_sec: int = 300  # digest email prozor -- sakuplja promene
                                        # statusa i salje JEDAN zbirni mejl po tenantu
                                        # umesto pojedinacnog mejla po dogadjaju
    log_retention_days:     int = 30
    status_debounce_polls:  int = 2
    # NSRV_WARN_V1 (20.11.2026): globalni pragovi upozorenja za servere (%);
    # server ih moze prepisati (warn_*_pct), 0 = metrika se ne prati
    server_warn_cpu_pct:  int = 90
    server_warn_ram_pct:  int = 90
    server_warn_disk_pct: int = 90
    server_cpu_sustain_polls: int = 3   # CPU upozorenje tek na N-tom uzastopnom pollu iznad praga
    # NAS_V1 (7.12.2026): globalni pragovi za NAS; NAS ih moze prepisati (warn_*), 0 = ne prati
    nas_warn_pool_pct:    int = 80   # popunjenost pool-a (%)
    nas_warn_disk_temp_c: int = 50   # temperatura diska (°C)

    # WEBPROXY_V1 (2.12.2026): web interfejs uredjaja kroz Server Manager (Nginx portovi)
    webproxy_secret:    str = ""     # deli se sa Nginx konfiguracijom (X-SMP-Secret); prazno = iskljuceno
    webproxy_port_min:  int = 20000
    webproxy_port_max:  int = 20100
    # WEBPROXY_TLS_V1: od ovog porta do webproxy_port_max su https portovi (uredjaji na https);
    # ispod su http. Mora se poklapati sa scripts/webproxy-nginx.sh (isti kljuc u .env).
    webproxy_tls_port_min: int = 20050
    webproxy_ca_cert:   str = "/etc/servermanager/webproxy-tls/ca.crt"   # lokalna CA (preuzimanje iz aplikacije)
    webproxy_idle_min:  int = 15     # sesija istice posle ovoliko minuta bez zahteva
    webproxy_max_hours: int = 8      # i najkasnije posle ovoliko sati od otvaranja

    backup_dir: str = "/var/backups/servermanager"
    pm2_user:   str = "servermanager"

    ssh_connect_timeout_ms:   int = 10000
    script_hard_timeout_sec:  int = 900  # TVRDI max limit trajanja izvrsavanja skripte
                                          # (ukupno, ne "bez aktivnosti" kao ssh_exec_timeout_ms) --
                                          # posle ovoga se konekcija nasilno zatvara i izvrsavanje
                                          # oznacava kao 'timeout', da ne bi zauvek visilo u "running"
    ssh_exec_timeout_ms:      int = 300000
    winrm_connect_timeout_ms: int = 15000
    winrm_exec_timeout_ms:    int = 300000

    # Dedicated thread pool za sve blokirajuce pozive (SSH/WinRM/ESXi, terminal
    # sesije, notify) -- Python-ov podrazumevani pool (min(32, cpu+4)) je
    # premali za monitor_max_parallel + otvorene terminal sesije istovremeno.
    executor_max_workers: int = 50

    data_dir:     str = "/var/lib/servermanager"
    log_dir:      str = "/var/log/servermanager"
    ssh_keys_dir: str = "/var/lib/servermanager/ssh-keys"

    module_monitoring:  bool = True
    module_script_exec: bool = True
    module_winrm:       bool = True
    module_ldap:        bool = False

    @field_validator("jwt_secret")
    @classmethod
    def check_jwt_secret(cls, v):
        if not v or len(v) < 32:
            raise ValueError(
                "JWT_SECRET mora biti postavljen i imati bar 32 karaktera "
                "(proveri /etc/servermanager/.env) -- kritican bezbednosni parametar."
            )
        return v

    @field_validator("encryption_key")
    @classmethod
    def check_encryption_key(cls, v):
        if not v or len(v) != 64:
            raise ValueError(
                "ENCRYPTION_KEY mora biti postavljen i imati tacno 64 hex karaktera "
                "(proveri /etc/servermanager/.env) -- kritican bezbednosni parametar."
            )
        return v

    class Config:
        env_file = "/etc/servermanager/.env"
        env_file_encoding = "utf-8"
        extra = "ignore"


@lru_cache
def get_settings() -> Settings:
    return Settings()
