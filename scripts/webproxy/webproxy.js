// scripts/webproxy/webproxy.js -- WEBPROXY_COOKIES_V1 (4.12.2026), njs (libnginx-mod-http-js)
// Browser ne odvaja kolacice po portu: svi proxy portovi na istoj adresi dele kolacice.
// Zato se kolacici uredjaja cuvaju u browseru pod imenom smc<port>_<ime>:
//   - Set-Cookie od uredjaja  -> preimenuje se u smc<port>_<ime> (setCookie)
//   - Cookie ka uredjaju      -> samo smc<port>_* tog porta, bez prefiksa (devCookie)
//   - Cookie ka /auth         -> samo smp_<port> token (tokenCookie)
// Kolacice iz JavaScript-a uredjaja (document.cookie) prevodi shim.js.

function prefix(r) {
    return 'smc' + r.variables.server_port + '_';
}

function cookies(r) {
    return (r.headersIn['Cookie'] || '').split(';')
        .map(function (c) { return c.trim(); })
        .filter(function (c) { return c.length > 0; });
}

function devCookie(r) {
    var p = prefix(r);
    return cookies(r)
        .filter(function (c) { return c.indexOf(p) === 0; })
        .map(function (c) { return c.slice(p.length); })
        .join('; ');
}

function tokenCookie(r) {
    var n = 'smp_' + r.variables.server_port + '=';
    var all = cookies(r);
    for (var i = 0; i < all.length; i++) {
        if (all[i].indexOf(n) === 0) {
            return all[i];
        }
    }
    return '';
}

function setCookie(r) {
    var sc = r.headersOut['Set-Cookie'];
    if (!sc || sc.length === 0) {
        return;
    }
    var p = prefix(r);
    var list = Array.isArray(sc) ? sc : [sc];
    r.headersOut['Set-Cookie'] = list.map(function (c) {
        // Domain=<IP uredjaja> browser ne bi prihvatio na adresi Server Managera
        c = c.trim().replace(/;\s*domain=[^;]*/ig, '');
        return c.indexOf('=') > 0 ? p + c : c;
    });
}

export default { devCookie, tokenCookie, setCookie };
