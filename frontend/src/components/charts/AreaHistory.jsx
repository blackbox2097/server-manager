// src/components/charts/AreaHistory.jsx
// CHARTS_V1 (8.12.2026): zajednicki grafikon istorije -- povrsina sa gradijentom,
// linija sa blagim sjajem, isprekidana horizontalna mreza, tooltip sa svim serijama.
// Koriste ga Monitoring, NAS istorija i buduca analitika (vidi docs/ui-obrasci.md).
//
// series: [{ key, label, color, fill = true, fillOpacity = 0.35 }]
//   fill: false -> samo linija (npr. upload uz download povrsinu)
import React, { useId } from 'react';
import { AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer } from 'recharts';

// boje serija: indigo / cijan / fuksija / zelena / plava (dekorativne -- stanje nose trake i prstenovi)
export const CHART_COLORS = ['#818cf8', '#22d3ee', '#e879f9', '#34d399', '#60a5fa'];

function ChartTooltip({ active, payload, label, series, valueFormat }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-gray-700 bg-gray-900/95 px-2.5 py-1.5 text-xs shadow-xl">
      <div className="text-gray-400 mb-1">{label}</div>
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
  data, series, xKey = 't', height = 200, yDomain, yTicks, yFormat, valueFormat, legend = true,
}) {
  const id = 'ah' + useId().replace(/[^a-zA-Z0-9]/g, '');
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
          <XAxis dataKey={xKey} tick={{ fontSize: 10, fill: '#6b7280' }} axisLine={false} tickLine={false}
            interval="preserveStartEnd" minTickGap={28} />
          <YAxis domain={yDomain} ticks={yTicks} tickFormatter={yFormat} tick={{ fontSize: 10, fill: '#6b7280' }}
            axisLine={false} tickLine={false} width={48} />
          <Tooltip content={<ChartTooltip series={series} valueFormat={valueFormat} />}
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
