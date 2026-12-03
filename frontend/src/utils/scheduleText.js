// src/utils/scheduleText.js -- SCHED_UNIFIED_V1 (3.12.2026)
// Raspored bez pisanja crona: stanje forme <-> cron izraz, i opis rasporeda recima.
// Cron je standardni (dan u nedelji 0/7 = nedelja); backend ga isto tumaci (services/schedules.py).

export const DAYS = [   // redosled prikaza: Pon..Ned (cron broj u polju n)
  { n: 1, short: 'Pon', gen: 'ponedeljka', nom: 'ponedeljak', f: false },
  { n: 2, short: 'Uto', gen: 'utorka',     nom: 'utorak',     f: false },
  { n: 3, short: 'Sre', gen: 'srede',      nom: 'sreda',      f: true  },
  { n: 4, short: 'Čet', gen: 'četvrtka',   nom: 'četvrtak',   f: false },
  { n: 5, short: 'Pet', gen: 'petka',      nom: 'petak',      f: false },
  { n: 6, short: 'Sub', gen: 'subote',     nom: 'subota',     f: true  },
  { n: 0, short: 'Ned', gen: 'nedelje',    nom: 'nedelja',    f: true  },
];
const DOW_KEY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const NTH = [
  { k: '1st',  m: 'Prvi',      f: 'Prva' },
  { k: '2nd',  m: 'Drugi',     f: 'Druga' },
  { k: '3rd',  m: 'Treći',     f: 'Treća' },
  { k: '4th',  m: 'Četvrti',   f: 'Četvrta' },
  { k: 'last', m: 'Poslednji', f: 'Poslednja' },
];
export const MODES = [
  { k: 'once',     label: 'Jednom' },
  { k: 'daily',    label: 'Dnevno' },
  { k: 'weekly',   label: 'Nedeljno' },
  { k: 'monthly',  label: 'Mesečno' },
  { k: 'interval', label: 'Na svakih…' },
  { k: 'cron',     label: 'Napredno (cron)' },
];

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (n) => DAYS.find(d => d.n === n);

export function defaultState(cron = '0 2 * * *') {
  return {
    mode: 'daily', time: '02:00', days: [1], monthKind: 'day', monthDay: 1, nth: '1st', nthDow: 1,
    every: 6, everyUnit: 'h', onceAt: '', cron, ...parseCron(cron),
  };
}

function expandDays(field) {
  const out = new Set();
  for (const part of field.split(',')) {
    const m = part.match(/^(\d)(?:-(\d))?$/);
    if (!m) return null;
    const a = +m[1], b = m[2] !== undefined ? +m[2] : a;
    if (b < a) return null;
    for (let i = a; i <= b; i++) out.add(i % 7);
  }
  return [...out];
}

/** cron -> delimicno stanje forme (mode + polja); nepoznat oblik -> mode 'cron'. */
export function parseCron(cron) {
  const c = (cron || '').trim().split(/\s+/).join(' ');
  let m;
  if ((m = c.match(/^(\d{1,2}) (\d{1,2}) \* \* \*$/)))
    return { mode: 'daily', time: `${pad(m[2])}:${pad(m[1])}`, cron: c };
  if ((m = c.match(/^(\d{1,2}) (\d{1,2}) \* \* ([\d,-]+)$/))) {
    const days = expandDays(m[3]);
    if (days && days.length) return { mode: 'weekly', time: `${pad(m[2])}:${pad(m[1])}`, days, cron: c };
  }
  if ((m = c.match(/^(\d{1,2}) (\d{1,2}) (\d{1,2}) \* \*$/)))
    return { mode: 'monthly', monthKind: 'day', monthDay: +m[3], time: `${pad(m[2])}:${pad(m[1])}`, cron: c };
  if ((m = c.match(/^(\d{1,2}) (\d{1,2}) (1st|2nd|3rd|4th|last)-(sun|mon|tue|wed|thu|fri|sat) \* \*$/i)))
    return { mode: 'monthly', monthKind: 'nth', nth: m[3].toLowerCase(), nthDow: DOW_KEY.indexOf(m[4].toLowerCase()),
             time: `${pad(m[2])}:${pad(m[1])}`, cron: c };
  if ((m = c.match(/^\*\/(\d{1,2}) \* \* \* \*$/)))
    return { mode: 'interval', every: +m[1], everyUnit: 'm', cron: c };
  if ((m = c.match(/^(\d{1,2}) \*\/(\d{1,2}) \* \* \*$/)))
    return { mode: 'interval', every: +m[2], everyUnit: 'h', time: `00:${pad(m[1])}`, cron: c };
  if ((m = c.match(/^(\d{1,2}) \* \* \* \*$/)))
    return { mode: 'interval', every: 1, everyUnit: 'h', time: `00:${pad(m[1])}`, cron: c };
  return { mode: 'cron', cron: c };
}

/** stanje forme -> { cron, runOnceAt } (jedno od dva je null) ili { error }. */
export function toSchedule(s) {
  const [hh, mm] = (s.time || '00:00').split(':').map(x => parseInt(x, 10) || 0);
  switch (s.mode) {
    case 'once':
      if (!s.onceAt) return { error: 'Izaberi datum i vreme' };
      return { cron: null, runOnceAt: new Date(s.onceAt).toISOString() };
    case 'daily':
      return { cron: `${mm} ${hh} * * *`, runOnceAt: null };
    case 'weekly':
      if (!s.days?.length) return { error: 'Izaberi bar jedan dan' };
      return { cron: `${mm} ${hh} * * ${[...s.days].sort((a, b) => a - b).join(',')}`, runOnceAt: null };
    case 'monthly':
      if (s.monthKind === 'nth') return { cron: `${mm} ${hh} ${s.nth}-${DOW_KEY[s.nthDow]} * *`, runOnceAt: null };
      if (!(s.monthDay >= 1 && s.monthDay <= 31)) return { error: 'Dan u mesecu: 1 do 31' };
      return { cron: `${mm} ${hh} ${s.monthDay} * *`, runOnceAt: null };
    case 'interval': {
      const n = parseInt(s.every, 10);
      if (s.everyUnit === 'm') {
        if (![5, 10, 15, 20, 30].includes(n)) return { error: 'Minuti: 5, 10, 15, 20 ili 30' };
        return { cron: `*/${n} * * * *`, runOnceAt: null };
      }
      if (!(n >= 1 && n <= 12)) return { error: 'Sati: 1 do 12' };
      return { cron: n === 1 ? `${mm} * * * *` : `${mm} */${n} * * *`, runOnceAt: null };
    }
    default:
      if (!(s.cron || '').trim()) return { error: 'Upiši cron izraz' };
      return { cron: s.cron.trim().split(/\s+/).join(' '), runOnceAt: null };
  }
}

function hoursWord(n) {
  if (n === 1) return 'Svaki sat';
  if (n >= 2 && n <= 4) return `Na svaka ${n} sata`;
  return `Na svakih ${n} sati`;
}

function weeklyText(days, t) {
  const set = new Set(days);
  if (set.size === 7) return `Svaki dan u ${t}`;
  if (set.size === 5 && [1, 2, 3, 4, 5].every(d => set.has(d))) return `Radnim danima u ${t}`;
  if (set.size === 2 && set.has(0) && set.has(6)) return `Vikendom u ${t}`;
  if (set.size === 1) {
    const d = dayOf([...set][0]);
    return `${d.f ? 'Svake' : 'Svakog'} ${d.gen} u ${t}`;
  }
  return `${DAYS.filter(d => set.has(d.n)).map(d => d.short).join(', ')} u ${t}`;
}

/** Opis rasporeda recima (lista, kalendar). */
export function describeSchedule(cron, runOnceAt) {
  if (runOnceAt) {
    const d = new Date(runOnceAt);
    return `Jednom, ${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}. u ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const s = parseCron(cron);
  const t = s.time;
  switch (s.mode) {
    case 'daily':   return `Svaki dan u ${t}`;
    case 'weekly':  return weeklyText(s.days, t);
    case 'monthly':
      if (s.monthKind === 'nth') {
        const d = dayOf(s.nthDow), n = NTH.find(x => x.k === s.nth);
        return `${d.f ? n.f : n.m} ${d.nom} u mesecu u ${t}`;
      }
      return `Svakog meseca, ${s.monthDay}. u ${t}`;
    case 'interval':
      if (s.everyUnit === 'm') return `Na svakih ${s.every} min`;
      return `${hoursWord(s.every)}${t && t !== '00:00' ? `, u :${t.split(':')[1]}` : ''}`;
    default: return `Cron: ${cron}`;
  }
}

export function fmtWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const day = d.toLocaleDateString('sr-Latn-RS', { weekday: 'short' });
  return `${day} ${pad(d.getDate())}.${pad(d.getMonth() + 1)}. ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function relTime(iso) {
  if (!iso) return null;
  const diff = new Date(iso).getTime() - Date.now();
  const mins = Math.round(Math.abs(diff) / 60000);
  const label = mins < 60 ? `${mins} min` : mins < 1440 ? `${Math.round(mins / 60)}h` : `${Math.round(mins / 1440)}d`;
  return diff >= 0 ? `za ${label}` : `pre ${label}`;
}
