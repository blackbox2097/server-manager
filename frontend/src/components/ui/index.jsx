// src/components/ui/index.jsx
// Zajednički UI komponente

import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, AlertCircle, CheckCircle, Info, XCircle, AlertTriangle, ChevronUp, ChevronDown, ChevronsUpDown } from 'lucide-react';
import clsx from 'clsx';

// ── Spinner ───────────────────────────────────────────────────────────────────
export function Spinner({ size = 16, className }) {
  return <Loader2 size={size} className={clsx('animate-spin', className)} />;
}

// ── Status badge za server ────────────────────────────────────────────────────
export function StatusBadge({ status }) {
  const map = {
    online:  { cls: 'badge-green',  label: 'Online'      },
    offline: { cls: 'badge-red',    label: 'Offline'     },
    warning: { cls: 'badge-yellow', label: 'Upozorenje'  },
    unknown: { cls: 'badge-gray',   label: 'Nepoznato'   },
  };
  const { cls, label } = map[status] || map.unknown;
  return (
    <span className={cls}>
      <span className="w-1.5 h-1.5 rounded-full bg-current inline-block mr-1" />
      {label}
    </span>
  );
}

// ── Generički badge (pill) — isti .badge-* sistem kao StatusBadge ────────────
const BADGE_CLASS = {
  green: 'badge-green', red: 'badge-red', yellow: 'badge-yellow',
  gray: 'badge-gray', blue: 'badge-blue', purple: 'badge-purple', orange: 'badge-orange',
};
export function Badge({ color = 'gray', children }) {
  return <span className={BADGE_CLASS[color] || 'badge-gray'}>{children}</span>;
}

// ── Meter bar (CPU/RAM/Disk) ──────────────────────────────────────────────────
// CHARTS_V1: gradijent u boji stanja + blagi sjaj; granice iste kao ranije
const METER_COLORS = {
  ok:   ['#059669', '#34d399'],
  warn: ['#d97706', '#fbbf24'],
  bad:  ['#dc2626', '#f87171'],
};
export function MeterBar({ value, className }) {
  const [c1, c2] = METER_COLORS[value >= 90 ? 'bad' : value >= 75 ? 'warn' : 'ok'];
  return (
    <div className={clsx('meter-bar', className)}>
      <div className="meter-fill" style={{
        width: `${Math.min(100, value || 0)}%`,
        background: `linear-gradient(90deg, ${c1}, ${c2})`,
        boxShadow: `0 0 6px ${c2}55`,
      }} />
    </div>
  );
}

// ── Metric cell ───────────────────────────────────────────────────────────────
export function MetricCell({ value, label }) {
  if (value == null) return <span className="text-gray-600 text-xs">—</span>;
  return (
    <div className="min-w-[72px]">
      <div className="flex items-center justify-between mb-1">
        <span className="text-xs text-gray-500">{label}</span>
        <span className="text-xs font-medium">{Math.round(value)}%</span>
      </div>
      <MeterBar value={value} />
    </div>
  );
}

// ── Disk meter — prikazuje root/sistemski disk kao glavni broj (ne najpunjeniji),
// sa upozorenjem ako je NEKI DRUGI drajv kritičan. Detalji po drajvu preko hover
// popup-a koji se renderuje u portalu (van tabele), da ga tabela ne bi sekla.
export function DiskCell({ value, disks }) {
  const [hover, setHover] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const triggerRef = useRef(null);

  if (value == null) return <span className="text-gray-600 text-xs">—</span>;

  const list = Array.isArray(disks) ? disks : [];
  const hasBreakdown = list.length > 1;

  // Primarni broj = root ("/") ili sistemski (C:) disk ako postoji u listi,
  // inace najpunjeniji (worst-case) — isto kao ranije
  const primary = list.find(d => d.name === '/' || d.name === 'C:');
  const displayValue = primary ? primary.percent : value;
  const displayName  = primary ? primary.name : null;

  // Da li NEKI DRUGI drajv (osim onog koji se prikazuje) ima kriticno stanje?
  const hiddenCritical = list.some(d => d !== primary && d.percent >= 90);

  const handleEnter = () => {
    if (!hasBreakdown) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) setPos({ top: rect.bottom + 4, left: rect.left });
    setHover(true);
  };

  return (
    <div ref={triggerRef} className="min-w-[72px]" onMouseEnter={handleEnter} onMouseLeave={() => setHover(false)}>
      <div className="flex items-center justify-between mb-1">
        <span className="text-xs text-gray-500 flex items-center gap-1">
          Disk{displayName && <span className="text-gray-600 font-mono">({displayName})</span>}
          {hiddenCritical && <AlertTriangle size={11} className="text-red-500" title="Drugi disk je kritičan — pogledaj detalje" />}
        </span>
        <span className="text-xs font-medium">{Math.round(displayValue)}%</span>
      </div>
      <MeterBar value={displayValue} />

      {hasBreakdown && hover && createPortal(
        <div
          className="fixed z-[100] bg-gray-800 border border-gray-700 rounded-lg p-2 shadow-xl min-w-[160px]"
          style={{ top: pos.top, left: pos.left }}>
          {list
            .slice()
            .sort((a, b) => b.percent - a.percent)
            .map(d => (
              <div key={d.name} className="flex items-center justify-between gap-3 py-0.5">
                <span className="text-xs text-gray-400 font-mono">{d.name}</span>
                <span className={`text-xs font-medium ${d.percent >= 90 ? 'text-red-400' : d.percent >= 75 ? 'text-yellow-400' : 'text-gray-300'}`}>
                  {Math.round(d.percent)}%
                </span>
              </div>
            ))}
        </div>,
        document.body
      )}
    </div>
  );
}

// ── Alert box ─────────────────────────────────────────────────────────────────
export function Alert({ type = 'info', message, onClose }) {
  const map = {
    info:    { Icon: Info,         cls: 'bg-blue-900/30 border-blue-800 text-blue-300'   },
    success: { Icon: CheckCircle,  cls: 'bg-green-900/30 border-green-800 text-green-300' },
    warning: { Icon: AlertCircle,  cls: 'bg-yellow-900/30 border-yellow-800 text-yellow-300' },
    error:   { Icon: XCircle,      cls: 'bg-red-900/30 border-red-800 text-red-300'      },
  };
  const { Icon, cls } = map[type];
  return (
    <div className={clsx('flex items-start gap-3 border rounded-lg p-3 text-sm', cls)}>
      <Icon size={16} className="flex-shrink-0 mt-0.5" />
      <span className="flex-1">{message}</span>
      {onClose && <button onClick={onClose} className="flex-shrink-0 opacity-60 hover:opacity-100">✕</button>}
    </div>
  );
}

// ── Modal ─────────────────────────────────────────────────────────────────────
// WIDE_FORMS_V1: size='xl' -> siroki modal (forme sa dve kolone)
export function Modal({ open, onClose, title, children, footer, size = 'lg' }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70" onClick={onClose} />
      <div className={`relative z-10 bg-gray-900 border border-gray-700 rounded-xl w-full ${size === 'xl' ? 'max-w-5xl' : 'max-w-lg'} max-h-[90vh] flex flex-col`}>
        <div className="flex items-center justify-between p-4 border-b border-gray-800">
          <h3 className="font-semibold text-gray-100">{title}</h3>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-300">✕</button>
        </div>
        <div className="flex-1 overflow-y-auto p-4">{children}</div>
        {footer && <div className="p-4 border-t border-gray-800 flex justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}

// ── Confirm dialog ────────────────────────────────────────────────────────────
export function ConfirmDialog({ open, title, message, onConfirm, onCancel, danger }) {
  return (
    <Modal open={open} onClose={onCancel} title={title}
      footer={<>
        <button className="btn-secondary" onClick={onCancel}>Otkaži</button>
        <button className={danger ? 'btn-danger' : 'btn-primary'} onClick={onConfirm}>Potvrdi</button>
      </>}>
      <p className="text-sm text-gray-300">{message}</p>
    </Modal>
  );
}

// ── Empty state ───────────────────────────────────────────────────────────────
export function Empty({ icon: Icon, title, subtitle, action }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      {Icon && <Icon size={40} className="text-gray-700 mb-3" />}
      <p className="text-sm font-medium text-gray-400">{title}</p>
      {subtitle && <p className="text-xs text-gray-600 mt-1">{subtitle}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

// ── Table ─────────────────────────────────────────────────────────────────────
export function Table({ columns, rows, onRowClick, defaultSort }) {
  const [sortKey, setSortKey] = useState(defaultSort?.key ?? null);
  const [sortDir, setSortDir] = useState(defaultSort?.dir ?? 'asc');

  const handleSort = (col) => {
    if (col.sortable === false) return;
    const key = col.sortKey || col.key;
    if (sortKey === key) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const getValue = (col, row) => col.sortValue ? col.sortValue(row) : row[col.sortKey || col.key];

  const sortedRows = (() => {
    if (!sortKey) return rows;
    const col = columns.find(c => (c.sortKey || c.key) === sortKey);
    if (!col) return rows;
    const sorted = [...rows].sort((a, b) => {
      const av = getValue(col, a);
      const bv = getValue(col, b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return av - bv;
      return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' });
    });
    return sortDir === 'asc' ? sorted : sorted.reverse();
  })();

  return (
    <div className="overflow-x-auto">
      <table className={clsx('w-full text-sm', columns.some(c => c.width) && 'table-fixed')}>
        <thead>
          <tr className="border-b border-gray-800">
            {columns.map(col => {
              const key = col.sortKey || col.key;
              const isActive = sortKey === key;
              return (
                <th key={col.key}
                    style={col.width ? { width: col.width } : undefined}
                    onClick={() => handleSort(col)}
                    className={clsx('text-left py-2.5 px-3 text-xs font-medium text-gray-500 uppercase tracking-wider',
                      col.sortable !== false && 'cursor-pointer select-none hover:text-gray-300 transition-colors')}>
                  <span className="inline-flex items-center gap-1">
                    {col.label}
                    {col.sortable !== false && (
                      isActive
                        ? (sortDir === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />)
                        : <ChevronsUpDown size={12} className="opacity-30" />
                    )}
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sortedRows.map((row, i) => (
            <tr key={row.id || i}
                className={clsx('border-b border-gray-800/50 transition-colors',
                  onRowClick && 'cursor-pointer hover:bg-gray-800/50')}
                onClick={() => onRowClick?.(row)}>
              {columns.map(col => (
                <td key={col.key} className="py-2.5 px-3 text-gray-300">
                  {col.render ? col.render(row) : row[col.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Uptime formater ───────────────────────────────────────────────────────────
export function formatUptime(seconds) {
  if (!seconds) return '—';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

// Puni format "dd hh:mm:ss" -- za mrezne uredjaje (SNMP sysUpTime, konvertovano
// iz TimeTicks/100 pre poziva ove funkcije).
export function formatUptimeFull(seconds) {
  if (seconds == null) return '—';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const pad = n => String(n).padStart(2, '0');
  if (d > 0) return `${d}d ${pad(h)}:${pad(m)}:${pad(s)}`;
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

export function formatNetSpeed(kbps) {
  if (kbps == null) return '—';
  if (kbps < 1) return '0 KB/s';
  if (kbps < 1024) return `${kbps.toFixed(1)} KB/s`;
  return `${(kbps / 1024).toFixed(1)} MB/s`;
}

// ── XLSX export (ExcelJS, lenjo ucitan da ne uvecava pocetni bundle) ─────────
// columns: [{ label: 'Naziv', get: row => row.name }, ...]
export async function exportToXlsx(filename, columns, rows, sheetName = 'List1') {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);

  ws.columns = columns.map(c => ({ header: c.label, key: c.label }));

  rows.forEach(row => {
    const rowData = {};
    columns.forEach(c => { rowData[c.label] = c.get(row) ?? ''; });
    ws.addRow(rowData);
  });

  const headerRow = ws.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F2937' } };
  headerRow.alignment = { vertical: 'middle' };
  headerRow.height = 20;

  // Auto-sirina kolone na osnovu najduzeg sadrzaja (header ili vrednost)
  ws.columns.forEach(col => {
    let maxLen = col.header ? col.header.length : 10;
    col.eachCell({ includeEmpty: true }, cell => {
      const len = cell.value != null ? String(cell.value).length : 0;
      if (len > maxLen) maxLen = len;
    });
    col.width = Math.min(50, maxLen + 3);
  });

  // Tanke linije + zebra-prugasti redovi za citljivost
  ws.eachRow((row, rowNumber) => {
    row.eachCell({ includeEmpty: true }, cell => {
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE5E7EB' } },
        bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } },
      };
    });
    if (rowNumber > 1 && rowNumber % 2 === 0) {
      row.eachCell({ includeEmpty: true }, cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } };
      });
    }
  });

  ws.views = [{ state: 'frozen', ySplit: 1 }]; // zamrznut header red pri skrolovanju

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ── Select ────────────────────────────────────────────────────────────────────
// SELECT_V1 (8.12.2026): zamena za <select> -- otvorenu listu nativnog selecta
// crta OS i ne moze se stilizovati, pa lista ovde koristi .dropdown-down/-up.
// Isti API kao <select>: className, value, onChange(e => e.target.value), disabled,
// deca <option value disabled> i <optgroup label>. Vrednosti su stringovi (kao kod
// nativnog). Lista je u portalu (fixed) da je ne secu modali sa skrolom; kad
// dole nema mesta, otvara se nagore. Tastatura: strelice, Enter/razmak, Esc, Tab.
function collectOptions(children, group = null, out = []) {
  React.Children.forEach(children, ch => {
    if (!React.isValidElement(ch)) return;
    if (ch.type === React.Fragment) return collectOptions(ch.props.children, group, out);
    if (ch.type === 'optgroup') {
      out.push({ header: true, label: ch.props.label });
      return collectOptions(ch.props.children, ch.props.label, out);
    }
    if (ch.type === 'option') {
      const v = ch.props.value !== undefined ? String(ch.props.value)
        : React.Children.toArray(ch.props.children).join('');
      out.push({ value: v, label: ch.props.children, disabled: !!ch.props.disabled, group });
    }
  });
  return out;
}

export function Select({ value, onChange, disabled, className, children, title, ...rest }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const [hi, setHi] = useState(-1);
  const btnRef = useRef(null), listRef = useRef(null);
  const items = collectOptions(children);
  const opts = items.filter(o => !o.header);
  const cur = String(value ?? '');
  const selected = opts.find(o => o.value === cur);

  const place = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const want = Math.min(260, items.length * 36 + 8);
    const below = window.innerHeight - r.bottom - 8, above = r.top - 8;
    const up = below < want && above > below;
    setPos({ left: r.left, width: r.width, up,
      top: up ? undefined : r.bottom + 4, bottom: up ? window.innerHeight - r.top + 4 : undefined,
      maxH: Math.max(120, Math.min(260, up ? above : below)) });
  }, [items.length]);

  const openList = () => {
    if (disabled) return;
    place(); setOpen(true);
    setHi(Math.max(0, opts.findIndex(o => o.value === cur)));
  };
  const close = () => { setOpen(false); setHi(-1); };
  const choose = (o) => {
    if (!o || o.disabled) return;
    close(); btnRef.current?.focus();
    if (o.value !== cur) onChange?.({ target: { value: o.value }, currentTarget: { value: o.value } });
  };

  useLayoutEffect(() => { if (open) place(); }, [open, place]);
  useEffect(() => {
    if (!open) return;
    const onDoc = e => { if (!btnRef.current?.contains(e.target) && !listRef.current?.contains(e.target)) close(); };
    const onMove = () => place();
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open, place]);
  useEffect(() => {
    if (open && hi >= 0) listRef.current?.querySelector(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, hi]);

  const step = (d) => {
    if (!opts.length) return;
    let i = hi;
    for (let n = 0; n < opts.length; n++) {
      i = (i + d + opts.length) % opts.length;
      if (!opts[i].disabled) break;
    }
    setHi(i);
  };
  const onKey = (e) => {
    if (disabled) return;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); openList(); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); step(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(opts[hi]); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') close();
  };

  let oi = -1;
  return (
    <>
      <button type="button" ref={btnRef} title={title} disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open}
        className={clsx(className, 'flex items-center gap-2 text-left', disabled && 'opacity-60 cursor-not-allowed')}
        onClick={() => (open ? close() : openList())} onKeyDown={onKey} {...rest}>
        <span className={clsx('flex-1 truncate', !selected && 'text-gray-500')}>{selected ? selected.label : '—'}</span>
        <ChevronDown size={14} className={clsx('flex-shrink-0 text-gray-500 transition-transform', open && 'rotate-180')} />
      </button>
      {open && pos && createPortal(
        <div ref={listRef} role="listbox"
          className={clsx(pos.up ? 'dropdown-up' : 'dropdown-down', 'fixed z-[60]')}
          style={{ left: pos.left, top: pos.top, bottom: pos.bottom, minWidth: pos.width, maxWidth: Math.max(pos.width, 420) }}>
          <div className="overflow-y-auto rounded-lg py-1" style={{ maxHeight: pos.maxH }}>
            {items.map((o, k) => {
              if (o.header) return (
                <div key={'h' + k} className="px-3 pt-2 pb-1 text-[11px] font-medium text-gray-500 uppercase tracking-wider">{o.label}</div>
              );
              oi++;
              const i = oi, isSel = o.value === cur;
              return (
                <div key={o.value + k} data-i={i} role="option" aria-selected={isSel} aria-disabled={o.disabled}
                  onMouseEnter={() => !o.disabled && setHi(i)}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => choose(o)}
                  className={clsx('flex items-center gap-2 px-3 py-1.5 text-sm',
                    o.group && 'pl-5',
                    o.disabled ? 'text-gray-600 cursor-not-allowed'
                      : isSel ? 'text-brand-200 bg-brand-900/50 cursor-pointer'
                      : i === hi ? 'text-gray-100 bg-gray-700/60 cursor-pointer' : 'text-gray-300 cursor-pointer')}>
                  <span className="flex-1 truncate">{o.label}</span>
                  {isSel && <span className="text-xs text-brand-500">✓</span>}
                </div>
              );
            })}
          </div>
        </div>,
        document.body)}
    </>
  );
}
