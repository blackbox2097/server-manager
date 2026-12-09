// src/pages/network/NetworkDevices.jsx
import React, { useState, useEffect, useCallback, memo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Router, ArrowDown, ArrowUp, Search, Download, Columns3 } from 'lucide-react';
import api from '../../services/api';
import ws from '../../services/ws';
import useAuthStore from '../../store/authStore';
import {
  StatusBadge, Modal, ConfirmDialog,
  Alert, Spinner, Empty, formatNetSpeed, exportToXlsx, Select, useClosing, useColumnWidths, ColumnResizer, ExpandPanel, COL_SPACER, withSpacer
} from '../../components/ui';
import { getNetworkDeviceColumns, DEVICE_TYPES } from '../../utils/networkDeviceColumns';
import { openWebProxy } from '../../utils/openWebProxy';

function F({ label, children }) {
  return <div><label className="label">{label}</label>{children}</div>;
}

const DeviceForm = memo(function DeviceForm({ deviceRef, tenantId, locations, onSave, onClose }) {
  const device = deviceRef.current;
  const isEdit = !!device?.id;

  const [form, setForm] = useState(() => ({
    name: '', description: '', ipAddress: '', deviceType: 'other', vendor: '', model: '', location: '',
    snmpPort: 161, snmpVersion: 'v2c', community: '',
    v3Username: '', v3SecurityLevel: 'authPriv', v3AuthProtocol: 'SHA', v3AuthPassword: '',
    v3PrivProtocol: 'AES', v3PrivPassword: '',
    pollIntervalSec: 60, rawRetentionHours: 72, rollupBucketMinutes: 60, rollupRetentionDays: 90,
    emailAlerts: true, // NW_WARN_V1
    webScheme: '', webPort: '', // WEBPROXY_V1: '' = automatski
    ...(isEdit ? {
      name: device.name, description: device.description || '', ipAddress: device.ip_address,
      deviceType: device.device_type, vendor: device.vendor || '', model: device.model || '', location: device.location || '',
      snmpPort: device.snmp_port, snmpVersion: device.snmp_version,
      pollIntervalSec: device.poll_interval_sec,
      emailAlerts: device.email_alerts !== false,
      webScheme: device.web_scheme || '', webPort: device.web_port ?? '',
    } : {}),
  }));
  const [saving, setSaving] = useState(false);
  const [error,  setError]  = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const handleSave = async () => {
    if (!form.name || !form.ipAddress) { setError('Naziv i IP adresa su obavezni'); return; }
    setSaving(true); setError('');
    try {
      const payload = {
        ...form,
        community: form.community || undefined,
        v3AuthPassword: form.v3AuthPassword || undefined,
        v3PrivPassword: form.v3PrivPassword || undefined,
        webScheme: form.webScheme || null,
        webPort: form.webPort === '' ? null : parseInt(form.webPort) || null,
      };
      if (isEdit) await api.put(`/tenants/${tenantId}/network-devices/${device.id}`, payload);
      else        await api.post(`/tenants/${tenantId}/network-devices`, payload);
      onSave();
    } catch (err) {
      setError(err.response?.data?.detail || 'Greška pri čuvanju');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {error && <Alert type="error" message={error} onClose={() => setError('')} />}
      {/* WIDE_FORMS_V1: levo osnovno, desno konekcija -- na uskom ekranu jedna kolona */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
      <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <F label="Naziv"><input className="input" value={form.name} onChange={e => set('name', e.target.value)} /></F>
        <F label="IP adresa"><input className="input" value={form.ipAddress} onChange={e => set('ipAddress', e.target.value)} /></F>
      </div>
      <F label="Opis"><input className="input" value={form.description} onChange={e => set('description', e.target.value)} /></F>
      <div className="grid grid-cols-2 gap-3">
        <F label="Tip uređaja">
          <Select className="input" value={form.deviceType} onChange={e => set('deviceType', e.target.value)}>
            {DEVICE_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </Select>
        </F>
        <F label="Proizvođač (opciono)"><input className="input" value={form.vendor} onChange={e => set('vendor', e.target.value)} placeholder="MikroTik, Cisco, Aruba..." /></F>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <F label="Model (opciono)"><input className="input" value={form.model} onChange={e => set('model', e.target.value)} placeholder="RB4011, Catalyst 2960..." /></F>
        <F label="Lokacija (opciono)">
          <input className="input" list="location-suggestions" value={form.location}
            onChange={e => set('location', e.target.value)} placeholder="npr. Zemun, Banovci..." />
          <datalist id="location-suggestions">
            {locations.map(loc => <option key={loc} value={loc} />)}
          </datalist>
        </F>
      </div>
      {/* WEBPROXY_V1: web interfejs kroz Server Manager */}
      <div className="grid grid-cols-2 gap-3">
        <F label="Web interfejs">
          <Select className="input" value={form.webScheme} onChange={e => set('webScheme', e.target.value)}>
            <option value="">Automatski (HTTPS pa HTTP)</option>
            <option value="https">HTTPS</option>
            <option value="http">HTTP</option>
          </Select>
        </F>
        <F label="Web port (opciono)">
          <input className="input" type="number" min={1} max={65535} value={form.webPort}
            onChange={e => set('webPort', e.target.value)}
            placeholder={form.webScheme === 'http' ? '80' : form.webScheme === 'https' ? '443' : '443 / 80'} />
        </F>
      </div>

      </div>
      <div className="space-y-4">
      <div className="border border-gray-800 rounded-lg p-3 space-y-3">
        <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">SNMP konfiguracija</p>
        <div className="grid grid-cols-2 gap-3">
          <F label="Port"><input className="input" type="number" value={form.snmpPort} onChange={e => set('snmpPort', parseInt(e.target.value) || 161)} /></F>
          <F label="Verzija">
            <Select className="input" value={form.snmpVersion} onChange={e => set('snmpVersion', e.target.value)}>
              <option value="v2c">v2c</option>
              <option value="v3">v3</option>
            </Select>
          </F>
        </div>
        {form.snmpVersion === 'v2c' && (
          <F label="Community string">
            <input className="input" type="password" value={form.community} onChange={e => set('community', e.target.value)}
              placeholder={isEdit ? '(ostavi prazno da zadržiš staru)' : 'public'} />
          </F>
        )}
        {form.snmpVersion === 'v3' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <F label="Korisnik"><input className="input" value={form.v3Username} onChange={e => set('v3Username', e.target.value)} /></F>
              <F label="Security level">
                <Select className="input" value={form.v3SecurityLevel} onChange={e => set('v3SecurityLevel', e.target.value)}>
                  <option value="noAuthNoPriv">noAuthNoPriv</option>
                  <option value="authNoPriv">authNoPriv</option>
                  <option value="authPriv">authPriv</option>
                </Select>
              </F>
            </div>
            {form.v3SecurityLevel !== 'noAuthNoPriv' && (
              <div className="grid grid-cols-2 gap-3">
                <F label="Auth protokol">
                  <Select className="input" value={form.v3AuthProtocol} onChange={e => set('v3AuthProtocol', e.target.value)}>
                    <option value="SHA">SHA</option><option value="MD5">MD5</option>
                    <option value="SHA256">SHA256</option><option value="SHA384">SHA384</option><option value="SHA512">SHA512</option>
                  </Select>
                </F>
                <F label="Auth lozinka">
                  <input className="input" type="password" value={form.v3AuthPassword} onChange={e => set('v3AuthPassword', e.target.value)}
                    placeholder={isEdit ? '(ostavi prazno da zadržiš staru)' : ''} />
                </F>
              </div>
            )}
            {form.v3SecurityLevel === 'authPriv' && (
              <div className="grid grid-cols-2 gap-3">
                <F label="Priv protokol">
                  <Select className="input" value={form.v3PrivProtocol} onChange={e => set('v3PrivProtocol', e.target.value)}>
                    <option value="AES">AES128</option><option value="AES192">AES192</option>
                    <option value="AES256">AES256</option><option value="DES">DES</option><option value="3DES">3DES</option>
                  </Select>
                </F>
                <F label="Priv lozinka">
                  <input className="input" type="password" value={form.v3PrivPassword} onChange={e => set('v3PrivPassword', e.target.value)}
                    placeholder={isEdit ? '(ostavi prazno da zadržiš staru)' : ''} />
                </F>
              </div>
            )}
          </>
        )}
        <F label="Interval osvežavanja (sekunde)">
          <input className="input" type="number" min={10} value={form.pollIntervalSec}
            onChange={e => set('pollIntervalSec', parseInt(e.target.value) || 60)} />
        </F>
      </div>

      <div>
        <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
          <input type="checkbox" checked={form.emailAlerts} onChange={e => set('emailAlerts', e.target.checked)} />
          Mejl za upozorenja (greške na portovima)
        </label>
        <p className="text-xs text-gray-500 mt-1 ml-6">
          Upozorenja se u aplikaciji prikazuju uvek. Mejl za offline i oporavak ide po podešavanjima tenanta.
        </p>
      </div>

      <button type="button" className="text-xs text-blue-400 hover:underline"
        onClick={() => setShowAdvanced(v => !v)}>
        {showAdvanced ? 'Sakrij' : 'Prikaži'} napredna retention podešavanja
      </button>
      {showAdvanced && (
        <div className="grid grid-cols-3 gap-3 border border-gray-800 rounded-lg p-3">
          <F label="Raw retention (h)"><input className="input" type="number" value={form.rawRetentionHours}
            onChange={e => set('rawRetentionHours', parseInt(e.target.value) || 72)} /></F>
          <F label="Rollup bucket (min)"><input className="input" type="number" value={form.rollupBucketMinutes}
            onChange={e => set('rollupBucketMinutes', parseInt(e.target.value) || 60)} /></F>
          <F label="Rollup retention (dana)"><input className="input" type="number" value={form.rollupRetentionDays}
            onChange={e => set('rollupRetentionDays', parseInt(e.target.value) || 90)} /></F>
        </div>
      )}

      </div>
      </div>

      <div className="flex justify-end gap-2 pt-2">
        <button className="btn btn-secondary" onClick={onClose}>Otkaži</button>
        <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : (isEdit ? 'Sačuvaj izmene' : 'Dodaj uređaj')}
        </button>
      </div>
    </div>
  );
}, () => true);

// sm_link_speed: ifSpeed/ifHighSpeed (bps) -> "1G", "100M", "2.5G"
function formatLinkSpeed(bps) {
  if (!bps || bps <= 0) return null;
  const fmt = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  if (bps >= 1e9) return `${fmt(bps / 1e9)}G`;
  if (bps >= 1e6) return `${fmt(bps / 1e6)}M`;
  return `${fmt(bps / 1e3)}k`;
}

function InterfaceRow({ iface }) {
  const linkSpeed = iface.oper_status === 'up' ? formatLinkSpeed(iface.if_speed_bps) : null;
  return (
    <div className={`flex items-center justify-between py-2 px-3 border-b border-gray-800/30 last:border-b-0 ${
      iface.warning === 'errors' ? 'bg-red-950/30' : iface.warning === 'discards' ? 'bg-yellow-950/30' : ''}`}>
      <div>
        <div className="text-sm font-medium">{iface.if_name} <span className="text-gray-500 text-xs">#{iface.if_index}</span>{linkSpeed && <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-gray-800 text-gray-400 align-middle" title="Brzina linka">{linkSpeed}</span>}
          {/* NW_WARN_V1: upozorenje porta (greske u 2 od 3 walka / discardi >= 100/min u 15 min) */}
          {iface.warning === 'errors' && <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-red-900/60 text-red-300 align-middle" title="Greške u bar 2 od poslednja 3 merenja (15 min)">greške</span>}
          {iface.warning === 'discards' && <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-yellow-900/60 text-yellow-300 align-middle" title="Prosečno ≥ 100 odbačenih paketa/min u poslednjih 15 min">discards</span>}
        </div>
        {iface.if_alias && <div className="text-xs text-gray-500">{iface.if_alias}</div>}
        {iface.mac_address && <div className="text-xs text-gray-600">{iface.mac_address}</div>}
      </div>
      <div className="text-right space-y-1">
        {/* IFACE_UPDOWN_V1: isti bedz kao status uredjaja, ali tekst Up/Down */}
        {iface.oper_status === 'up'   ? <StatusBadge status="online"  label="Up" />
         : iface.oper_status === 'down' ? <StatusBadge status="offline" label="Down" />
         : <StatusBadge status="unknown" />}
        {iface.last_metric_at && (
          <div className="text-xs text-gray-500 flex gap-2 justify-end">
            <span className="flex items-center gap-1"><ArrowDown size={12} />{formatNetSpeed(iface.in_kbps)}</span>
            <span className="flex items-center gap-1"><ArrowUp size={12} />{formatNetSpeed(iface.out_kbps)}</span>
          </div>
        )}
        {/* sm_iface_errs: delta brojaca u poslednjem pollu (in/out) */}
        {iface.last_metric_at && (() => {
          const ie = iface.in_errors || 0, oe = iface.out_errors || 0;
          const id = iface.in_discards || 0, od = iface.out_discards || 0;
          // NW_WARN_WIN: uz poslednji poll i prozor od 15 min (osnova za upozorenje)
          const we = Number(iface.win_errors) || 0, wp = Number(iface.win_err_polls) || 0;
          const wn = Number(iface.win_n) || 0, wd = Number(iface.win_disc_per_min) || 0;
          return (
            <div className="text-[11px] flex gap-3 justify-end">
              <span title="Greške (in/out) u poslednjem pollu; 15 min: ukupno grešaka u poslednja 3 merenja (u koliko merenja ih je bilo)">
                <span className={ie + oe > 0 ? 'text-red-400' : 'text-gray-600'}>err {ie}/{oe}</span>
                {we > 0 && <span className="text-red-400/80"> · 15 min: {we} ({wp}/{wn})</span>}
              </span>
              <span title="Odbačeni paketi (in/out) u poslednjem pollu; 15 min: prosek po minutu">
                <span className={id + od > 0 ? 'text-yellow-500' : 'text-gray-600'}>disc {id}/{od}</span>
                {wd > 0 && <span className="text-yellow-500/80"> · 15 min: {wd}/min</span>}
              </span>
            </div>
          );
        })()}
      </div>
    </div>
  );
}

// NET_GROUPS_V1 / NET_COLS_V3 / COLRESIZE_V1: POCETNE sirine (korisnik ih menja
// rucicom u zaglavlju; pamte se u pregledacu). Iste u svim karticama grupa.
// COLRESIZE_V3: ostatak uzima prazna kolona ispred akcija; 'expand' i akcije su fiksne.
const NET_COL_WIDTHS = {
  expand: 36, name: 260, status: 140, device_type: 140, vendor: 200, uptime: 140,
  interface_count: 95, poll_interval_sec: 85, actions: 140,
};

// EXPAND_V3: detalji otvorenog reda -- memo, da ga ne crta ponovo svaka promena liste
const DeviceDetails = memo(function DeviceDetails({ sysDescr, loading, ifaces }) {
  return (
    <>
      {sysDescr && (
        <div className="text-xs text-gray-500 mb-2 break-words whitespace-pre-line">
          <span className="text-gray-600">sysDescr: </span>{sysDescr}
        </div>
      )}
      {loading ? (
        <div className="py-3"><Spinner size={14} /></div>
      ) : !ifaces?.length ? (
        <div className="text-xs text-gray-500 py-2">Nema interfejsa — uređaj još nije uspešno poll-ovan</div>
      ) : (
        <div className="rounded-lg border border-gray-800 divide-y divide-gray-800/30 overflow-hidden">
          {ifaces.map(i => <InterfaceRow key={i.id} iface={i} />)}
        </div>
      )}
    </>
  );
});

export default function NetworkDevices() {
  const { activeTenant, hasPerm } = useAuthStore();
  const tenantId  = activeTenant?.id;
  const canManage = hasPerm('perm_network_manage');

  const [searchParams, setSearchParams] = useSearchParams();
  const [devices, setDevices] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalTitle, setModalTitle] = useState('Dodaj uređaj');
  const [delConfirm, setDelConfirm] = useState(null);
  const [testing, setTesting] = useState(null);
  const [testResult, setTestResult] = useState({});
  const [expanded, setExpanded] = useState(() => new Set());
  const [ifaceCache, setIfaceCache] = useState({});
  const [ifaceLoading, setIfaceLoading] = useState(null);
  const [webOpening, setWebOpening] = useState(null); // WEBPROXY_V1
  const [webError, setWebError] = useState('');

  const editDeviceRef = React.useRef(null);

  const fetchDevices = useCallback(async () => {
    if (!tenantId) return;
    try {
      const { data } = await api.get(`/tenants/${tenantId}/network-devices`);
      setDevices(data);
    } catch {}
    setLoading(false);
  }, [tenantId]);

  useEffect(() => { fetchDevices(); }, [fetchDevices]);
  useEffect(() => {
    const unsub = ws.on('network_status', (data) => {
      setDevices(prev => prev.map(d => d.id !== data.deviceId ? d : {
        ...d, status: data.status, last_error: data.error || null,
      }));
    });
    return unsub;
  }, []);

  const [closing, closeRow] = useClosing();   // EXPAND_V2
  const toggleExpand = async (device) => {
    const next = new Set(expanded);
    if (next.has(device.id)) {
      if (closing.has(device.id)) return;
      closeRow(device.id, () => setExpanded(prev => { const n = new Set(prev); n.delete(device.id); return n; }));
      return;
    }
    next.add(device.id);
    setExpanded(next);
    if (!ifaceCache[device.id]) {
      setIfaceLoading(device.id);
      try {
        const { data } = await api.get(`/tenants/${tenantId}/network-devices/${device.id}/interfaces`);
        setIfaceCache(prev => ({ ...prev, [device.id]: data.interfaces }));
      } catch {
        setIfaceCache(prev => ({ ...prev, [device.id]: [] }));
      } finally {
        setIfaceLoading(null);
      }
    }
  };

  const openAdd = () => { editDeviceRef.current = null; setModalTitle('Dodaj uređaj'); setModalOpen(true); };
  const openEdit = (d) => { editDeviceRef.current = d; setModalTitle(`Izmeni — ${d.name}`); setModalOpen(true); };
  const handleSaved = () => { setModalOpen(false); fetchDevices(); };

  const handleDelete = async () => {
    if (!delConfirm) return;
    await api.delete(`/tenants/${tenantId}/network-devices/${delConfirm.id}`);
    setDelConfirm(null); fetchDevices();
  };

  // WEBPROXY_V1: web interfejs uredjaja kroz Server Manager -- tab se otvara
  // ODMAH (inace ga browser blokira kao popup), adresa se upisuje kad backend
  // dodeli port
  const handleWeb = async (device) => {
    setWebError('');
    setWebOpening(device.id);
    try {
      await openWebProxy(`/tenants/${tenantId}/network-devices/${device.id}/web`, device.name);
    } catch (e) {
      setWebError(e.message);
    } finally {
      setWebOpening(null);
    }
  };

  const handleTest = async (device) => {
    setTesting(device.id);
    try {
      const { data } = await api.post(`/tenants/${tenantId}/network-devices/${device.id}/test`);
      setTestResult(prev => ({ ...prev, [device.id]: data }));
    } catch {
      setTestResult(prev => ({ ...prev, [device.id]: { status: 'offline' } }));
    } finally {
      setTesting(null);
      fetchDevices();
      if (expanded.has(device.id)) {
        try {
          const { data } = await api.get(`/tenants/${tenantId}/network-devices/${device.id}/interfaces`);
          setIfaceCache(prev => ({ ...prev, [device.id]: data.interfaces }));
        } catch {}
      } else {
        setIfaceCache(prev => {
          const next = { ...prev };
          delete next[device.id];
          return next;
        });
      }
    }
  };

  const knownLocations = React.useMemo(() => {
    const set = new Set(devices.map(d => d.location).filter(Boolean));
    return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, [devices]);

  const q = searchQuery.trim().toLowerCase();
  const statusFilter = searchParams.get('status') || '';
  const filteredDevices = React.useMemo(() => {
    return devices
      .filter(d => !q || [d.name, d.ip_address, d.vendor, d.model, d.location, d.description]
        .filter(Boolean).some(v => String(v).toLowerCase().includes(q)))
      .filter(d => !statusFilter || d.status === statusFilter);
  }, [devices, q, statusFilter]);

  // Grupisi uredjaje po lokaciji (bez lokacije ide u posebnu grupu na kraju),
  // sortirano abecedno unutar svake grupe po imenu.
  const groupedDevices = React.useMemo(() => {
    const groups = {};
    for (const d of filteredDevices) {
      const key = d.location || '__none__';
      (groups[key] ||= []).push(d);
    }
    const locKeys = Object.keys(groups).filter(k => k !== '__none__').sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    const ordered = locKeys.map(k => [k, groups[k]]);
    if (groups.__none__) ordered.push(['Bez lokacije', groups.__none__]);
    for (const [, list] of ordered) list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return ordered;
  }, [filteredDevices]);

  const handleExport = async () => {
    const cols = [
      { label: 'Naziv', get: d => d.name },
      { label: 'IP adresa', get: d => d.ip_address },
      { label: 'Tip', get: d => DEVICE_TYPES.find(t => t.value === d.device_type)?.label || d.device_type },
      { label: 'Uređaj (proizvođač)', get: d => d.vendor },
      { label: 'Model', get: d => d.model },
      { label: 'Lokacija', get: d => d.location },
      { label: 'Status', get: d => d.status },
      { label: 'Broj interfejsa', get: d => d.interface_count },
      { label: 'Interval osvežavanja (s)', get: d => d.poll_interval_sec },
    ];
    await exportToXlsx(`mrezni-uredjaji-${activeTenant?.name || 'export'}`, cols, filteredDevices, 'Mrežni uređaji');
  };

  // COLRESIZE_V1: sirine kolona (ponovo se meri kad se promeni sadrzaj liste ili otvori/zatvori red)
  const colw = useColumnWidths('network-devices', NET_COL_WIDTHS, {
    filler: COL_SPACER, fixed: ['expand', 'actions'], deps: [groupedDevices, expanded, closing],
  });
  const columns = withSpacer(getNetworkDeviceColumns({
    expanded: new Set([...expanded].filter(id => !closing.has(id))),   // strelica se okrece odmah
    toggleExpand,
    testing, handleTest,
    canManage, openEdit, setDelConfirm,
    webOpening, handleWeb: canManage ? handleWeb : undefined,
  }));

  if (loading) return <Spinner />;

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center sticky top-0 z-10 py-2 page-bar">
        <h1 className="text-xl font-semibold">Mrežni uređaji</h1>
        <div className="flex items-center gap-2">
          <Select className="input py-1.5 text-sm w-32 flex-shrink-0 glass" value={statusFilter} onChange={e => setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            if (e.target.value) next.set('status', e.target.value); else next.delete('status');
            return next;
          })}>
            <option value="">Svi statusi</option>
            <option value="online">Online</option>
            <option value="warning">Upozorenje</option>
            <option value="offline">Offline</option>
          </Select>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
            <input className="input pl-8 py-1.5 text-sm w-48 glass" placeholder="Pretraga..."
              value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          {devices.length > 0 && (
            <button className="btn btn-secondary flex-shrink-0 glass" onClick={handleExport} title="Izvezi u CSV">
              <Download size={16} />
            </button>
          )}
          {colw.customized && (
            <button className="btn btn-secondary flex-shrink-0 glass" onClick={colw.reset} title="Vrati podrazumevane širine kolona">
              <Columns3 size={16} />
            </button>
          )}
          {canManage && (
            <button className="btn btn-primary flex-shrink-0 whitespace-nowrap" onClick={openAdd}>
              <Plus size={16} /> Dodaj uređaj
            </button>
          )}
        </div>
      </div>

      {webError && <Alert type="error" message={webError} onClose={() => setWebError('')} />}
      {devices.length === 0 ? (
        <Empty icon={Router} title="Nema mrežnih uređaja"
          subtitle="Dodaj ruter, svič ili AP za SNMP monitoring"
          action={canManage && <button className="btn btn-primary" onClick={openAdd}><Plus size={16} /> Dodaj uređaj</button>} />
      ) : filteredDevices.length === 0 ? (
        <Empty icon={Search} title="Nema rezultata" subtitle={q ? `Ništa ne odgovara pretrazi "${searchQuery}"` : 'Nijedan uređaj ne odgovara izabranom filteru'} />
      ) : (
        <div className="space-y-5" ref={colw.rootRef}>   {/* NET_GROUPS_V1: svaka lokacija u svojoj kartici, kao Serveri */}
          {groupedDevices.map(([locName, list]) => {
            const off = list.filter(d => d.status === 'offline').length;
            const warn = list.filter(d => d.status === 'warning').length;
            return (
              <div key={locName}>
                <div className="section-title flex items-center gap-2 mb-2">
                  <span>{locName}</span>
                  <span className="chip">{list.length}</span>
                  {off > 0 && <span className="chip chip-red">{off} offline</span>}
                  {warn > 0 && <span className="chip chip-yellow">{warn} upoz.</span>}
                </div>
                <div className="card p-0 overflow-hidden"><div className="overflow-x-auto">
                  <table className="w-full text-sm table-fixed" style={{ minWidth: colw.tableMinWidth }}>
                    <colgroup>{columns.map(col => <col key={col.key} style={colw.width(col.key) ? { width: colw.width(col.key) } : undefined} />)}</colgroup>
                    <thead>
                      <tr className="border-b border-gray-800">
                        {columns.map(col => (
                          <th key={col.key} className="relative text-left py-2.5 px-3 text-xs font-medium text-gray-500 uppercase tracking-wider">
                            {col.key !== COL_SPACER && <span data-cw={col.key} className="inline-block w-max">{col.label}</span>}
                            {colw.resizable(col.key) && (
                              <ColumnResizer onStart={e => colw.startResize(col.key, e)} onAutoFit={() => colw.autoFit(col.key)} />
                            )}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                  {list.map(d => {
                const isOpen = expanded.has(d.id);
                return (
                  <React.Fragment key={d.id}>
                    <tr className="border-b border-gray-800/50 cursor-pointer hover:bg-gray-800/50 transition-colors"
                        onClick={() => toggleExpand(d)}>
                      {columns.map(col => (
                        col.key === COL_SPACER ? <td key={col.key} /> :
                        <td key={col.key} className="py-2.5 px-3 text-gray-300">
                          {/* COLRESIZE_V1: w-max -> sadrzaj se ne prelama, meri se kao donja granica kolone */}
                          <div data-cw={col.key} className={col.key === 'actions' ? 'w-max ml-auto' : 'w-max'}>{col.render(d)}</div>
                        </td>
                      ))}
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-gray-800/50 bg-gray-900/40">
                        <td></td>
                        <td colSpan={columns.length - 1} className="px-3">
                         <ExpandPanel closing={closing.has(d.id)} className="py-2">   {/* EXPAND_V3 */}
                           <DeviceDetails sysDescr={d.sys_descr} loading={ifaceLoading === d.id} ifaces={ifaceCache[d.id]} />
                         </ExpandPanel>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
                  })}
                    </tbody>
                  </table>
                </div></div>
              </div>
            );
          })}
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={modalTitle} size="xl">
        <DeviceForm deviceRef={editDeviceRef} tenantId={tenantId} locations={knownLocations} onSave={handleSaved} onClose={() => setModalOpen(false)} />
      </Modal>

      <ConfirmDialog open={!!delConfirm} title="Obriši uređaj"
        message={`Da li si siguran da želiš da obrišeš "${delConfirm?.name}"?`}
        onConfirm={handleDelete} onCancel={() => setDelConfirm(null)} danger />
    </div>
  );
}
