// src/utils/scheduleText.js -- SCHED_UNIFIED_V1 (3.12.2026)
// Raspored bez pisanja crona: stanje forme <-> cron izraz, i opis rasporeda recima.
// Cron je standardni (dan u nedelji 0/7 = nedelja); backend ga isto tumaci (services/schedules.py).
// I18N_V1: opis rasporeda i nazivi dana po jeziku interfejsa (srpski ima padeze i rod, pa se recenice
// slazu u kodu, ne iz prevoda); poruke greske i nazivi nacina su u prevodima (schedule.*).
import i18n, { dateLocale, nameLocale } from '../i18n';
const isEn = () => i18n.language !== 'sr';

export const DAYS = [   // redosled prikaza: Pon..Ned (cron broj u polju n)
  { n: 1, short: 'Pon', gen: 'ponedeljka', nom: 'ponedeljak', f: false, enShort: 'Mon', en: 'Monday' },
  { n: 2, short: 'Uto', gen: 'utorka',     nom: 'utorak',     f: false, enShort: 'Tue', en: 'Tuesday' },
  { n: 3, short: 'Sre', gen: 'srede',      nom: 'sreda',      f: true,  enShort: 'Wed', en: 'Wednesday' },
  { n: 4, short: 'Čet', gen: 'četvrtka',   nom: 'četvrtak',   f: false, enShort: 'Thu', en: 'Thursday' },
  { n: 5, short: 'Pet', gen: 'petka',      nom: 'petak',      f: false, enShort: 'Fri', en: 'Friday' },
  { n: 6, short: 'Sub', gen: 'subote',     nom: 'subota',     f: true,  enShort: 'Sat', en: 'Saturday' },
  { n: 0, short: 'Ned', gen: 'nedelje',    nom: 'nedelja',    f: true,  enShort: 'Sun', en: 'Sunday' },
];
// I18N_V1: kratak i pun naziv dana na jeziku interfejsa
export const dayShort = (d) => (isEn() ? d.enShort : d.short);
export const dayName  = (d) => (isEn() ? d.en : d.nom);
const DOW_KEY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const NTH = [
  { k: '1st',  m: 'Prvi',      f: 'Prva',      en: 'First' },
  { k: '2nd',  m: 'Drugi',     f: 'Druga',     en: 'Second' },
  { k: '3rd',  m: 'Treći',     f: 'Treća',     en: 'Third' },
  { k: '4th',  m: 'Četvrti',   f: 'Četvrta',   en: 'Fourth' },
  { k: 'last', m: 'Poslednji', f: 'Poslednja', en: 'Last' },
];
// I18N_V1: oblik "prvi/prva" zavisi od roda dana (srpski)
export const nthLabel = (n, dow) => (isEn() ? n.en : (DAYS.find(d => d.n === dow)?.f ? n.f : n.m));
// I18N_V1: label je kljuc prevoda (schedule.mode.*)
export const MODES = [
  { k: 'once',     label: 'schedule.mode.once' },
  { k: 'daily',    label: 'schedule.mode.daily' },
  { k: 'weekly',   label: 'schedule.mode.weekly' },
  { k: 'monthly',  label: 'schedule.mode.monthly' },
  { k: 'interval', label: 'schedule.mode.interval' },
  { k: 'cron',     label: 'schedule.mode.cron' },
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
      if (!s.onceAt) return { error: i18n.t('schedule.err.dateTime') };
      return { cron: null, runOnceAt: new Date(s.onceAt).toISOString() };
    case 'daily':
      return { cron: `${mm} ${hh} * * *`, runOnceAt: null };
    case 'weekly':
      if (!s.days?.length) return { error: i18n.t('schedule.err.day') };
      return { cron: `${mm} ${hh} * * ${[...s.days].sort((a, b) => a - b).join(',')}`, runOnceAt: null };
    case 'monthly':
      if (s.monthKind === 'nth') return { cron: `${mm} ${hh} ${s.nth}-${DOW_KEY[s.nthDow]} * *`, runOnceAt: null };
      if (!(s.monthDay >= 1 && s.monthDay <= 31)) return { error: i18n.t('schedule.err.monthDay') };
      return { cron: `${mm} ${hh} ${s.monthDay} * *`, runOnceAt: null };
    case 'interval': {
      const n = parseInt(s.every, 10);
      if (s.everyUnit === 'm') {
        if (![5, 10, 15, 20, 30].includes(n)) return { error: i18n.t('schedule.err.minutes') };
        return { cron: `*/${n} * * * *`, runOnceAt: null };
      }
      if (!(n >= 1 && n <= 12)) return { error: i18n.t('schedule.err.hours') };
      return { cron: n === 1 ? `${mm} * * * *` : `${mm} */${n} * * *`, runOnceAt: null };
    }
    default:
      if (!(s.cron || '').trim()) return { error: i18n.t('schedule.err.cron') };
      return { cron: s.cron.trim().split(/\s+/).join(' '), runOnceAt: null };
  }
}

function hoursWord(n) {
  if (isEn()) return n === 1 ? 'Every hour' : `Every ${n} hours`;
  if (n === 1) return 'Svaki sat';
  if (n >= 2 && n <= 4) return `Na svaka ${n} sata`;
  return `Na svakih ${n} sati`;
}

function weeklyText(days, t) {
  const set = new Set(days);
  if (isEn()) {
    if (set.size === 7) return `Every day at ${t}`;
    if (set.size === 5 && [1, 2, 3, 4, 5].every(d => set.has(d))) return `Weekdays at ${t}`;
    if (set.size === 2 && set.has(0) && set.has(6)) return `Weekends at ${t}`;
    if (set.size === 1) return `Every ${dayOf([...set][0]).en} at ${t}`;
    return `${DAYS.filter(d => set.has(d.n)).map(d => d.enShort).join(', ')} at ${t}`;
  }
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
  if (isEn()) return describeEn(cron, runOnceAt);   // I18N_V1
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

// I18N_V1: engleski opis rasporeda
function describeEn(cron, runOnceAt) {
  if (runOnceAt) {
    const d = new Date(runOnceAt);
    return `Once, ${d.toLocaleDateString(dateLocale())} at ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const s = parseCron(cron);
  const t = s.time;
  switch (s.mode) {
    case 'daily':   return `Every day at ${t}`;
    case 'weekly':  return weeklyText(s.days, t);
    case 'monthly':
      if (s.monthKind === 'nth') {
        const d = dayOf(s.nthDow), n = NTH.find(x => x.k === s.nth);
        return `${n.en} ${d.en} of the month at ${t}`;
      }
      return `Every month on day ${s.monthDay} at ${t}`;
    case 'interval':
      if (s.everyUnit === 'm') return `Every ${s.every} min`;
      return `${hoursWord(s.every)}${t && t !== '00:00' ? `, at :${t.split(':')[1]}` : ''}`;
    default: return `Cron: ${cron}`;
  }
}

export function fmtWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const day = d.toLocaleDateString(nameLocale(), { weekday: 'short' });
  return `${day} ${pad(d.getDate())}.${pad(d.getMonth() + 1)}. ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function relTime(iso) {
  if (!iso) return null;
  const diff = new Date(iso).getTime() - Date.now();
  const mins = Math.round(Math.abs(diff) / 60000);
  const label = mins < 60 ? `${mins} min` : mins < 1440 ? `${Math.round(mins / 60)}h` : `${Math.round(mins / 1440)}d`;
  return i18n.t(diff >= 0 ? 'common.inTime' : 'common.ago', { value: label });   // I18N_V1
}
