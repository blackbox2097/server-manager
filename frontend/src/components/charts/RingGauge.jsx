// src/components/charts/RingGauge.jsx
// CHARTS_V1 / RINGS_V1 (8.12.2026): prsten za jednu vrednost u procentima --
// gradijent u boji STANJA (iste granice kao MeterBar: >= 75 zuto, >= 90 crveno),
// blagi sjaj, broj u sredini. inverse: niska vrednost je losa (npr. baterija:
// <= 40 zuto, <= 20 crveno). Za "glavne" vrednosti (detalji servera, UPS);
// u redovima tabela ostaje MeterBar.
import React, { useId } from 'react';

const STATUS = {
  ok:   ['#4ade80', '#16a34a'],   // GREEN_V1: kao green-400/600 u ostatku aplikacije
  warn: ['#facc15', '#ca8a04'],
  bad:  ['#f87171', '#dc2626'],
};
export function ringStatus(v, inverse) {
  if (v == null) return 'ok';
  if (inverse) return v <= 20 ? 'bad' : v <= 40 ? 'warn' : 'ok';
  return v >= 90 ? 'bad' : v >= 75 ? 'warn' : 'ok';
}

// colors: [svetla, tamna] za stanje "u redu" -- npr. boja serije u grafikonu
// (RINGS_COLOR_V1); upozorenje i kriticno uvek ostaju zuto/crveno
export default function RingGauge({ value, label, sub, inverse = false, size = 96, stroke = 9, colors }) {
  const id = 'rg' + useId().replace(/[^a-zA-Z0-9]/g, '');
  const v = value == null ? null : Math.max(0, Math.min(100, Number(value)));
  const st = ringStatus(v, inverse);
  const [c1, c2] = st === 'ok' && colors ? colors : STATUS[st];
  const r = (size - stroke) / 2 - 2, c = 2 * Math.PI * r, mid = size / 2;
  return (
    <div className="flex flex-col items-center text-xs text-gray-400">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img"
        aria-label={`${label}: ${v == null ? 'nema podatka' : Math.round(v) + '%'}`}>
        <defs>
          <linearGradient id={`${id}g`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={c1} /><stop offset="100%" stopColor={c2} />
          </linearGradient>
          <filter id={`${id}f`} filterUnits="userSpaceOnUse" x="0" y="0" width={size} height={size}>
            <feGaussianBlur stdDeviation="2" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>
        <circle cx={mid} cy={mid} r={r} fill="none" stroke="#1f2937" strokeWidth={stroke} />
        {v != null && v > 0 && (
          <circle cx={mid} cy={mid} r={r} fill="none" stroke={`url(#${id}g)`} strokeWidth={stroke}
            strokeLinecap="round" strokeDasharray={`${(c * v) / 100} ${c}`}
            transform={`rotate(-90 ${mid} ${mid})`} filter={`url(#${id}f)`}
            style={{ transition: 'stroke-dasharray .6s ease' }} />
        )}
        <text x={mid} y={mid + 6} textAnchor="middle" fill="#f3f4f6" fontSize={size * 0.21} fontWeight="600">
          {v == null ? '—' : Math.round(v)}
        </text>
        {v != null && <text x={mid + size * 0.17} y={mid + 6} fill="#6b7280" fontSize={size * 0.11}>%</text>}
      </svg>
      <div className="mt-1 text-gray-300">{label}</div>
      {sub && <div className="text-gray-500">{sub}</div>}
    </div>
  );
}
