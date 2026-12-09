// src/pages/infra/RoomView.jsx
// Prikaz jedne prostorije: rackovi jedan pored drugog, uredjaji crtani iz
// biblioteke modela, drag & drop po U pozicijama (i izmedju rackova), traka
// "bez mesta u racku", panel izabranog uredjaja sa zivim stanjem portova.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, Link, useLocation } from 'react-router-dom';
import { ArrowLeft, Plus, Pencil, Trash2, X, Unlink, Maximize2, Minimize2 } from 'lucide-react';
import api from '../../services/api';
import useAuthStore from '../../store/authStore';
import { Modal, ConfirmDialog, Alert, Spinner, Select } from '../../components/ui';
import Faceplate, { STATUS_LED, U_MM, RACK_WIDTH_MM } from '../../components/rack/Faceplate';
import { loadModelList, loadModel, mapInterfaces, portStates as computePortStates, nicModel, nicMapping } from '../../components/rack/deviceModels';  // RACK_NIC_V1
import PortStrip, { STATE_LABEL, STRIP_CLS, STRIP_HIDDEN } from '../../components/rack/PortStrip';
import { RoomForm } from './Site';
import { PortDetail, CableDialog, indexCables, cableMarks } from './Cabling';
import { useTranslation } from 'react-i18next';   // I18N_V1
import i18n from '../../i18n';

const ROW_H = 46;                                    // px po 1U u normalnom prikazu
const NAMES_W = 190;                                 // kolona sa nazivima desno od racka
const LBL_W = 26;

const errMsg = (e, d) => e?.response?.data?.detail
  ? (typeof e.response.data.detail === 'string' ? e.response.data.detail : e.response.data.detail.map(x => x.msg).join('; '))
  : d;

const STATUS_DOT = {
  online: 'bg-green-500', offline: 'bg-red-500', warning: 'bg-yellow-500',
  on_battery: 'bg-orange-500', low_battery: 'bg-red-500',
};
// I18N_V1: nazivi iz prevoda
const KIND_LABEL = new Proxy({}, { get: (_, k) => i18n.t(`infra.kind.${String(k)}`) });

// RACK_NAS_V1: status lampica -- sopstvena veza sa monitoringom, a stavka bez nje
// (npr. ekstenzija diskova) preuzima stanje glavne stavke preko "Povezano sa"
const withLamp = devs => devs.map(d => {
  const p = !d.linked_kind && d.attached_to_id ? devs.find(x => x.id === d.attached_to_id) : null;
  return { ...d, lamp_status: d.linked_kind ? d.linked_status : (p?.linked_kind ? p.linked_status : null) };
});

// ── geometrija racka (U <-> red na ekranu, red 0 = vrh) ─────────────────────
const uOfRow = (rack, row) => (rack.units_from_top ? row + 1 : rack.height_u - row);
const topRowOf = (rack, pos, h) => (rack.units_from_top ? pos - 1 : rack.height_u - (pos + h - 1));
const posFromTopRow = (rack, topRow, h) =>
  Math.min(uOfRow(rack, topRow), uOfRow(rack, topRow + h - 1));

function fits(rack, devices, selfId, topRow, h) {
  if (topRow < 0 || topRow + h > rack.height_u) return false;
  const pos = posFromTopRow(rack, topRow, h), top = pos + h - 1;
  return !devices.some(d => d.id !== selfId && d.rack_position <= top && d.rack_position + d.height_u - 1 >= pos);
}

// ── rack ────────────────────────────────────────────────────────────────────
function RackColumn({ rack, devices, models, canManage, selectedId, onSelect, onEmptyClick,
                      onEdit, onDelete, dragRef, preview, setPreview, onDrop, rowH, states, modules, marks, highlights,
                      selPort, onPortClick }) {
  const { t } = useTranslation();   // I18N_V1
  const areaRef = useRef(null);
  const ROW_H = rowH;
  const RACK_W = Math.round(482.6 / 44.45 * rowH);   // 19" sirina u istoj razmeri
  const H = rack.height_u;
  const used = devices.reduce((s, d) => s + d.height_u, 0);
  const taken = new Set();
  devices.forEach(d => { const t = topRowOf(rack, d.rack_position, d.height_u); for (let r = t; r < t + d.height_u; r++) taken.add(r); });
  const myPreview = preview?.rackId === rack.id ? preview : null;
  // RACK_ATTACH_V1: parovi povezanih stavki u ovom racku (centar jedne -> centar druge)
  const attachLinks = devices.filter(d => d.attached_to_id).map(d => {
    const p = devices.find(x => x.id === d.attached_to_id);
    if (!p) return null;
    const mid = x => (topRowOf(rack, x.rack_position, x.height_u) + x.height_u / 2) * ROW_H;
    const a = mid(d), b = mid(p);
    return { id: d.id, childName: d.name, parentName: p.name, top: Math.min(a, b), bottom: Math.max(a, b) };
  }).filter(Boolean);

  const dragOver = e => {
    const drag = dragRef.current;
    if (!drag) return;
    e.preventDefault();
    const rect = areaRef.current.getBoundingClientRect();
    const row = Math.floor((e.clientY - rect.top) / ROW_H);
    const topRow = row - drag.grabRow;
    const ok = drag.rackable && fits(rack, devices, drag.id, topRow, drag.h);
    if (!myPreview || myPreview.topRow !== topRow || myPreview.ok !== ok) {
      setPreview({ rackId: rack.id, topRow, h: drag.h, ok,
        position: ok ? posFromTopRow(rack, topRow, drag.h) : null });
    }
  };
  const drop = e => {
    e.preventDefault();
    if (myPreview) onDrop(rack, myPreview);
  };

  return (
    <div className="flex-shrink-0">
      <div className="flex items-center justify-between gap-2 mb-1.5" style={{ marginLeft: LBL_W, width: RACK_W }}>
        <div className="min-w-0">
          <p className="text-sm font-medium truncate">{rack.name}</p>
          <p className="text-xs text-gray-500">{t('infra.rack.usage', { h: H, used })}{rack.units_from_top ? t('infra.rack.u1TopShort') : ''}</p>
        </div>
        <div className="flex gap-0.5 items-center flex-shrink-0">
          {canManage && <>
            <button className="btn-ghost p-1.5" title={t('infra.rack.edit')} onClick={() => onEdit(rack)}><Pencil size={13} /></button>
            <button className="btn-ghost p-1.5" title={t('infra.rack.delete')} onClick={() => onDelete(rack)}><Trash2 size={13} /></button>
          </>}
        </div>
      </div>
      <div className="flex">
        {/* U oznake levo */}
        <div style={{ width: LBL_W }}>
          {Array.from({ length: H }, (_, r) => (
            <div key={r} className="text-[10px] text-gray-600 text-right pr-1.5 font-mono"
              style={{ height: ROW_H, lineHeight: `${ROW_H}px` }}>{uOfRow(rack, r)}</div>
          ))}
        </div>
        {/* rack */}
        <div ref={areaRef} className="relative bg-gray-900 border-x-4 border-gray-700"
          style={{ width: RACK_W + 8, height: H * ROW_H }}
          onDragOver={dragOver} onDrop={drop}
          onDragLeave={e => { if (!areaRef.current.contains(e.relatedTarget)) setPreview(null); }}>
          {/* prazne pozicije */}
          {Array.from({ length: H }, (_, r) => r).filter(r => !taken.has(r)).map(r => (
            <div key={`e${r}`} className="absolute left-0 right-0 border-b border-gray-800/60 group"
              style={{ top: r * ROW_H, height: ROW_H }}>
              {canManage && (
                <button className="hidden group-hover:flex items-center justify-center w-full h-full text-gray-500 hover:text-gray-200 text-xs gap-1"
                  onClick={() => onEmptyClick(rack, uOfRow(rack, r))}>
                  <Plus size={12} /> {t('infra.dev.addAt', { u: uOfRow(rack, r) })}
                </button>
              )}
            </div>
          ))}
          {/* uredjaji */}
          {devices.map(d => {
            const t = topRowOf(rack, d.rack_position, d.height_u);
            const m = d.model_id && models[d.model_id];
            const sel = selectedId === d.id;
            return (
              <div key={d.id}
                draggable={canManage}
                onDragStart={e => {
                  const r = e.currentTarget.getBoundingClientRect();
                  dragRef.current = { id: d.id, h: d.height_u, rackable: true,
                    grabRow: Math.max(0, Math.min(d.height_u - 1, Math.floor((e.clientY - r.top) / ROW_H))) };
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', d.id);
                }}
                onDragEnd={() => { dragRef.current = null; setPreview(null); }}
                onClick={() => onSelect(d.id)}
                title={`${d.name} · U${d.rack_position}${d.height_u > 1 ? `–U${d.rack_position + d.height_u - 1}` : ''}`}
                className={`absolute left-0 right-0 overflow-hidden ${canManage ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'} ${sel ? 'ring-2 ring-brand-500 z-[5]' : ''}`}
                style={{ top: t * ROW_H, height: d.height_u * ROW_H, opacity: dragRef.current?.id === d.id && preview ? 0.4 : 1 }}>
                {m ? <Faceplate model={m} showNumbers={rowH >= 60} portState={states[d.id]}
                       modules={modules[d.id]} cables={marks[d.id]} highlight={highlights.get(d.id)}
                       statusColor={STATUS_LED[d.lamp_status]}
                       selected={sel ? selPort : null} onPortClick={p => onPortClick(d.id, p.pkey)} />
                   : <div className="w-full h-full bg-gray-700 border border-gray-600 flex items-center px-3 text-xs text-gray-200">{d.name}</div>}
              </div>
            );
          })}
          {/* pregled pri prevlacenju */}
          {myPreview && (
            <div className={`absolute left-0 right-0 pointer-events-none border-2 ${myPreview.ok ? 'border-green-500 bg-green-500/20' : 'border-red-500 bg-red-500/20'}`}
              style={{ top: Math.max(0, myPreview.topRow) * ROW_H,
                       height: (Math.min(H, myPreview.topRow + myPreview.h) - Math.max(0, myPreview.topRow)) * ROW_H }} />
          )}
        </div>
        {/* nazivi desno */}
        <div className="relative" style={{ width: NAMES_W, height: H * ROW_H }}>
          {/* RACK_ATTACH_V1: zagrada izmedju povezanih stavki (ekstenzija -> NAS) */}
          {attachLinks.map((l, i) => (
            <div key={l.id} className="absolute border-y-2 border-l-2 border-gray-500/80 rounded-l pointer-events-none"
              title={`${l.childName} → ${l.parentName}`}
              style={{ left: 3 + i * 5, width: 6, top: l.top, height: Math.max(2, l.bottom - l.top) }} />
          ))}
          {devices.map(d => {
            const t = topRowOf(rack, d.rack_position, d.height_u);
            return (
              <button key={d.id} onClick={() => onSelect(d.id)}
                className={`absolute left-0 right-0 flex items-center gap-1.5 text-left text-xs truncate ${selectedId === d.id ? 'text-brand-200' : 'text-gray-300 hover:text-gray-100'}`}
                style={{ top: t * ROW_H, height: d.height_u * ROW_H, paddingLeft: 8 + attachLinks.length * 5 + (attachLinks.length ? 6 : 0) }}>
                {d.lamp_status && <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${STATUS_DOT[d.lamp_status] || 'bg-gray-600'}`} />}
                <span className="truncate">{d.name}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── forme ───────────────────────────────────────────────────────────────────
function RoomSelect({ rooms, value, onChange }) {
  const bySite = {};
  (rooms || []).forEach(r => { (bySite[r.site_name] ||= []).push(r); });
  return (
    <Select className="input" value={value} onChange={e => onChange(e.target.value)}>
      {Object.entries(bySite).map(([s, rs]) => (
        <optgroup key={s} label={s}>{rs.map(r => <option key={r.id} value={r.id}>{r.name}{r.floor ? ` (${r.floor})` : ''}</option>)}</optgroup>
      ))}
    </Select>
  );
}

function RackForm({ open, rack, roomId, tenantId, rooms, onClose, onSaved }) {
  const { t } = useTranslation();   // I18N_V1
  const [f, setF] = useState({});
  const [err, setErr] = useState('');
  useEffect(() => {
    if (open) { setF({ name: rack?.name || '', heightU: rack?.height_u || 42, unitsFromTop: !!rack?.units_from_top, notes: rack?.notes || '', roomId }); setErr(''); }
  }, [open, rack, roomId]);
  const save = async () => {
    const body = { ...f, roomId: f.roomId || roomId, heightU: Number(f.heightU) };
    try {
      if (rack?.id) await api.put(`/tenants/${tenantId}/infra/racks/${rack.id}`, body);
      else await api.post(`/tenants/${tenantId}/infra/racks`, body);
      onSaved();
    } catch (e) { setErr(errMsg(e, t('servers.form.saveError'))); }
  };
  return (
    <Modal open={open} onClose={onClose} title={rack?.id ? t('infra.rack.editTitle') : t('infra.rack.newTitle')}
      footer={<><button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={save}>{t('common.save')}</button></>}>
      <div className="space-y-3">
        {err && <Alert type="error" message={err} />}
        <div><label className="label">{t('infra.rack.name')}</label>
          <input className="input" value={f.name || ''} onChange={e => setF(p => ({ ...p, name: e.target.value }))} placeholder="Rack 1-1" autoFocus /></div>
        <div><label className="label">{t('infra.rack.height')}</label>
          <input className="input w-32" type="number" min={1} max={60} value={f.heightU || ''} onChange={e => setF(p => ({ ...p, heightU: e.target.value }))} /></div>
        {rack?.id && rooms?.length > 1 && (
          <div><label className="label">{t('infra.rack.room')}</label>
            <RoomSelect rooms={rooms} value={f.roomId || roomId} onChange={v => setF(p => ({ ...p, roomId: v }))} />
            {f.roomId && f.roomId !== roomId && <p className="text-xs text-yellow-400 mt-1">{t('infra.rack.moveWarn')}</p>}
          </div>
        )}
        <label className="flex items-center gap-2 text-sm text-gray-300">
          <input type="checkbox" checked={!!f.unitsFromTop} onChange={e => setF(p => ({ ...p, unitsFromTop: e.target.checked }))} />
          {t('infra.rack.u1Top')}
        </label>
        <div><label className="label">{t('infra.rack.notes')}</label>
          <textarea className="input" rows={2} value={f.notes || ''} onChange={e => setF(p => ({ ...p, notes: e.target.value }))} /></div>
      </div>
    </Modal>
  );
}

function WideModal({ open, onClose, title, children, footer }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70" onClick={onClose} />
      <div className="relative z-10 bg-gray-900 border border-gray-700 rounded-xl w-full max-w-4xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-4 border-b border-gray-800">
          <h3 className="font-semibold text-gray-100">{title}</h3>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-300">✕</button>
        </div>
        <div className="flex-1 overflow-y-auto p-4">{children}</div>
        {footer && <div className="p-4 border-t border-gray-800 flex items-center justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}

const CAND_GROUPS = [['network'], ['server'], ['ups'], ['nas']];   // I18N_V1: naziv u infra.candGroup.*
const PASSIVE_TYPES = ['patch_panel', 'fiber_panel', 'cable_manager', 'shelf', 'blank', 'pdu', 'ups', 'server', 'nas', 'pc', 'nvr'];
const PASSIVE_GROUPS = [
  ['patch', ['patch_panel']], ['fiber', ['fiber_panel']],   // I18N_V1: naziv u infra.passive.*
  ['org', ['cable_manager', 'shelf', 'blank']], ['power', ['pdu', 'ups']],
  ['servers', ['server', 'nas']], ['pc', ['pc']],   // RACK_GENERIC_V1
  ['cctv', ['nvr']],   // RACK_NVR_V1
];

function ModelTile({ m, full, active, onClick }) {
  const { t } = useTranslation();   // I18N_V1
  return (
    <button type="button" onClick={onClick}
      className={`text-left rounded-lg border p-2 transition-colors ${active ? 'border-brand-500 bg-brand-600/10' : 'border-gray-700 hover:border-gray-500'}`}>
      <div className="bg-gray-950 rounded p-1.5 mb-1.5">{full ? <Faceplate model={full} showNumbers={false} maxHeight={90} /> : <div className="h-6" />}</div>
      <p className="text-xs text-gray-200 truncate">{m.model}</p>
      <p className="text-[11px] text-gray-500">{m.heightU ? `${m.heightU}U` : t('infra.dev.outsideRack')}{m.portCount ? ` · ${t('infra.dev.portsShort', { count: m.portCount })}` : ''}</p>
    </button>
  );
}

function DeviceForm({ open, device, preset, room, rooms, racks, devices, tenantId, modelList, models, onClose, onSaved }) {
  const { t } = useTranslation();   // I18N_V1
  const [kind, setKind] = useState('passive');     // passive | monitoring | other (samo pri dodavanju)
  const [f, setF] = useState({});
  const [cands, setCands] = useState(null);
  const [full, setFull] = useState({});
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const isEdit = !!device?.id;

  useEffect(() => {
    if (!open) return;
    setErr(''); setQ(''); setKind('passive');
    const link = device?.network_device_id ? `network:${device.network_device_id}`
      : device?.server_id ? `server:${device.server_id}` : device?.ups_id ? `ups:${device.ups_id}`
      : device?.nas_id ? `nas:${device.nas_id}` : '';
    setF({ name: device?.name || '', modelId: device?.model_id || '', heightU: device?.height_u || 1,
           serialNumber: device?.serial_number || '', notes: device?.notes || '', link, roomId: room.id,
           nics: (device?.nics_manual || []).map(n => ({ name: n.name, type: n.type })),
           attachedToId: device?.attached_to_id || '',   // RACK_ATTACH_V1
           rackId: preset?.rackId ?? (device ? (device.rack_id || '') : (racks[0]?.id || '')),
           pos: preset?.position ?? device?.rack_position ?? null });
    api.get(`/tenants/${tenantId}/infra/link-candidates`).then(r => setCands(r.data)).catch(() => setCands({ network: [], servers: [], ups: [], nas: [] }));
  }, [open, device, tenantId]);

  // predpregled ploca za pasivnu opremu
  useEffect(() => {
    if (!open) return;
    const ids = (modelList || []).filter(m => PASSIVE_TYPES.includes(m.type)).map(m => m.id);
    Promise.all(ids.map(id => loadModel(id).catch(() => null)))
      .then(ms => setFull(Object.fromEntries(ms.filter(Boolean).map(m => [m.id, m]))));
  }, [open, modelList]);

  const nextName = base => {
    const names = new Set((devices || []).map(d => d.name));
    for (let i = 1; i < 999; i++) { const n = `${base} ${i}`; if (!names.has(n)) return n; }
    return base;
  };
  const pickPassive = m => setF(p => ({ ...p, modelId: m.id, link: '',
    name: (!p.name || p.autoName) ? nextName(m.model.replace(/\s*\(.*\)$/, '').replace(/ \d+U$/, '')) : p.name, autoName: true }));

  const pickLink = (kindKey, c) => setF(p => ({
    ...p, link: `${kindKey}:${c.id}`, autoName: false,
    name: c.name,
    modelId: c.suggestedModel || (kindKey === 'ups' ? 'generic/ups-2u' : kindKey === 'server' ? (p.modelId || 'generic/server-1u')
      : kindKey === 'nas' ? (p.modelId || 'generic/nas-rack-1u') : p.modelId),
  }));

  const save = async () => {
    if (!f.name?.trim()) { setErr(t('infra.rack.nameRequired')); return; }
    const [lk, id] = (f.link || ':').split(':');
    const body = {
      name: f.name, roomId: f.roomId || room.id, modelId: f.modelId || null,
      heightU: f.modelId ? null : Number(f.heightU) || 1,
      serialNumber: f.serialNumber, notes: f.notes,
      networkDeviceId: lk === 'network' ? id : null, serverId: lk === 'server' ? id : null, upsId: lk === 'ups' ? id : null,
      nasId: lk === 'nas' ? id : null,   // RACK_NAS_V1
      nics: nicsAllowed ? (f.nics || []).filter(n => n.name.trim()).map(n => ({ name: n.name.trim(), type: n.type })) : undefined,
      attachedToId: f.attachedToId || null,   // RACK_ATTACH_V1
    };
    const otherRoom = isEdit && f.roomId && f.roomId !== room.id;
    const wantRack = !otherRoom && rackable && f.rackId ? f.rackId : null;
    const wantPos = wantRack ? f.pos : null;
    if (wantRack && !wantPos) { setErr(t('infra.dev.choosePos')); return; }
    setSaving(true); setErr('');
    try {
      if (isEdit) {
        const D = `/tenants/${tenantId}/infra/devices/${device.id}`;
        const moved = !otherRoom && ((device.rack_id || null) !== wantRack || (device.rack_position || null) !== wantPos);
        if (moved && device.rack_id) await api.patch(`${D}/place`, { rackId: null, position: null });
        await api.put(D, body);
        if (moved && wantRack) await api.patch(`${D}/place`, { rackId: wantRack, position: wantPos });
      } else {
        await api.post(`/tenants/${tenantId}/infra/devices`, { ...body, rackId: wantRack, rackPosition: wantPos });
      }
      onSaved();
    } catch (e) { setErr(errMsg(e, t('servers.form.saveError'))); }
    setSaving(false);
  };

  const sel = modelList?.find(m => m.id === f.modelId);
  const height = f.modelId ? (sel?.heightU ?? 1) : (Number(f.heightU) || 1);
  // RACK_NIC_V1: rucni portovi za servere, NAS, "ostalo" i uredjaje bez modela
  const nicsAllowed = !f.modelId || ['server', 'nas', 'pc', 'nvr', 'other'].includes(sel?.type) || f.link?.startsWith('server:');
  const rackable = height > 0;
  // slobodne pocetne pozicije u izabranom racku za ovu visinu (od vrha racka nadole)
  const freeIn = rackId => {
    const r = racks.find(x => x.id === rackId);
    if (!r || !rackable) return [];
    const others = (devices || []).filter(d => d.rack_id === rackId && d.id !== device?.id);
    const out = [];
    for (let p = 1; p + height - 1 <= r.height_u; p++) {
      const top = p + height - 1;
      if (!others.some(d => d.rack_position <= top && d.rack_position + d.height_u - 1 >= p)) out.push(p);
    }
    return r.units_from_top ? out : out.reverse();
  };
  const freePos = freeIn(f.rackId);
  useEffect(() => {
    if (!open || !f.rackId) return;
    if (!rackable) { setF(p => ({ ...p, rackId: '', pos: null })); return; }
    // RACK_EDITPOS_FIX: menja se samo ako se stanje u medjuvremenu nije promenilo
    // (inace bi stara vrednost pregazila poziciju upravo otvorenog uredjaja)
    if (!freePos.includes(f.pos))
      setF(p => (p.rackId === f.rackId && p.pos === f.pos ? { ...p, pos: freePos[0] ?? null } : p));
  }, [open, f.rackId, height, rackable, freePos.join(',')]);  // eslint-disable-line
  // RACK_ATTACH_V1: kandidati za "Povezano sa" -- glavne stavke iz istog racka
  // (ili iz prostorije, ako uredjaj nije u racku); jedan nivo veze
  const attachChildren = (devices || []).filter(d => device?.id && d.attached_to_id === device.id);
  const attachCands = (devices || []).filter(d => d.id !== device?.id && !d.attached_to_id
    && (f.rackId ? d.rack_id === f.rackId : true));
  const byVendor = useMemo(() => {
    const g = {};
    (modelList || []).forEach(m => { (g[m.vendor] ||= []).push(m); });
    return Object.entries(g).sort(([a], [b]) => a.localeCompare(b));
  }, [modelList]);

  const candRows = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const rows = [];
    [['network', KIND_LABEL.network, cands?.network], ['server', KIND_LABEL.server, cands?.servers], ['ups', 'UPS', cands?.ups], ['nas', 'NAS', cands?.nas]].forEach(([k, label, list]) =>
      (list || []).forEach(c => { if (!ql || `${c.name} ${c.ip || ''}`.toLowerCase().includes(ql)) rows.push({ k, label, c }); }));
    return rows;
  }, [cands, q]);

  const linkSelect = (
    <Select className="input" value={f.link || ''} onChange={e => setF(p => ({ ...p, link: e.target.value }))}>
      <option value="">{t('infra.dev.notLinkedOpt')}</option>
      {[['network', t('infra.candGroup.network'), cands?.network], ['server', t('infra.candGroup.server'), cands?.servers], ['ups', 'UPS', cands?.ups], ['nas', 'NAS', cands?.nas]].map(([k, label, list]) =>
        list?.length > 0 && (
          <optgroup key={k} label={label}>
            {list.map(c => <option key={c.id} value={`${k}:${c.id}`} disabled={!!c.linkedTo && c.linkedTo !== device?.id}>
              {c.name}{c.ip ? ` (${c.ip})` : ''}{c.linkedTo && c.linkedTo !== device?.id ? t('infra.dev.alreadyInRack') : ''}</option>)}
          </optgroup>
        ))}
    </Select>
  );
  const modelSelect = (
    <Select className="input" value={f.modelId || ''} onChange={e => setF(p => ({ ...p, modelId: e.target.value }))}>
      <option value="">{t('infra.dev.noModelGeneric')}</option>
      {byVendor.map(([v, items]) => (
        <optgroup key={v} label={v}>
          {items.map(m => <option key={m.id} value={m.id}>{m.model} ({m.heightU ? `${m.heightU}U` : t('infra.dev.outsideRack')})</option>)}
        </optgroup>
      ))}
    </Select>
  );

  const span = p => `U${p}${height > 1 ? `–U${p + height - 1}` : ''}`;
  const placeBlock = (
    <div className="flex items-center gap-2 flex-1 min-w-0 mr-4">
      <span className="text-sm text-gray-400 flex-shrink-0">{t('infra.dev.place')}</span>
      {isEdit && f.roomId && f.roomId !== room.id ? (
        <span className="text-sm text-yellow-400">{t('infra.dev.movesOut')}</span>
      ) : !rackable ? (
        <span className="text-sm text-gray-400">{t('infra.dev.notRackable')}</span>
      ) : (<>
        <Select className="input w-64" value={f.rackId || ''} onChange={e => setF(p => ({ ...p, rackId: e.target.value, pos: null }))}>
          <option value="">{t('infra.dev.outsideRack')}</option>
          {racks.map(r => <option key={r.id} value={r.id}>{r.name} ({freeIn(r.id).length ? t('infra.dev.freeSlots', { count: freeIn(r.id).length }) : t('infra.dev.noSpace')})</option>)}
        </Select>
        {f.rackId && (freePos.length ? (
          <Select className="input w-32" value={f.pos || ''} onChange={e => setF(p => ({ ...p, pos: Number(e.target.value) }))}>
            {freePos.map(p => <option key={p} value={p}>{span(p)}</option>)}
          </Select>
        ) : <span className="text-sm text-yellow-400">{t('infra.dev.noSpaceFor', { h: height })}</span>)}
      </>)}
    </div>
  );

  const common = (
    <div className="grid grid-cols-2 gap-3">
      <div className="col-span-2"><label className="label">{t('infra.dev.name')}</label>
        <input className="input" value={f.name || ''} onChange={e => setF(p => ({ ...p, name: e.target.value, autoName: false }))} /></div>
      {(isEdit || kind !== 'passive') && <div className="col-span-2"><label className="label">{t('infra.dev.model')}</label>{modelSelect}
</div>}
      {!f.modelId && <div><label className="label">{t('infra.dev.height')}</label>
        <input className="input" type="number" min={1} max={60} value={f.heightU || 1} onChange={e => setF(p => ({ ...p, heightU: e.target.value }))} /></div>}
      {isEdit && <div className="col-span-2"><label className="label">{t('infra.dev.linkedMonitoring')}</label>{linkSelect}</div>}
      {isEdit && rooms?.length > 1 && <div className="col-span-2"><label className="label">{t('infra.dev.room')}</label>
        <RoomSelect rooms={rooms} value={f.roomId || room.id} onChange={v => setF(p => ({ ...p, roomId: v }))} /></div>}
      {/* RACK_ATTACH_V1 */}
      {(!isEdit || !f.roomId || f.roomId === room.id) && <div className="col-span-2"><label className="label">{t('infra.dev.linkedTo')}</label>
        {attachChildren.length > 0 ? (
          <p className="text-sm text-gray-400">{t('infra.dev.mainFor', { names: attachChildren.map(d => d.name).join(', ') })}</p>
        ) : (<>
          <Select className="input" value={f.attachedToId || ''} onChange={e => setF(p => ({ ...p, attachedToId: e.target.value }))}>
            <option value="">{t('infra.dev.notLinkedOpt')}</option>
            {f.attachedToId && !attachCands.some(d => d.id === f.attachedToId) && (
              <option value={f.attachedToId}>{(devices || []).find(d => d.id === f.attachedToId)?.name || t('infra.dev.unknown')} {t('infra.dev.notInRack')}</option>)}
            {attachCands.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
          <p className="text-xs text-gray-500 mt-1">{t('infra.dev.linkedHint')}</p>
        </>)}
      </div>}
      <div><label className="label">{t('infra.dev.serial')}</label>
        <input className="input" value={f.serialNumber || ''} onChange={e => setF(p => ({ ...p, serialNumber: e.target.value }))} /></div>
      <div className="col-span-2"><label className="label">{t('infra.dev.notes')}</label>
        <textarea className="input" rows={2} value={f.notes || ''} onChange={e => setF(p => ({ ...p, notes: e.target.value }))} /></div>
      {/* RACK_NIC_V1: rucni mrezni portovi (vide se samo u Zoom prikazu) */}
      {nicsAllowed && (
        <div className="col-span-2 space-y-2">
          <label className="label">{t('infra.dev.manualPorts')}</label>
          <p className="text-xs text-gray-500 -mt-1">
            {f.link?.startsWith('server:')
              ? t('infra.dev.manualPortsMon')
              : t('infra.dev.manualPortsNoMon')}
          </p>
          {(f.nics || []).map((n, i) => (
            <div key={i} className="flex gap-2">
              <input className="input flex-1" value={n.name} placeholder={t('infra.dev.portPh')}
                onChange={e => setF(p => ({ ...p, nics: p.nics.map((x, k) => k === i ? { ...x, name: e.target.value } : x) }))} />
              <Select className="input w-28" value={n.type}
                onChange={e => setF(p => ({ ...p, nics: p.nics.map((x, k) => k === i ? { ...x, type: e.target.value } : x) }))}>
                {['rj45', 'sfp', 'sfp+', 'sfp28', 'qsfp+'].map(t => <option key={t} value={t}>{t.toUpperCase()}</option>)}
              </Select>
              <button type="button" className="btn-ghost p-1.5 text-red-400" title={t('infra.dev.removePort')}
                onClick={() => setF(p => ({ ...p, nics: p.nics.filter((_, k) => k !== i) }))}><X size={14} /></button>
            </div>
          ))}
          <button type="button" className="text-xs text-blue-400 hover:underline"
            onClick={() => setF(p => ({ ...p, nics: [...(p.nics || []), { name: '', type: 'rj45' }] }))}>{t('infra.dev.addPort')}</button>
        </div>
      )}
    </div>
  );

  return (
    <WideModal open={open} onClose={onClose} title={isEdit ? t('infra.dev.editTitle', { name: device.name }) : t('infra.dev.addTitle')}
      footer={<>{placeBlock}<button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={save} disabled={saving}>{saving ? <Spinner /> : null} {t('common.save')}</button></>}>
      <div className="space-y-4">
        {err && <Alert type="error" message={err} />}

        {!isEdit && (
          <div className="flex gap-1 border-b border-gray-800">
            {[['passive', t('infra.dev.tabPassive')], ['monitoring', t('infra.dev.tabMonitoring')], ['other', t('infra.dev.tabOther')]].map(([k, l]) => (
              <button key={k} onClick={() => { setKind(k); setF(p => ({ ...p, link: k === 'monitoring' ? p.link : '', modelId: k === kind ? p.modelId : '', name: k === kind ? p.name : '' })); }}
                className={`px-3 py-2 text-sm border-b-2 -mb-px ${kind === k ? 'border-brand-500 text-gray-100' : 'border-transparent text-gray-400 hover:text-gray-200'}`}>{l}</button>
            ))}
          </div>
        )}

        {!isEdit && kind === 'passive' && PASSIVE_GROUPS.map(([label, types]) => {
          const items = (modelList || []).filter(m => types.includes(m.type));
          if (!items.length) return null;
          return (
            <div key={label}>
              <p className="text-xs text-gray-500 mb-1.5">{t(`infra.passive.${label}`)}</p>
              <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))' }}>
                {items.map(m => <ModelTile key={m.id} m={m} full={full[m.id]} active={f.modelId === m.id} onClick={() => pickPassive(m)} />)}
              </div>
            </div>
          );
        })}

        {!isEdit && kind === 'monitoring' && (
          <div className="space-y-2">
            <input className="input" placeholder={t('infra.dev.searchPh')} value={q} onChange={e => setQ(e.target.value)} />
            <div className="max-h-64 overflow-y-auto border border-gray-800 rounded-lg divide-y divide-gray-800">
              {!cands ? <div className="p-3"><Spinner /></div> : candRows.length === 0 ? <p className="p-3 text-sm text-gray-500">{t('infra.dev.noResults')}</p>
                : CAND_GROUPS.map(([gk]) => {
                  const rows = candRows.filter(r => r.k === gk);
                  if (!rows.length) return null;
                  const free = rows.filter(r => !r.c.linkedTo || r.c.linkedTo === device?.id).length;
                  return (
                    <div key={gk}>
                      <div className="sticky top-0 z-[1] bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-300 flex justify-between">
                        <span>{t(`infra.candGroup.${gk}`)}</span><span className="text-gray-500">{t('infra.dev.free', { free, total: rows.length })}</span>
                      </div>
                      {rows.map(({ k, label, c }) => {
                  const used = !!c.linkedTo && c.linkedTo !== device?.id;
                  const active = f.link === `${k}:${c.id}`;
                  return (
                    <button key={`${k}${c.id}`} type="button" disabled={used} onClick={() => pickLink(k, c)}
                      className={`w-full text-left px-3 py-2 text-sm flex items-center gap-3 ${active ? 'bg-brand-600/20' : used ? 'opacity-40 cursor-not-allowed' : 'hover:bg-gray-800/60'}`}>
                      <span className={`w-2 h-2 rounded-full flex-shrink-0 ${STATUS_DOT[c.status] || 'bg-gray-600'}`} />
                      <span className="flex-1 truncate">{c.name} <span className="text-gray-500">{c.ip}</span></span>
                      {used ? <span className="text-xs text-gray-500">{t('infra.dev.inRack')}</span>
                        : c.suggestedModel && <span className="text-xs text-gray-400 font-mono">{c.suggestedModel}</span>}
                    </button>
                  );
                })}
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {(isEdit || kind !== 'passive' || f.modelId) && common}
      </div>
    </WideModal>
  );
}

// ── panel izabranog uredjaja ────────────────────────────────────────────────
function DevicePanel({ device, rack, model, mapping, states, modules, marks, highlight, selPort, onPortClick,
                       canManage, onClose, onEdit, onUnplace, onDelete, children, devices = [], onSelect,
                       devModel, stripStates, stripMarks, stripLabels }) {
  const { t } = useTranslation();   // I18N_V1
  // RACK_LOGICAL_V1: portovi koje ploca ne crta (NIC-ovi servera, rucni portovi, uredjaj bez modela)
  const extra = devModel ? (model
    ? { ...devModel, front: { ...devModel.front, blocks: (devModel.front?.blocks || []).filter(b => b.nic) } }
    : devModel) : null;
  const hasExtra = extra && (extra.front?.blocks || []).some(b => !STRIP_HIDDEN.has(b.type));
  // RACK_ATTACH_V1
  const attParent = device.attached_to_id ? devices.find(d => d.id === device.attached_to_id) : null;
  const attChildren = devices.filter(d => d.attached_to_id === device.id);
  const devLink = d => <button key={d.id} className="text-blue-400 hover:underline" onClick={() => onSelect?.(d.id)}>{d.name}</button>;
  const where = rack ? `${rack.name} · U${device.rack_position}${device.height_u > 1 ? `–U${device.rack_position + device.height_u - 1}` : ''}` : t('infra.dev.outsideRack');
  return (
    <div className="card card-solid space-y-3">   {/* pluta preko rackova -> puna pozadina */}
      <div className="flex justify-between items-start gap-2">
        <div className="min-w-0">
          <p className="font-medium truncate">{device.name}</p>
          <p className="text-xs text-gray-500">{model ? `${model.vendor} ${model.model}` : t('infra.dev.genericDevice')} · {where}</p>
        </div>
        <button className="btn-ghost p-1.5" onClick={onClose}><X size={14} /></button>
      </div>
      {model && (
        <div className="bg-gray-950 rounded-lg p-2">
          <Faceplate model={model} portState={states} portInfo={mapping?.info}
            modules={modules} cables={marks} highlight={highlight}
            statusColor={STATUS_LED[device.lamp_status]}
            selected={selPort} onPortClick={p => onPortClick(p.pkey)} />
        </div>
      )}
      {hasExtra && (
        <div className="bg-gray-950 rounded-lg p-2 space-y-1.5">
          <p className="text-xs text-gray-500">{model ? t('infra.dev.netPortsMon') : t('infra.dev.ports')}</p>
          <div>
            <PortStrip model={extra} states={stripStates} info={mapping?.info} cables={stripMarks}
              highlight={highlight} labels={stripLabels} selected={selPort} onPick={onPortClick} />
          </div>
        </div>
      )}
      {(model || hasExtra) && !selPort && <p className="text-xs text-gray-500">{t('infra.dev.clickPort')}</p>}
      {children && <div className="bg-gray-800/30 rounded-lg p-3">{children}</div>}
      <div className="text-sm space-y-1">
        {device.linked_kind ? (
          <p className="flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full ${STATUS_DOT[device.linked_status] || 'bg-gray-600'}`} />
            <span className="text-gray-400">{KIND_LABEL[device.linked_kind]}:</span> {device.linked_name}
            <span className="text-gray-500">({device.linked_status})</span>
          </p>
        ) : <p className="text-gray-500 text-xs">{t('infra.dev.notLinked')}</p>}
        {attParent && <p className="text-xs"><span className="text-gray-500">{t('infra.dev.linkedToLabel')}</span> {devLink(attParent)}
          {!device.linked_kind && device.lamp_status && <span className="text-gray-500"> — stanje preuzima od nje ({device.lamp_status})</span>}</p>}
        {attChildren.length > 0 && <p className="text-xs"><span className="text-gray-500">{t('infra.dev.linkedItems')}</span>{' '}
          {attChildren.map((d, i) => <React.Fragment key={d.id}>{i > 0 && ', '}{devLink(d)}</React.Fragment>)}</p>}
        {device.serial_number && <p className="text-xs"><span className="text-gray-500">S/N:</span> <span className="font-mono">{device.serial_number}</span></p>}
        {device.notes && <p className="text-xs text-gray-400 whitespace-pre-wrap">{device.notes}</p>}
        {mapping?.unmatched?.length > 0 && <p className="text-xs text-yellow-400">{t('infra.dev.unmatched', { list: mapping.unmatched.join(', ') })}</p>}
      </div>
      {canManage && (
        <div className="flex flex-wrap gap-2 pt-1">
          <button className="btn-secondary" onClick={onEdit}><Pencil size={14} /> {t('infra.dev.edit')}</button>
          {rack && <button className="btn-secondary" onClick={onUnplace}><Unlink size={14} /> {t('infra.dev.unplace')}</button>}
          <button className="btn-danger" onClick={onDelete}><Trash2 size={14} /> {t('infra.dev.delete')}</button>
        </div>
      )}
    </div>
  );
}

// ── uvecan prikaz racka: kartice uredjaja sa trakama portova ────────────────
function portSummary(model) {
  const g = new Map();
  (model?.ports || []).filter(p => !p.combo && !STRIP_HIDDEN.has(p.type)).forEach(p => {
    const k = `${p.type.toUpperCase()}${p.speed ? ' ' + p.speed : ''}${p.poe === 'out' ? ' PoE' : ''}`;
    g.set(k, (g.get(k) || 0) + 1);
  });
  return [...g].map(([k, n]) => `${n} × ${k}`).join(' · ');
}

// I18N_V1: nazivi tipova iz prevoda (infra.type.*)
const TYPE_BADGE = new Proxy({}, { get: (_, k) => i18n.t(`infra.type.${String(k)}`, { defaultValue: '' }) || undefined });
const LINK_BADGE = { online: 'badge-green', offline: 'badge-red', warning: 'badge-yellow', on_battery: 'badge-orange', low_battery: 'badge-red' };

// RACK_LOGICAL_V1: kartica uredjaja sa trakom portova (logicki prikaz)
function DeviceStripCard({ d, rack, m, mappings, states, marks, highlights, labels, selectedId, selPort,
                           onPick, canManage, onEdit, onUnplace, onDelete }) {
  const { t } = useTranslation();   // I18N_V1
  const where = rack ? `${rack.name} · U${d.rack_position}${d.height_u > 1 ? `–U${d.rack_position + d.height_u - 1}` : ''}` : t('infra.dev.outsideRack');
  const hasPorts = m && (m.front?.blocks || []).some(b => !STRIP_HIDDEN.has(b.type));
  const head = (
    <div className="flex items-center gap-2 min-w-0 flex-wrap">
      <span className="font-mono font-semibold text-gray-100">{d.name}</span>
      <span className="badge-gray">{TYPE_BADGE[m?.type] || t('infra.type.other')}</span>
      <span className="text-sm text-gray-400 truncate">{m ? `${m.vendor !== 'Generic' ? m.vendor + ' ' : ''}${m.model}` : t('infra.dev.noModel')} · {where}</span>
      {d.linked_kind && <span className={LINK_BADGE[d.linked_status] || 'badge-gray'}>{d.linked_status}</span>}
    </div>
  );
  const actions = canManage && (
    <div className="flex gap-4 text-sm flex-shrink-0">
      <button className="text-brand-400 hover:underline" onClick={() => onEdit(d)}>{t('infra.dev.edit')}</button>
      {rack && <button className="text-brand-400 hover:underline" onClick={() => onUnplace(d)}>{t('infra.dev.unplace')}</button>}
      <button className="text-red-400 hover:underline" onClick={() => onDelete(d)}>{t('infra.dev.delete')}</button>
    </div>
  );
  if (!hasPorts) {
    return (
      <div className="px-4 py-2.5 rounded-xl border border-gray-800 bg-gray-900/50 flex items-center justify-between gap-3">
        {head}{actions}
      </div>
    );
  }
  return (
    <div className={`card space-y-3 ${selectedId === d.id ? 'ring-1 ring-brand-500/60' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        {head}
        <span className="text-xs font-mono text-gray-500 text-right">{[d.linked_ip, portSummary(m)].filter(Boolean).join(' · ')}</span>
      </div>
      {actions && <div className="flex justify-end">{actions}</div>}
      <div className="bg-gray-950 rounded-lg p-3">
        <PortStrip model={m} states={states[d.id]} info={mappings[d.id]?.info}
          cables={marks[d.id]} highlight={highlights.get(d.id)} labels={labels[d.id]}
          selected={selectedId === d.id ? selPort : null} onPick={port => onPick(d.id, port)} />
      </div>
    </div>
  );
}

// RACK_LOGICAL_V1: logicki prikaz cele prostorije -- levo uredjaji iz rackova
// (po racku, odozgo nadole), desno uredjaji van racka; detalj porta u koloni desno
function LogicalView({ racks, devices, models, devModels, onBack, children, ...card }) {
  const { t } = useTranslation();   // I18N_V1
  const unplaced = devices.filter(d => !d.rack_id).sort((a, b) => a.name.localeCompare(b.name));
  const cardFor = (d, rack) => (
    <DeviceStripCard key={d.id} d={d} rack={rack} m={devModels?.[d.id] || (d.model_id && models[d.model_id])} {...card} />
  );
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button className="btn-secondary" onClick={onBack}><Minimize2 size={14} /> {t('infra.logical.back')}</button>
          <div>
            <p className="font-medium">{t('infra.logical.title')}</p>
            <p className="text-xs text-gray-500">{t('infra.logical.summary', { racks: racks.length, count: devices.length })}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-gray-400">
          {['up', 'down', 'disabled', 'notPresent', 'unknown'].map(k => [k, t(`infra.logical.${k}`)]).map(([k, l]) => (
            <span key={k} className="inline-flex items-center gap-1.5"><span className={`inline-block w-4 h-3.5 rounded-sm border ${STRIP_CLS[k]}`} />{l}</span>
          ))}
          <span className="inline-flex items-center gap-1.5"><span className="relative inline-block w-4 h-3.5 rounded-sm border border-gray-600 bg-gray-900"><span className="absolute left-0.5 right-0.5 bottom-0.5 h-0.5 bg-blue-400" /></span>{t('infra.logical.cable')}</span>
          <span className="inline-flex items-center gap-1.5"><span className="inline-block w-4 h-3.5 rounded-sm border border-gray-600 bg-gray-900 ring-2 ring-yellow-400" />{t('infra.logical.otherEnd')}</span>
        </div>
      </div>

      <div className="flex gap-4 items-start">
        {/* RACK_LOGICAL_V1: rack 2/3, van racka 1/3 (uredjaji van racka su tipicno uzi) */}
        <div className="flex-[2] min-w-0 space-y-4">
          {racks.length === 0 && <div className="card text-sm text-gray-400">{t('infra.logical.noRack')}</div>}
          {racks.map(r => {
            const ordered = devices.filter(d => d.rack_id === r.id)
              .sort((a, b) => topRowOf(r, a.rack_position, a.height_u) - topRowOf(r, b.rack_position, b.height_u));
            return (
              <div key={r.id} className="space-y-2">
                <p className="text-sm font-medium text-gray-300">{r.name} <span className="text-gray-500 font-normal">{t('infra.logical.rackInfo', { u: r.height_u, count: ordered.length })}</span></p>
                {ordered.length === 0 ? <div className="card text-sm text-gray-500">{t('infra.logical.empty')}</div> : ordered.map(d => cardFor(d, r))}
              </div>
            );
          })}
        </div>
        <div className="flex-[1] min-w-0 space-y-2">
          <p className="text-sm font-medium text-gray-300">{t('infra.logical.outside')} <span className="text-gray-500 font-normal">{t('infra.logical.outsideInfo', { count: unplaced.length })}</span></p>
          {unplaced.length === 0 ? <div className="card text-sm text-gray-500">{t('infra.logical.noOutside')}</div> : unplaced.map(d => cardFor(d, null))}
        </div>
        <div className="w-[340px] flex-shrink-0 sticky top-16">
          <div className="card">
            {children || <p className="text-sm text-gray-500">{t('infra.logical.clickPort')}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

// RACK_LOGICAL_V1: uredjaji van racka pored rackova -- svaki svojim izgledom,
// u istoj razmeri kao rack; zona je i mesto za skidanje iz racka (drag & drop)
function OffRackArea({ devices, models, rowH, canManage, selectedId, onSelect, dragRef, setPreview, isRackable, onUnplaceDrop }) {
  const { t } = useTranslation();   // I18N_V1
  const mm = rowH / U_MM;   // px po mm, isto kao u racku
  const [over, setOver] = useState(false);
  return (
    <div className="flex-shrink-0" style={{ minWidth: 220, maxWidth: 760 }}
      onDragOver={e => { if (dragRef.current) { e.preventDefault(); if (!over) setOver(true); } }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false); }}
      onDrop={e => { e.preventDefault(); setOver(false); onUnplaceDrop(); }}>
      <div className="mb-1.5">
        <p className="text-sm font-medium">{t('infra.unplaced.title')}</p>
        <p className="text-xs text-gray-500">{t('infra.unplaced.count', { count: devices.length })}{canManage ? t('infra.unplaced.drag') : ''}</p>
      </div>
      <div className={`flex flex-wrap items-end gap-x-5 gap-y-6 p-3 rounded-lg border min-h-[160px] ${over ? 'border-brand-500 bg-brand-600/10' : 'border-dashed border-gray-800'}`}>
        {devices.length === 0 && <p className="text-xs text-gray-600 m-auto">{t('infra.unplaced.empty')}</p>}
        {devices.map(d => {
          const m = d.model_id && models[d.model_id];
          const rackable = isRackable(d);
          const wmm = m ? (m.form.mount === 'none' ? m.form.body_width_mm : RACK_WIDTH_MM) : 200;
          return (
            <div key={d.id} draggable={canManage && rackable}
              onDragStart={e => {
                dragRef.current = { id: d.id, h: d.height_u, grabRow: 0, rackable };
                e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', d.id);
              }}
              onDragEnd={() => { dragRef.current = null; setPreview(null); }}
              onClick={() => onSelect(d.id)}
              title={rackable ? d.name : `${d.name} · ne ide u rack`}
              className={`${canManage && rackable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}
              style={{ width: Math.max(70, wmm * mm) }}>
              <p className={`flex items-center gap-1.5 text-xs mb-1 truncate ${selectedId === d.id ? 'text-brand-200' : 'text-gray-300'}`}>
                {d.lamp_status && <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${STATUS_DOT[d.lamp_status] || 'bg-gray-600'}`} />}
                <span className="truncate">{d.name}</span>
              </p>
              <div className={`rounded-sm ${selectedId === d.id ? 'ring-2 ring-brand-500' : ''}`}>
                {m ? <Faceplate model={m} showNumbers={false} maxHeight="none" statusColor={STATUS_LED[d.lamp_status]} />
                   : <div className="bg-gray-700 border border-gray-600 flex items-center px-2 text-xs text-gray-200" style={{ height: d.height_u * rowH }}>{d.name}</div>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── stranica ────────────────────────────────────────────────────────────────
export default function RoomView() {
  const { t } = useTranslation();   // I18N_V1
  const { roomId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { activeTenant, hasPerm } = useAuthStore();
  const tenantId = activeTenant?.id;
  const canManage = hasPerm('perm_network_manage');

  const [data, setData] = useState(null);
  const [models, setModels] = useState({});
  const [modelList, setModelList] = useState([]);
  const [err, setErr] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [devForm, setDevForm] = useState({ open: false });
  const [rackForm, setRackForm] = useState({ open: false });
  const [roomForm, setRoomForm] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [preview, setPreview] = useState(null);
  const dragRef = useRef(null);
  const firstTenant = useRef(tenantId);
  const [selPort, setSelPort] = useState(null);
  const [portStates, setPortStates] = useState({});
  const [cabling, setCabling] = useState({ ports: {}, cables: [] });
  const [allRooms, setAllRooms] = useState([]);
  const [trace, setTrace] = useState(null);
  const [cableDlg, setCableDlg] = useState({ open: false });
  // Uvecan prikaz racka (kartice uredjaja sa trakama portova)
  const [logical, setLogical] = useState(false);   // RACK_LOGICAL_V1
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') setLogical(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const loadPorts = useCallback(async () => {
    if (!tenantId) return;
    try { setPortStates((await api.get(`/tenants/${tenantId}/infra/rooms/${roomId}/port-states`)).data); } catch {}
  }, [tenantId, roomId]);
  useEffect(() => {
    loadPorts();
    const t = setInterval(loadPorts, 60000);   // SNMP interface walk je na 5 min, 60 s je dovoljno
    return () => clearInterval(t);
  }, [loadPorts]);

  const loadCabling = useCallback(async () => {
    if (!tenantId) return;
    try { setCabling((await api.get(`/tenants/${tenantId}/infra/rooms/${roomId}/cabling`)).data); } catch {}
  }, [tenantId, roomId]);

  const load = useCallback(async () => {
    if (!tenantId) return;
    try {
      const d = (await api.get(`/tenants/${tenantId}/infra/rooms/${roomId}`)).data;
      setData({ ...d, devices: withLamp(d.devices) });   // RACK_NAS_V1
      loadCabling();
      const ids = [...new Set(d.devices.map(x => x.model_id).filter(Boolean))];
      const loaded = await Promise.all(ids.map(id => loadModel(id).catch(() => null)));
      setModels(prev => ({ ...prev, ...Object.fromEntries(loaded.filter(Boolean).map(m => [m.id, m])) }));
      loadPorts();
    } catch (e) {
      if (e?.response?.status === 404) navigate('/infra'); else setErr(errMsg(e, t('common.loadError')));
    }
  }, [tenantId, roomId, navigate, loadPorts, loadCabling]);

  useEffect(() => { load(); }, [load]);
  // dolazak sa drugog kraja kabla iz druge lokacije: izaberi uredjaj i port
  useEffect(() => {
    const st = location.state;
    setLogical(false);
    setSelectedId(st?.dev || null); setSelPort(st?.port || null);
  }, [roomId, location.key]);  // eslint-disable-line
  useEffect(() => { loadModelList().then(setModelList).catch(() => {}); }, []);
  useEffect(() => {
    if (tenantId) api.get(`/tenants/${tenantId}/infra/rooms`).then(r => setAllRooms(r.data)).catch(() => {});
  }, [tenantId, roomId]);
  // promena tenanta -- lokacija pripada drugom tenantu
  useEffect(() => { if (firstTenant.current && tenantId !== firstTenant.current) navigate('/infra'); }, [tenantId, navigate]);

  // RACK_NIC_V1: efektivni model po uredjaju (model + NIC portovi) -- NE za Faceplate
  const devModels = useMemo(() => Object.fromEntries((data?.devices || []).map(d =>
    [d.id, nicModel(d.model_id && models[d.model_id], cabling.nics?.[d.id])])), [data, models, cabling]);
  const mappings = useMemo(() => {
    const out = {};
    (data?.devices || []).forEach(d => {
      const m = d.model_id && models[d.model_id];
      if (m && d.network_device_id) out[d.id] = mapInterfaces(m, portStates[d.id] || []);
      else if (cabling.nics?.[d.id]?.length) out[d.id] = nicMapping(cabling.nics[d.id]);
    });
    return out;
  }, [data, models, portStates, cabling]);

  // dokumentacija portova: moduli, oznake, kablovi -> po uredjaju
  const cableIdx = useMemo(() => indexCables(cabling.cables), [cabling]);
  const { modules, labels, marks, states } = useMemo(() => {
    const modules = {}, labels = {}, marks = {}, states = {};
    (data?.devices || []).forEach(d => {
      const info = cabling.ports?.[d.id] || {};
      modules[d.id] = Object.fromEntries(Object.entries(info).filter(([, v]) => v.module).map(([k, v]) => [k, v.module]));
      labels[d.id] = Object.fromEntries(Object.entries(info).filter(([, v]) => v.label).map(([k, v]) => [k, v.label]));
      marks[d.id] = cableMarks(cableIdx, d.id);
      const m = devModels[d.id];
      states[d.id] = computePortStates(m, mappings[d.id], modules[d.id]);
    });
    // Faceplate crta samo prednju stranu -- oznaka = kabl spreda
    const frontMarks = Object.fromEntries(Object.entries(marks).map(([id, mk]) =>
      [id, Object.fromEntries(Object.entries(mk).filter(([, v]) => v.front).map(([k, v]) => [k, v.front]))]));
    return { modules, labels, marks: { strip: marks, face: frontMarks }, states };
  }, [data, cabling, cableIdx, devModels, mappings]);

  // trace izabranog porta (i isticanje svih portova na putanji)
  const selDevice = (data?.devices || []).find(d => d.id === selectedId);
  const selModel = selDevice ? devModels[selDevice.id] : null;  // RACK_NIC_V1: + NIC portovi
  const selPortObj = selModel && selPort ? (selModel.ports || []).find(p => p.key === selPort) : null;
  useEffect(() => {
    setTrace(null);
    if (!tenantId || !selectedId || !selPortObj || ['power', 'usb', 'outlet'].includes(selPortObj.type)) return;
    let live = true;
    api.get(`/tenants/${tenantId}/infra/trace`, { params: { deviceId: selectedId, port: selPortObj.key } })
      .then(r => { if (live) setTrace(r.data.path); }).catch(() => {});
    return () => { live = false; };
  }, [tenantId, selectedId, selPortObj?.key, cabling]);  // eslint-disable-line
  const highlights = useMemo(() => {
    const h = new Map();
    (trace || []).forEach(x => {
      if (x.kind !== 'port' || (x.deviceId === selectedId && x.port === selPort)) return;
      if (!h.has(x.deviceId)) h.set(x.deviceId, new Set());
      h.get(x.deviceId).add(x.port);
    });
    return h;
  }, [trace, selectedId, selPort]);

  const racks = data?.racks || [];
  const devices = data?.devices || [];
  const unplaced = devices.filter(d => !d.rack_id);
  const selected = devices.find(d => d.id === selectedId);
  const modelSummary = id => modelList.find(m => m.id === id);
  const isRackable = d => !d.model_id || (modelSummary(d.model_id)?.heightU ?? 1) > 0;

  // skok na port (drugi kraj kabla, tacka u trace-u)
  const jumpTo = (devId, port, rid) => {
    if (rid && rid !== roomId) { navigate(`/infra/rooms/${rid}`, { state: { dev: devId, port } }); return; }
    const d = devices.find(x => x.id === devId);
    if (!d) return;
    setSelectedId(devId); setSelPort(port);
  };
  const portDetail = (selDevice && selPortObj) ? (
    <PortDetail tenantId={tenantId} device={selDevice} model={selModel} port={selPortObj} room={data.room}
      mapping={mappings[selDevice.id]} info={cabling.ports?.[selDevice.id]?.[selPortObj.key]} cableIdx={cableIdx}
      trace={trace} canManage={canManage} onChanged={loadCabling} onJump={jumpTo}
      onConnect={side => setCableDlg({ open: true, from: {
        deviceId: selDevice.id, deviceName: selDevice.name, port: selPortObj.key, side, portType: selPortObj.type } })}
      onEditCable={(cable, self, other) => setCableDlg({ open: true, edit: { cable, self, other } })} />
  ) : null;

  const place = async (deviceId, rackId, position) => {
    try {
      await api.patch(`/tenants/${tenantId}/infra/devices/${deviceId}/place`, { rackId, position });
      setErr('');
    } catch (e) { setErr(errMsg(e, t('infra.dev.moveFailed'))); }
    load();
  };

  const onDrop = (rack, pv) => {
    const drag = dragRef.current;
    dragRef.current = null; setPreview(null);
    if (!drag) return;
    if (!drag.rackable) { setErr(t('infra.dev.notRackableErr')); return; }
    if (!pv.ok) { setErr(t('infra.dev.noFit')); return; }
    place(drag.id, rack.id, pv.position);
  };

  const doConfirm = async () => {
    const c = confirm; setConfirm(null);
    try {
      if (c.kind === 'rack') await api.delete(`/tenants/${tenantId}/infra/racks/${c.item.id}`);
      if (c.kind === 'device') { await api.delete(`/tenants/${tenantId}/infra/devices/${c.item.id}`); setSelectedId(null); }
    } catch (e) { setErr(errMsg(e, t('common.deleteFailed'))); }
    load();
  };

  if (!data) {
    return err ? <Alert type="error" message={err} /> : <div className="flex items-center gap-2 text-sm text-gray-400"><Spinner /> {t('common.loading')}</div>;
  }
  const { room } = data;

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center sticky top-0 z-10 py-2 page-bar">
        <div className="flex items-center gap-3 min-w-0">
          <Link to={`/infra/sites/${room.site_id}`} className="btn-ghost p-1.5" title={room.site_name}><ArrowLeft size={16} /></Link>
          <div className="min-w-0">
            <p className="text-xs text-gray-500">
              <Link to="/infra" className="hover:text-gray-300">{t('infra.roomView.sites')}</Link>
              <span className="mx-1.5">/</span>
              <Link to={`/infra/sites/${room.site_id}`} className="hover:text-gray-300">{room.site_name}</Link>
              {room.floor && <span className="text-gray-600"> · {room.floor}</span>}
            </p>
            <h1 className="text-xl font-semibold truncate">{room.name}</h1>
          </div>
          {canManage && <button className="btn-ghost p-1.5" title={t('infra.roomView.editRoom')} onClick={() => setRoomForm(true)}><Pencil size={14} /></button>}
        </div>
        <div className="flex gap-2 items-center">
        {!logical && (devices.length > 0) && (
          <button className="btn-secondary" title={t('infra.roomView.logicalTitle')} onClick={() => { setLogical(true); window.scrollTo({ top: 0 }); }}>
            <Maximize2 size={15} /> {t('infra.roomView.logical')}
          </button>
        )}
        {canManage && (
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={() => setRackForm({ open: true, rack: null })}><Plus size={16} /> {t('infra.roomView.rack')}</button>
            <button className="btn-primary" onClick={() => setDevForm({ open: true, device: null, preset: null })}><Plus size={16} /> {t('infra.roomView.device')}</button>
          </div>
        )}
        </div>
      </div>

      {err && <Alert type="error" message={err} onClose={() => setErr('')} />}

      {logical ? (
        <LogicalView racks={racks} devices={devices} models={models} devModels={devModels}
          mappings={mappings} states={states} marks={marks.strip} highlights={highlights} labels={labels}
          selectedId={selectedId} selPort={selPort} onPick={(id, port) => { setSelectedId(id); setSelPort(port); }}
          canManage={canManage} onBack={() => setLogical(false)}
          onEdit={d => setDevForm({ open: true, device: d, preset: null })}
          onUnplace={d => place(d.id, null, null)}
          onDelete={d => setConfirm({ kind: 'device', item: d })}>
          {portDetail}
        </LogicalView>
      ) : (
      <div className="flex gap-4 items-start">
        <div className="flex-1 min-w-0 space-y-4">
          <div className="overflow-x-auto pb-2">
            <div className="flex gap-6 items-start">
              {racks.length === 0 && (
                <div className="card text-sm text-gray-400 self-start">
                  {t('infra.roomView.noRack')} {canManage && <button className="text-brand-400 hover:underline" onClick={() => setRackForm({ open: true, rack: null })}>{t('infra.roomView.addRack')}</button>}
                </div>
              )}
              {racks.map(r => (
                <RackColumn key={r.id} rack={r} devices={devices.filter(d => d.rack_id === r.id)} models={models}
                  rowH={ROW_H} states={states} modules={modules} marks={marks.face} highlights={highlights} selPort={selPort}
                  onPortClick={(id, port) => { setSelectedId(id); setSelPort(port); }}
                  canManage={canManage} selectedId={selectedId} onSelect={id => { setSelectedId(id); setSelPort(null); }}
                  onEmptyClick={(rack, u) => setDevForm({ open: true, device: null, preset: { rackId: rack.id, position: u } })}
                  onEdit={rack => setRackForm({ open: true, rack })}
                  onDelete={rack => setConfirm({ kind: 'rack', item: rack })}
                  dragRef={dragRef} preview={preview} setPreview={setPreview} onDrop={onDrop} />
              ))}
              {/* RACK_LOGICAL_V1: uredjaji van racka, svaki svojim izgledom */}
              <OffRackArea devices={unplaced} models={models} rowH={ROW_H} canManage={canManage}
                selectedId={selectedId} onSelect={id => { setSelectedId(id); setSelPort(null); }}
                dragRef={dragRef} setPreview={setPreview} isRackable={isRackable}
                onUnplaceDrop={() => {
                  const drag = dragRef.current; dragRef.current = null; setPreview(null);
                  const d = drag && devices.find(x => x.id === drag.id);
                  if (d?.rack_id) place(d.id, null, null);
                }} />
            </div>
          </div>
        </div>

        {/* RACK_PANEL_OVERLAY: panel pluta preko rackova (fixed), ne suzava prostor */}
        {selected && (
          <div className="fixed right-4 lg:right-6 top-16 lg:top-6 z-30 w-[420px] max-w-[calc(100vw-2rem)]
                          max-h-[calc(100vh-5rem)] lg:max-h-[calc(100vh-3rem)] overflow-y-auto
                          rounded-xl shadow-2xl shadow-black/60">
            <DevicePanel device={selected} rack={racks.find(r => r.id === selected.rack_id)}
              model={selected.model_id ? models[selected.model_id] : null} canManage={canManage}
              mapping={mappings[selected.id]} states={states[selected.id]} modules={modules[selected.id]}
              marks={marks.face[selected.id]} highlight={highlights.get(selected.id)}
              selPort={selPort} onPortClick={setSelPort}
              devModel={devModels[selected.id]} stripStates={states[selected.id]} stripMarks={marks.strip[selected.id]}
              stripLabels={labels[selected.id]}
              onClose={() => setSelectedId(null)}
              onEdit={() => setDevForm({ open: true, device: selected, preset: null })}
              onUnplace={() => place(selected.id, null, null)}
              onDelete={() => setConfirm({ kind: 'device', item: selected })}
              devices={devices} onSelect={id => { setSelectedId(id); setSelPort(null); }}>
              {portDetail}
            </DevicePanel>
          </div>
        )}
      </div>
      )}

      {/* RACK_EDITPOS_FIX: svako otvaranje = sveza forma (bez stanja prethodnog uredjaja) */}
      <DeviceForm key={devForm.open ? `${devForm.device?.id || 'new'}:${devForm.preset?.rackId || ''}:${devForm.preset?.position || ''}` : 'closed'}
        open={devForm.open} device={devForm.device} preset={devForm.preset} room={room} rooms={allRooms} racks={racks}
        devices={devices} models={models}
        tenantId={tenantId} modelList={modelList}
        onClose={() => setDevForm({ open: false })}
        onSaved={() => { setDevForm({ open: false }); load(); }} />
      <CableDialog open={cableDlg.open} tenantId={tenantId} room={room} from={cableDlg.from} edit={cableDlg.edit}
        onClose={() => setCableDlg({ open: false })}
        onSaved={() => { setCableDlg({ open: false }); loadCabling(); }} />
      <RackForm open={rackForm.open} rack={rackForm.rack} roomId={room.id} tenantId={tenantId} rooms={allRooms}
        onClose={() => setRackForm({ open: false })}
        onSaved={() => { setRackForm({ open: false }); load(); }} />
      <RoomForm open={roomForm} room={room} tenantId={tenantId}
        onClose={() => setRoomForm(false)} onSaved={() => { setRoomForm(false); load(); }} />
      <ConfirmDialog open={!!confirm} danger
        title={confirm?.kind === 'rack' ? t('infra.roomView.delRackTitle') : t('infra.roomView.delDevTitle')}
        message={confirm?.kind === 'rack'
          ? t('infra.roomView.delRackMsg', { name: confirm?.item.name })
          : t('infra.roomView.delDevMsg', { name: confirm?.item.name })}
        onConfirm={doConfirm} onCancel={() => setConfirm(null)} />
    </div>
  );
}
