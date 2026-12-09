// src/utils/msgText.js -- I18N_V1: prevod tekstova stanja koje pise backend
// (last_error, razlog u logu: "CPU 95% (prag 90%)", "Greške na portovima: …", "Na bateriji"…).
// Katalog je backend/app/status_messages.json (ucitava se pri build-u, vite.config.js);
// ista logika kao translate_text() u backend/app/services/i18n.py -- menjati zajedno.
// Nepoznat deo teksta (npr. poruka koju je vratio sam uredjaj) ostaje kakav jeste.
import i18n from '../i18n';

/* global __STATUS_MESSAGES__ */
const CAT = typeof __STATUS_MESSAGES__ !== 'undefined' ? __STATUS_MESSAGES__ : { exact: {}, words: {}, patterns: [] };
const PATTERNS = CAT.patterns.map(([rx, sr, en]) => [new RegExp(`^(?:${rx})$`, 's'), sr, en]);

// {0} = grupa, {w0} = grupa kroz words, {t0} = grupa prevedena celim katalogom
const fmt = (tpl, groups, en) => tpl.replace(/\{([wt]?)(\d+)\}/g, (_, w, i) => {
  const g = groups[+i] ?? '';
  if (w === 't') return tr(g, en);
  if (!w) return g;
  const hit = CAT.words[g];
  return hit ? (en ? hit[1] : (hit[0] || g)) : g;
});

const exact = (s, en) => {
  const hit = CAT.exact[s];
  return hit ? (en ? hit[1] : (hit[0] || s)) : null;
};

const pattern = (s, en) => {
  for (const [rx, sr, enT] of PATTERNS) {
    const m = s.match(rx);
    if (m) return fmt(en ? enT : sr, m.slice(1), en);
  }
  return null;
};

function tr(s, en) {
  const e = exact(s, en);
  if (e != null) return e;
  for (const sep of [' | ', '; ']) {
    if (s.includes(sep)) return s.split(sep).map(p => tr(p, en)).join(sep);
  }
  if (s.includes(', ')) {
    const parts = s.split(', ').map(p => exact(p, en) ?? pattern(p, en));
    if (parts.every(x => x != null)) return parts.join(', ');
  }
  return pattern(s, en) ?? s;
}

/** Tekst stanja sa backenda -> jezik interfejsa (srpski: ispravljene kvacice). */
export default function msgT(s) {
  if (typeof s !== 'string' || !s) return s;
  return tr(s, i18n.language !== 'sr');
}
