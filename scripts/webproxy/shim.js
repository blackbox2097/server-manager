/* scripts/webproxy/shim.js -- WEBPROXY_COOKIES_V1 (4.12.2026)
   Umece se na pocetak svake HTML stranice uredjaja (Nginx sub_filter).
   document.cookie u JavaScript-u uredjaja vidi i pise samo kolacice ovog proxy porta
   (u browseru se cuvaju kao smc<port>_<ime>, vidi webproxy.js). */
(function () {
    try {
        var P = 'smc' + location.port + '_';
        var d = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie') ||
                Object.getOwnPropertyDescriptor(HTMLDocument.prototype, 'cookie');
        if (!d || !d.get || !d.set) { return; }
        Object.defineProperty(document, 'cookie', {
            configurable: true,
            get: function () {
                return d.get.call(document).split(';')
                    .map(function (c) { return c.trim(); })
                    .filter(function (c) { return c.indexOf(P) === 0; })
                    .map(function (c) { return c.slice(P.length); })
                    .join('; ');
            },
            set: function (v) {
                v = String(v).trim().replace(/;\s*domain=[^;]*/ig, '');
                d.set.call(document, v.indexOf('=') > 0 ? P + v : v);
            }
        });
    } catch (e) { /* bez shim-a stranica radi kao ranije */ }
})();
