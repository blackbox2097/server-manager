// src/components/charts/AreaHistory.jsx
// CHARTS_V1 (8.12.2026): zajednicki grafikon istorije -- povrsina sa gradijentom,
// linija sa blagim sjajem, isprekidana horizontalna mreza, tooltip sa svim serijama.
// Koriste ga Monitoring, NAS istorija i buduca analitika (vidi docs/ui-obrasci.md).
//
// series: [{ key, label, color, fill = true, fillOpacity = 0.35 }]
//   fill: false -> samo linija (npr. upload uz download povrsinu)
import React, { useId } from 'react';
import { AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer } from 'recharts';
import { dateLocale } from '../../i18n';   // I18N_V1

// boje serija: indigo / cijan / fuksija / zelena / plava (dekorativne -- stanje nose trake i prstenovi)
export const CHART_COLORS = ['#818cf8', '#22d3ee', '#e879f9', '#34d399', '#60a5fa'];
// parovi [svetla, tamna] istih boja -- za prstenove uz grafikon (RINGS_COLOR_V1)
export const CHART_COLOR_PAIRS = [
  ['#a5b4fc', '#6366f1'], ['#67e8f9', '#0891b2'], ['#f0abfc', '#c026d3'], ['#6ee7b7', '#059669'], ['#93c5fd', '#2563eb'],
];

// TIME_AXIS_V1: kad je zadat `range` [od, do] (ms), osa X je vremenska i uvek pokriva
// ceo izabrani period -- ako podataka ima manje, kriva zauzima samo desni deo
// (ranije je osa isla samo preko postojecih tacaka, pa su svi periodi izgledali isto)
const TICK_STEPS = [1, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080, 20160, 43200].map(m => m * 60000);
function timeTicks([a, b], max = 7) {
  const step = TICK_STEPS.find(s => (b - a) / s <= max) || TICK_STEPS[TICK_STEPS.length - 1];
  const off = new Date().getTimezoneOffset() * 60000;   // poravnanje na lokalno vreme (pune sate/dane)
  const ticks = [];
  for (let t = Math.ceil((a - off) / step) * step + off; t <= b; t += step) ticks.push(t);
  return ticks;
}
function timeFmt(span) {
  const o = span <= 26 * 3600000 ? { hour: '2-digit', minute: '2-digit' }
    : span <= 8 * 86400000 ? { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: '2-digit' };
  return t => new Date(t).toLocaleString(dateLocale(), o);   // I18N_V1
}
const tooltipFmt = t => new Date(t).toLocaleString(dateLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

// izbor perioda u gornjem desnom uglu kartice grafikona; options = [[vrednost, 'oznaka'], ...]
export function RangePicker({ value, options, onChange, busy }) {
  return (
    <div className="flex gap-1 items-center">
      {busy && <span className="w-3 h-3 mr-1 rounded-full border-2 border-gray-600 border-t-gray-300 animate-spin" />}
      {options.map(([v, l]) => (
        <button key={v} type="button" onClick={() => onChange(v)}
          className={`px-2.5 py-1 rounded-md text-xs transition-colors ${value === v ? 'bg-brand-600/80 text-white' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'}`}>{l}</button>
      ))}
    </div>
  );
}

function ChartTooltip({ active, payload, label, series, valueFormat, labelFormat }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-gray-700 bg-gray-900/95 px-2.5 py-1.5 text-xs shadow-xl">
      <div className="text-gray-400 mb-1">{labelFormat ? labelFormat(label) : label}</div>
      {series.map(s => {
        const p = payload.find(x => x.dataKey === s.key);
        if (!p || p.value == null) return null;
        return (
          <div key={s.key} className="flex items-center gap-2 text-gray-200">
            <span className="w-2 h-2 rounded-sm" style={{ background: s.color }} />
            <span className="flex-1">{s.label}</span>
            <span className="font-medium tabular-nums ml-3">{valueFormat ? valueFormat(p.value, s) : p.value}</span>
          </div>
        );
      })}
    </div>
  );
}

export default function AreaHistory({
  data, series, xKey = 't', height = 200, yDomain, yTicks, yFormat, valueFormat, legend = true, range, yWidth = 48,
}) {
  const id = 'ah' + useId().replace(/[^a-zA-Z0-9]/g, '');
  const xFmt = range ? timeFmt(range[1] - range[0]) : undefined;
  return (
    <div>
      {legend && (
        <div className="flex flex-wrap gap-4 text-xs text-gray-400 mb-2">
          {series.map(s => (
            <span key={s.key} className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} />{s.label}
            </span>
          ))}
        </div>
      )}
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart data={data} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
          <defs>
            {series.map((s, i) => (
              <linearGradient key={s.key} id={`${id}g${i}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.color} stopOpacity={s.fillOpacity ?? 0.35} />
                <stop offset="100%" stopColor={s.color} stopOpacity={0} />
              </linearGradient>
            ))}
            {/* userSpaceOnUse: region prema celom grafikonu -- sa objectBoundingBox
                skoro ravna linija (npr. disk) ima visinu ~0 i sjaj nestaje */}
            <filter id={`${id}glow`} filterUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
              <feGaussianBlur stdDeviation="2.2" result="b" />
              <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
          </defs>
          <CartesianGrid vertical={false} stroke="#1f2937" strokeDasharray="2 4" />
          {range ? (
            <XAxis dataKey={xKey} type="number" scale="time" domain={range} allowDataOverflow
              ticks={timeTicks(range)} tickFormatter={xFmt}
              tick={{ fontSize: 10, fill: '#6b7280' }} axisLine={false} tickLine={false} minTickGap={20} />
          ) : (
            <XAxis dataKey={xKey} tick={{ fontSize: 10, fill: '#6b7280' }} axisLine={false} tickLine={false}
              interval="preserveStartEnd" minTickGap={28} />
          )}
          <YAxis domain={yDomain} ticks={yTicks} tickFormatter={yFormat} tick={{ fontSize: 10, fill: '#6b7280' }}
            axisLine={false} tickLine={false} width={yWidth} />
          <Tooltip content={<ChartTooltip series={series} valueFormat={valueFormat} labelFormat={range ? tooltipFmt : undefined} />}
            cursor={{ stroke: '#4b5563', strokeWidth: 1 }} isAnimationActive={false} />
          {series.map((s, i) => (
            <Area key={s.key} type="monotone" dataKey={s.key} name={s.label}
              stroke={s.color} strokeWidth={2} strokeLinecap="round"
              fill={s.fill === false ? 'none' : `url(#${id}g${i})`}
              style={{ filter: `url(#${id}glow)` }}
              dot={false} activeDot={{ r: 4, fill: s.color, stroke: '#111827', strokeWidth: 2 }}
              isAnimationActive={false} connectNulls />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
