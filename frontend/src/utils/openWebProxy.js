// src/utils/openWebProxy.js -- WEBPROXY_V1
// Web interfejs uredjaja/servera kroz Server Manager (Nginx proxy port).
// Tab se otvara ODMAH, u istom kliku (inace ga browser blokira kao popup),
// a adresa se upisuje kad backend dodeli port. Baca Error sa porukom za prikaz.
import api from '../services/api';
import i18n from '../i18n';   // I18N_V1

export async function openWebProxy(endpoint, label) {
  const win = window.open('', '_blank');
  if (win) win.document.write('<p style="font-family:sans-serif">'
    + i18n.t('webProxy.opening', { label: String(label).replace(/</g, '&lt;') }) + '</p>');
  try {
    const { data } = await api.post(endpoint);
    // WEBPROXY_TLS_V1: proxy port ima istu semu kao uredjaj (https uredjaji -> https port)
    const scheme = data.scheme ? `${data.scheme}:` : window.location.protocol;
    const url = `${scheme}//${window.location.hostname}:${data.port}/__smp_start?t=${encodeURIComponent(data.token)}`;
    if (!win) throw new Error(i18n.t('webProxy.popupBlocked'));
    win.opener = null;
    win.location.href = url;
  } catch (err) {
    if (win) win.close();
    throw new Error(`${label}: ${err.response?.data?.detail || err.message || i18n.t('webProxy.unavailable')}`);
  }
}
