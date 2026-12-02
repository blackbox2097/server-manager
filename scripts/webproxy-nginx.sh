#!/bin/bash
# scripts/webproxy-nginx.sh -- WEBPROXY_V1 (2.12.2026)
# Nginx konfiguracija za "web interfejs uredjaja kroz Server Manager".
# Idempotentno: dopisuje WEBPROXY_SECRET u .env ako ga nema, generise
# /etc/nginx/sites-available/servermanager-webproxy za opseg portova iz .env,
# otvara opseg u ufw-u i reload-uje Nginx (samo ako nginx -t prodje).
# Pokretanje: sudo bash webproxy-nginx.sh [/etc/servermanager/.env] [app_port]
ENV_FILE="${1:-/etc/servermanager/.env}"
APP_PORT="${2:-3000}"
CONF=/etc/nginx/sites-available/servermanager-webproxy
LINK=/etc/nginx/sites-enabled/servermanager-webproxy

[[ $EUID -eq 0 ]] || { echo "Pokreni sa sudo"; exit 1; }
[[ -f "$ENV_FILE" ]] || { echo "Nema $ENV_FILE"; exit 1; }

getenv() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2-; }

SECRET=$(getenv WEBPROXY_SECRET)
if [[ -z "$SECRET" ]]; then
    SECRET=$(openssl rand -hex 32)
    printf '\n# WEBPROXY_V1: deli se sa Nginx konfiguracijom (%s)\nWEBPROXY_SECRET=%s\n' "$CONF" "$SECRET" >> "$ENV_FILE"
    echo "WEBPROXY_SECRET dopisan u $ENV_FILE"
fi
PMIN=$(getenv WEBPROXY_PORT_MIN); PMIN=${PMIN:-20000}
PMAX=$(getenv WEBPROXY_PORT_MAX); PMAX=${PMAX:-20100}
[[ "$PMIN" =~ ^[0-9]+$ && "$PMAX" =~ ^[0-9]+$ && $PMIN -le $PMAX ]] || { echo "Los opseg portova: $PMIN-$PMAX"; exit 1; }

LISTEN=""
for ((p=PMIN; p<=PMAX; p++)); do
    LISTEN+="    listen ${p};"$'\n'
    # IPv6 samo ako ga host ima (inace nginx -t pada)
    [[ -e /proc/net/if_inet6 ]] && LISTEN+="    listen [::]:${p};"$'\n'
done

NEW=$(mktemp)
cat > "$NEW" << NGINXEOF
# GENERISANO: scripts/webproxy-nginx.sh (WEBPROXY_V1) -- ne menjati rucno
# Web interfejs uredjaja kroz Server Manager. Port vazi samo za IP i token
# korisnika koji ga je otvorio (backend /api/webproxy/auth), istice posle
# neaktivnosti.
# WEBPROXY_KEEPALIVE: bez "Connection: close" ka uredjaju (stariji Allied Telesis
# na close prekida konekciju pre kraja odgovora); prazno = zaglavlje se ne salje
map \$http_upgrade \$smp_connection {
    default upgrade;
    ''      '';
}
# WEBPROXY_CSP: proxy portovi su HTTP -- "upgrade-insecure-requests" iz CSP-a uredjaja
# (npr. ESXi) bi browser prebacio na HTTPS (SSL_ERROR_RX_RECORD_TOO_LONG). Uklanja se
# samo ta direktiva, ostatak CSP-a ostaje.
map \$upstream_http_content_security_policy \$smp_csp {
    "~*^(?<smp_a>.*?)upgrade-insecure-requests\s*;?(?<smp_b>.*)\$" "\$smp_a\$smp_b";
    default \$upstream_http_content_security_policy;
}
server {
${LISTEN}
    server_name _;
    access_log /var/log/nginx/sm-webproxy.access.log;
    error_log  /var/log/nginx/sm-webproxy.error.log warn;

    client_max_body_size 512m;

    location = /__smp_auth {
        internal;
        proxy_pass              http://127.0.0.1:${APP_PORT}/api/webproxy/auth;
        proxy_pass_request_body off;
        proxy_set_header        Content-Length "";
        proxy_set_header        X-SMP-Secret "${SECRET}";
        proxy_set_header        X-SMP-Port   \$server_port;
        proxy_set_header        X-SMP-Client \$remote_addr;
    }

    location = /__smp_start {
        proxy_pass       http://127.0.0.1:${APP_PORT}/api/webproxy/start;
        proxy_set_header X-SMP-Secret "${SECRET}";
        proxy_set_header X-SMP-Port   \$server_port;
        proxy_set_header X-SMP-Client \$remote_addr;
    }

    location @smp_denied {
        default_type text/html;
        return 403 '<!doctype html><html><head><meta charset="utf-8"><title>Server Manager</title></head><body style="font-family:sans-serif;background:#111;color:#ddd;padding:40px"><h2>Web interfejs nije dostupan</h2><p>Sesija je istekla ili je otvorena sa druge adrese. Otvori web interfejs ponovo iz Server Managera.</p></body></html>';
    }

    location / {
        auth_request     /__smp_auth;
        auth_request_set \$smp_target \$upstream_http_x_smp_target;
        auth_request_set \$smp_host   \$upstream_http_x_smp_host;
        auth_request_set \$smp_cookie \$upstream_http_x_smp_cookie;
        error_page 401 403 = @smp_denied;

        proxy_pass         \$smp_target;
        proxy_http_version 1.1;
        proxy_set_header   Host       \$smp_host;
        proxy_set_header   Upgrade    \$http_upgrade;
        proxy_set_header   Connection \$smp_connection;
        proxy_set_header   Cookie     \$smp_cookie;

        # uredjaji: self-signed sertifikati i stari TLS
        proxy_ssl_verify      off;
        proxy_ssl_server_name off;
        proxy_ssl_protocols   TLSv1 TLSv1.1 TLSv1.2 TLSv1.3;
        proxy_ssl_ciphers     DEFAULT:@SECLEVEL=0;

        # preusmerenja uredjaja na sopstvenu adresu -> ostani na proxy portu
        proxy_redirect ~^https?://[^/]+(/.*)\$ \$1;
        proxy_redirect ~^https?://[^/]+\$ /;
        absolute_redirect off;
        proxy_hide_header Strict-Transport-Security;
        proxy_hide_header Content-Security-Policy;
        add_header        Content-Security-Policy \$smp_csp always;

        proxy_buffering         off;
        proxy_request_buffering off;
        proxy_connect_timeout   10s;
        proxy_read_timeout      3600s;
        proxy_send_timeout      3600s;
    }
}
NGINXEOF

if [[ -f "$CONF" ]] && cmp -s "$NEW" "$CONF"; then
    rm -f "$NEW"; echo "Nginx webproxy konfiguracija nepromenjena"
else
    [[ -f "$CONF" ]] && cp "$CONF" "${CONF}.bak"
    install -m 640 -o root -g root "$NEW" "$CONF"; rm -f "$NEW"
    ln -sf "$CONF" "$LINK"
    if nginx -t 2>/tmp/smp-nginx-test.log; then
        { systemctl reload nginx 2>/dev/null || nginx -s reload; } && echo "Nginx webproxy konfiguracija primenjena (portovi ${PMIN}-${PMAX})"
    else
        cat /tmp/smp-nginx-test.log
        if [[ -f "${CONF}.bak" ]]; then mv "${CONF}.bak" "$CONF"; else rm -f "$CONF" "$LINK"; fi
        echo "GRESKA: nginx -t nije prosao -- vracena prethodna konfiguracija"; exit 1
    fi
fi

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
    ufw allow ${PMIN}:${PMAX}/tcp > /dev/null && echo "ufw: ${PMIN}:${PMAX}/tcp otvoren"
fi
exit 0
