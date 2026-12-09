#!/bin/bash
# scripts/webproxy-nginx.sh -- WEBPROXY_V1 (2.12.2026), WEBPROXY_TLS_V1 (3.12.2026)
# Nginx konfiguracija za "web interfejs uredjaja kroz Server Manager".
# Idempotentno: dopisuje WEBPROXY_SECRET u .env ako ga nema, generise
# /etc/nginx/sites-available/servermanager-webproxy za opseg portova iz .env,
# otvara opseg u ufw-u i reload-uje Nginx (samo ako nginx -t prodje).
#
# WEBPROXY_TLS_V1: proxy port ima istu semu kao uredjaj. Web interfejsi na https (ESXi,
# Proxmox, iLO...) podrazumevaju https -- ESXi sam zove https://.../sdk, Proxmox upisuje
# kolacic sa oznakom Secure -- pa preko http proxy-ja prijava ne radi.
#   WEBPROXY_PORT_MIN .. WEBPROXY_TLS_PORT_MIN-1  -> http  (uredjaji na http)
#   WEBPROXY_TLS_PORT_MIN .. WEBPROXY_PORT_MAX    -> https (uredjaji na https)
# Sertifikat Server Managera za https portove:
#   - WEBPROXY_TLS_CERT / WEBPROXY_TLS_KEY u .env -> sopstveni (npr. od interne CA firme)
#   - inace lokalna CA Server Managera u /etc/servermanager/webproxy-tls/ (pravi se jednom);
#     ca.crt se jednom uveze u browser/Windows i upozorenja nestaju na svim portovima
#     (preuzimanje iz aplikacije: korisnicki meni -> "CA sertifikat za web interfejse").
#
# WEBPROXY_COOKIES_V1 (4.12.2026): kolacici odvojeni po proxy portu (browser ih ne odvaja po
# portu, pa su se kolacici svih uredjaja slali svakom uredjaju i rasli preko bafera Nginx-a;
# dva uredjaja sa istim imenom kolacica su se medjusobno odjavljivala). Treba njs modul
# (libnginx-mod-http-js) i fajlove iz scripts/webproxy/ (webproxy.js, shim.js).
# Pokretanje: sudo bash webproxy-nginx.sh [/etc/servermanager/.env] [app_port]
ENV_FILE="${1:-/etc/servermanager/.env}"
APP_PORT="${2:-3000}"
CONF=/etc/nginx/sites-available/servermanager-webproxy
LINK=/etc/nginx/sites-enabled/servermanager-webproxy
TLS_DIR=/etc/servermanager/webproxy-tls
JS_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/webproxy"
JS_DIR=/etc/nginx/sm-webproxy

[[ $EUID -eq 0 ]] || { echo "Pokreni sa sudo"; exit 1; }
[[ -f "$ENV_FILE" ]] || { echo "Nema $ENV_FILE"; exit 1; }

# ── WEBPROXY_COOKIES_V1: njs modul + skripte ─────────────────────────────────
[[ -f "$JS_SRC/webproxy.js" && -f "$JS_SRC/shim.js" ]] || { echo "Nema $JS_SRC/webproxy.js ili shim.js"; exit 1; }
if ! dpkg -s libnginx-mod-http-js >/dev/null 2>&1; then
    echo "Instaliram njs modul (libnginx-mod-http-js)..."
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libnginx-mod-http-js >/dev/null \
        || { echo "GRESKA: libnginx-mod-http-js nije instaliran"; exit 1; }
fi
JS_CHANGED=0
mkdir -p "$JS_DIR"; chmod 755 "$JS_DIR"
for f in webproxy.js shim.js; do
    if ! cmp -s "$JS_SRC/$f" "$JS_DIR/$f"; then
        [[ -f "$JS_DIR/$f" ]] && cp "$JS_DIR/$f" "$JS_DIR/$f.bak"
        install -m 644 -o root -g root "$JS_SRC/$f" "$JS_DIR/$f"
        JS_CHANGED=1
    fi
done
restore_js() {
    local f
    for f in webproxy.js shim.js; do
        [[ -f "$JS_DIR/$f.bak" ]] && mv "$JS_DIR/$f.bak" "$JS_DIR/$f"
    done
}

getenv() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2-; }

SECRET=$(getenv WEBPROXY_SECRET)
if [[ -z "$SECRET" ]]; then
    SECRET=$(openssl rand -hex 32)
    printf '\n# WEBPROXY_V1: deli se sa Nginx konfiguracijom (%s)\nWEBPROXY_SECRET=%s\n' "$CONF" "$SECRET" >> "$ENV_FILE"
    echo "WEBPROXY_SECRET dopisan u $ENV_FILE"
fi
PMIN=$(getenv WEBPROXY_PORT_MIN); PMIN=${PMIN:-20000}
PMAX=$(getenv WEBPROXY_PORT_MAX); PMAX=${PMAX:-20100}
TMIN=$(getenv WEBPROXY_TLS_PORT_MIN); TMIN=${TMIN:-20050}
[[ "$PMIN" =~ ^[0-9]+$ && "$PMAX" =~ ^[0-9]+$ && $PMIN -le $PMAX ]] || { echo "Los opseg portova: $PMIN-$PMAX"; exit 1; }
[[ "$TMIN" =~ ^[0-9]+$ && $TMIN -gt $PMIN ]] || { echo "Los WEBPROXY_TLS_PORT_MIN: $TMIN (mora biti > $PMIN)"; exit 1; }

# ── sertifikat za https portove ──────────────────────────────────────────────
CERT=$(getenv WEBPROXY_TLS_CERT); KEY=$(getenv WEBPROXY_TLS_KEY)
if [[ $TMIN -le $PMAX ]]; then
    if [[ -n "$CERT" || -n "$KEY" ]]; then
        [[ -f "$CERT" && -f "$KEY" ]] || { echo "WEBPROXY_TLS_CERT/KEY iz .env ne postoje: $CERT / $KEY"; exit 1; }
        echo "https portovi: sopstveni sertifikat $CERT"
    else
        # lokalna CA Server Managera (10 god.) + sertifikat servera (825 dana, obnavlja se sam)
        mkdir -p "$TLS_DIR"; chmod 755 "$TLS_DIR"
        if [[ ! -f "$TLS_DIR/ca.key" || ! -f "$TLS_DIR/ca.crt" ]]; then
            openssl req -x509 -newkey rsa:3072 -sha256 -days 3650 -nodes \
                -keyout "$TLS_DIR/ca.key" -out "$TLS_DIR/ca.crt" \
                -subj "/O=Server Manager/CN=Server Manager CA ($(hostname))" \
                -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
                -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null \
                || { echo "GRESKA: CA sertifikat nije napravljen"; exit 1; }
            chmod 600 "$TLS_DIR/ca.key"; chmod 644 "$TLS_DIR/ca.crt"
            echo "Napravljena lokalna CA: $TLS_DIR/ca.crt"
        fi
        # imena i adrese servera (SAN) -- novi sertifikat ako se promene ili uskoro istice
        SAN="DNS:$(hostname)"
        FQDN=$(hostname -f 2>/dev/null); [[ -n "$FQDN" && "$FQDN" != "$(hostname)" ]] && SAN+=",DNS:$FQDN"
        for ip in $(hostname -I 2>/dev/null); do SAN+=",IP:$ip"; done
        SAN+=",IP:127.0.0.1"
        if [[ ! -f "$TLS_DIR/server.crt" || "$(cat "$TLS_DIR/san.txt" 2>/dev/null)" != "$SAN" ]] \
           || ! openssl x509 -checkend 2592000 -noout -in "$TLS_DIR/server.crt" >/dev/null 2>&1; then
            EXT=$(mktemp)
            printf 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' "$SAN" > "$EXT"
            openssl req -newkey rsa:2048 -nodes -keyout "$TLS_DIR/server.key" -out "$TLS_DIR/server.csr" \
                -subj "/O=Server Manager/CN=$(hostname)" 2>/dev/null \
            && openssl x509 -req -in "$TLS_DIR/server.csr" -CA "$TLS_DIR/ca.crt" -CAkey "$TLS_DIR/ca.key" \
                -CAcreateserial -days 825 -sha256 -extfile "$EXT" -out "$TLS_DIR/server.crt" 2>/dev/null \
            || { rm -f "$EXT"; echo "GRESKA: sertifikat servera nije napravljen"; exit 1; }
            rm -f "$EXT" "$TLS_DIR/server.csr"
            chmod 600 "$TLS_DIR/server.key"; chmod 644 "$TLS_DIR/server.crt"
            echo "$SAN" > "$TLS_DIR/san.txt"
            echo "Sertifikat servera za https portove: $SAN"
        fi
        CERT="$TLS_DIR/server.crt"; KEY="$TLS_DIR/server.key"
    fi
fi

listen_lines() {   # $1 od, $2 do, $3 "" ili " ssl"
    local out="" p
    for ((p=$1; p<=$2; p++)); do
        out+="    listen ${p}$3;"$'\n'
        # IPv6 samo ako ga host ima (inace nginx -t pada)
        [[ -e /proc/net/if_inet6 ]] && out+="    listen [::]:${p}$3;"$'\n'
    done
    printf '%s' "$out"
}
HMAX=$(( TMIN - 1 < PMAX ? TMIN - 1 : PMAX ))

# zajednicki deo oba server bloka (http i https)
BODY=$(cat << BODYEOF
    server_name _;
    access_log /var/log/nginx/sm-webproxy.access.log;
    error_log  /var/log/nginx/sm-webproxy.error.log warn;

    client_max_body_size 512m;
    # WEBPROXY_COOKIES_V1: Cookie iz browsera nosi i kolacice ostalih portova
    large_client_header_buffers 4 32k;

    # WEBPROXY_COOKIES_V1: document.cookie samo za ovaj port (umece se u svaki HTML)
    location = /__smp_shim.js {
        alias       ${JS_DIR}/shim.js;
        default_type application/javascript;
        add_header  Cache-Control "no-cache" always;
    }

    location = /__smp_auth {
        internal;
        proxy_pass              http://127.0.0.1:${APP_PORT}/api/webproxy/auth;
        proxy_pass_request_body off;
        proxy_set_header        Content-Length "";
        proxy_set_header        Cookie \$smp_token_cookie;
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
        return 403 '<!doctype html><html><head><meta charset="utf-8"><title>Server Manager</title></head><body style="font-family:sans-serif;background:#111;color:#ddd;padding:40px"><h2>Web interface not available</h2><p>The session has expired or was opened from another address. Open the web interface again from Server Manager.</p><h3 style="margin-top:32px;color:#999">Web interfejs nije dostupan</h3><p style="color:#999">Sesija je istekla ili je otvorena sa druge adrese. Otvori web interfejs ponovo iz Server Managera.</p></body></html>';
    }

    location / {
        auth_request     /__smp_auth;
        auth_request_set \$smp_target \$upstream_http_x_smp_target;
        auth_request_set \$smp_host   \$upstream_http_x_smp_host;
        error_page 401 403 = @smp_denied;

        proxy_pass         \$smp_target;
        proxy_http_version 1.1;
        proxy_set_header   Host       \$smp_host;
        proxy_set_header   Upgrade    \$http_upgrade;
        proxy_set_header   Connection \$smp_connection;
        proxy_set_header   Cookie     \$smp_dev_cookie;
        js_header_filter   smp.setCookie;

        # WEBPROXY_COOKIES_V1: shim na pocetak HTML-a (sub_filter trazi nekompresovan odgovor)
        proxy_set_header   Accept-Encoding "";
        sub_filter         '<head>' '<head><script src="/__smp_shim.js"></script>';
        sub_filter_once    on;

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

        proxy_buffer_size       16k;
        proxy_buffers           8 16k;
        proxy_buffering         off;
        proxy_request_buffering off;
        proxy_connect_timeout   10s;
        proxy_read_timeout      3600s;
        proxy_send_timeout      3600s;
    }
BODYEOF
)

NEW=$(mktemp)
{
cat << NGINXEOF
# GENERISANO: scripts/webproxy-nginx.sh (WEBPROXY_V1 + WEBPROXY_TLS_V1 + WEBPROXY_COOKIES_V1) -- ne menjati rucno
# Web interfejs uredjaja kroz Server Manager. Port vazi samo za IP i token
# korisnika koji ga je otvorio (backend /api/webproxy/auth), istice posle
# neaktivnosti. Portovi ${PMIN}-${HMAX}: http, ${TMIN}-${PMAX}: https (ista sema kao uredjaj).
# WEBPROXY_KEEPALIVE: bez "Connection: close" ka uredjaju (stariji Allied Telesis
# na close prekida konekciju pre kraja odgovora); prazno = zaglavlje se ne salje
# WEBPROXY_COOKIES_V1: kolacici odvojeni po portu (${JS_DIR}/webproxy.js)
js_import smp from ${JS_DIR}/webproxy.js;
js_set \$smp_dev_cookie   smp.devCookie;
js_set \$smp_token_cookie smp.tokenCookie;
map \$http_upgrade \$smp_connection {
    default upgrade;
    ''      '';
}
# WEBPROXY_CSP: na http portovima "upgrade-insecure-requests" iz CSP-a uredjaja bi browser
# prebacio na https -- uklanja se samo ta direktiva, ostatak CSP-a ostaje.
map \$upstream_http_content_security_policy \$smp_csp {
    "~*^(?<smp_a>.*?)upgrade-insecure-requests\s*;?(?<smp_b>.*)\$" "\$smp_a\$smp_b";
    default \$upstream_http_content_security_policy;
}
server {
$(listen_lines "$PMIN" "$HMAX" "")
${BODY}
}
NGINXEOF
if [[ $TMIN -le $PMAX ]]; then
cat << NGINXEOF
server {
$(listen_lines "$TMIN" "$PMAX" " ssl")
    ssl_certificate     ${CERT};
    ssl_certificate_key ${KEY};
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_session_cache   shared:smp_ssl:2m;
    # obican http zahtev na https port -> ista adresa preko https
    error_page 497 =307 https://\$host:\$server_port\$request_uri;
${BODY}
}
NGINXEOF
fi
} > "$NEW"

if [[ -f "$CONF" ]] && cmp -s "$NEW" "$CONF" && [[ $JS_CHANGED -eq 0 ]]; then
    rm -f "$NEW"; echo "Nginx webproxy konfiguracija nepromenjena"
else
    [[ -f "$CONF" ]] && cp "$CONF" "${CONF}.bak"
    install -m 640 -o root -g root "$NEW" "$CONF"; rm -f "$NEW"
    ln -sf "$CONF" "$LINK"
    if nginx -t 2>/tmp/smp-nginx-test.log; then
        { systemctl reload nginx 2>/dev/null || nginx -s reload; } && echo "Nginx webproxy konfiguracija primenjena (http ${PMIN}-${HMAX}, https ${TMIN}-${PMAX})"
    else
        cat /tmp/smp-nginx-test.log
        if [[ -f "${CONF}.bak" ]]; then mv "${CONF}.bak" "$CONF"; else rm -f "$CONF" "$LINK"; fi
        restore_js
        echo "GRESKA: nginx -t nije prosao -- vracena prethodna konfiguracija"; exit 1
    fi
fi

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
    ufw allow ${PMIN}:${PMAX}/tcp > /dev/null && echo "ufw: ${PMIN}:${PMAX}/tcp otvoren"
fi
exit 0
