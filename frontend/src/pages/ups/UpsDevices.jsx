// src/pages/ups/UpsDevices.jsx
// UPS uredjaji -- sopstvena kategorija (odluka 9.11.2026), prva faza NUT izvor.
// Obrazac preslikan iz NetworkDevices.jsx.
import React, { useState, useEffect, useCallback, memo } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Plus, BatteryCharging, Search, RefreshCw, Edit, Trash2, // UPS_EDIT_ICON: ista ikona kao serveri/mrezni
  ChevronDown, ChevronRight, PlugZap,
} from 'lucide-react';
import api from '../../services/api';
import ws from '../../services/ws';
import useAuthStore from '../../store/authStore';
import { Modal, ConfirmDialog, Alert, Spinner, Empty, MeterBar, Select, useClosing, ExpandPanel,
  useColumnWidths, ResizeTh, ColumnsResetButton, COL_SPACER } from '../../components/ui';
import { useTranslation } from 'react-i18next';   // I18N_V1
import msgT from '../../utils/msgText';   // I18N_V1

// I18N_V1: label je kljuc prevoda (ups.status.*)
export const UPS_STATUS = {
  online:      { cls: 'badge-green',  label: 'ups.status.online' },
  on_battery:  { cls: 'badge-orange', label: 'ups.status.on_battery' },
  low_battery: { cls: 'badge-red',    label: 'ups.status.low_battery' },
  warning:     { cls: 'badge-yellow', label: 'ups.status.warning' },
  offline:     { cls: 'badge-red',    label: 'ups.status.offline' },
  unknown:     { cls: 'badge-gray',   label: 'ups.status.unknown' },
};

export function UpsStatusBadge({ status }) {
  const { t } = useTranslation();
  const { cls, label: key } = UPS_STATUS[status] || UPS_STATUS.unknown;
  const label = t(key);
  return (
    <span className={cls}>
      <span className={`w-1.5 h-1.5 rounded-full bg-current inline-block mr-1 badge-dot ${['offline', 'low_battery'].includes(status) ? 'badge-dot-blink' : ''}`} />
      {label}
    </span>
  );
}

function F({ label, children }) {
  return <div><label className="label">{label}</label>{children}</div>;
}

const num = v => (v === null || v === undefined || v === '') ? null : Number(v);
const fmt = (v, unit, digits = 0) => {
  const n = num(v);
  return n === null || Number.isNaN(n) ? '—' : `${n.toFixed(digits)}${unit}`;
};
function fmtRuntime(sec) {
  const n = num(sec);
  if (n === null) return '—';
  const m = Math.round(n / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}min` : `${m} min`;
}

// MeterBar (isti gradijent), ali OBRNUTE boje: kod baterije je visoka vrednost
// dobra, niska losa (GREEN_V1)
function BatteryBar({ value }) {
  return <MeterBar value={Math.max(0, value || 0)} status={value < 20 ? 'bad' : value < 50 ? 'warn' : 'ok'} />;
}

const SOURCE_DEFAULTS = {
  nut:       { port: 3493,  deviceName: 'ups' },
  viewpower: { port: 15178, deviceName: '' },
  snmp:      { port: 161,   deviceName: 'snmp' },  // UPS_SNMP_SOURCE: deviceName se ne koristi
};
export const UPS_SOURCE_LABEL = { nut: 'NUT', viewpower: 'ViewPower', snmp: 'SNMP' };

const UpsForm = memo(function UpsForm({ upsRef, tenantId, onSave, onClose }) {
  const ups = upsRef.current;
  const isEdit = !!ups?.id;
  const { t } = useTranslation();   // I18N_V1

  const [form, setForm] = useState(() => ({
    name: '', description: '', location: '', source: 'nut', host: '', port: 3493, deviceName: 'ups',
    username: '', password: '',
    snmpVersion: 'v2c', community: '',
    v3Username: '', v3SecurityLevel: 'authPriv', v3AuthProtocol: 'SHA', v3AuthPassword: '',
    v3PrivProtocol: 'AES', v3PrivPassword: '',
    pollIntervalSec: 15, rawRetentionHours: 72, rollupBucketMinutes: 5, rollupRetentionDays: 90,
    ...(isEdit ? {
      name: ups.name, description: ups.description || '', location: ups.location || '',
      source: ups.source || 'nut', host: ups.host, port: ups.port, deviceName: ups.device_name,
      username: ups.username || '',
      snmpVersion: ups.snmp_version || 'v2c',
      v3Username: ups.v3_username || '', v3SecurityLevel: ups.v3_security_level || 'authPriv',
      v3AuthProtocol: ups.v3_auth_protocol || 'SHA', v3PrivProtocol: ups.v3_priv_protocol || 'AES',
      pollIntervalSec: ups.poll_interval_sec,
      rawRetentionHours: ups.raw_retention_hours ?? 72,
      rollupBucketMinutes: ups.rollup_bucket_minutes ?? 5,
      rollupRetentionDays: ups.rollup_retention_days ?? 90,
    } : {}),
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [testing, setTesting] = useState(false);
  const [testRes, setTestRes] = useState(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoverMsg, setDiscoverMsg] = useState(null);
  const [discoverList, setDiscoverList] = useState([]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const isVP = form.source === 'viewpower';
  const isSNMP = form.source === 'snmp';
  // tajne: prazno = zadrzi staru (backend COALESCE), zato se ne salju prazne
  const secrets = () => ({
    password: form.password || undefined, community: form.community || undefined,
    v3AuthPassword: form.v3AuthPassword || undefined, v3PrivPassword: form.v3PrivPassword || undefined,
  });
  // Promena izvora menja default-e SAMO ako korisnik nije sam uneo drugu vrednost
  const changeSource = (src) => {
    setTestRes(null);
    setDiscoverMsg(null);
    setDiscoverList([]);
    setForm(f => {
      const prev = SOURCE_DEFAULTS[f.source] || SOURCE_DEFAULTS.nut;
      const next = SOURCE_DEFAULTS[src];
      return {
        ...f, source: src,
        port: f.port === prev.port ? next.port : f.port,
        deviceName: f.deviceName === prev.deviceName ? next.deviceName : f.deviceName,
      };
    });
  };

  const handleDiscover = async () => {
    if (!form.host) { setDiscoverMsg({ error: true, text: t('ups.form.hostFirst') }); return; }
    setDiscovering(true); setDiscoverMsg(null); setDiscoverList([]);
    try {
      const { data } = await api.post(`/tenants/${tenantId}/ups/discover`,
        { source: form.source, host: form.host, port: form.port });
      const devs = data.devices || [];
      const label = d => [d.deviceName, d.serial && `S/N ${d.serial}`, d.workMode].filter(Boolean).join(' · ');
      const ver = data.version ? ` · ${data.version}` : '';
      setDiscoverList(devs);
      if (devs.length === 1) {
        set('deviceName', devs[0].deviceName);
        setDiscoverMsg(devs[0].existing
          ? { warn: true, text: t('ups.form.foundExisting', { label: label(devs[0]), ver, name: devs[0].existing }) }
          : { text: t('ups.form.found', { label: label(devs[0]), ver }) });
      } else {
        const free = devs.find(d => !d.existing);
        if (free) set('deviceName', free.deviceName);
        setDiscoverMsg({ text: t('ups.form.foundMany', { count: devs.length, ver }) });
      }
    } catch (err) {
      setDiscoverMsg({ error: true, text: err.response?.data?.detail || t('ups.form.discoverFail') });
    } finally {
      setDiscovering(false);
    }
  };

  const handleTest = async () => {
    if (!form.host) { setTestRes({ error: t('ups.form.enterHost') }); return; }
    setTesting(true); setTestRes(null);
    try {
      const { data } = await api.post(`/tenants/${tenantId}/ups/test-connection`, {
        source: form.source, host: form.host, port: form.port, deviceName: form.deviceName,
        username: form.username || undefined,
        snmpVersion: form.snmpVersion, v3Username: form.v3Username, v3SecurityLevel: form.v3SecurityLevel,
        v3AuthProtocol: form.v3AuthProtocol, v3PrivProtocol: form.v3PrivProtocol,
        upsId: isEdit ? ups.id : undefined,
        ...secrets(),
      });
      setTestRes(data);
    } catch (err) {
      setTestRes({ error: err.response?.data?.detail || t('ups.form.connFail') });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!form.name || !form.host || !form.deviceName) {
      setError(isVP ? t('ups.form.reqVp') : isSNMP ? t('ups.form.reqSnmp') : t('ups.form.reqNut'));
      return;
    }
    setSaving(true); setError('');
    try {
      const payload = { ...form, ...secrets() };
      if (isEdit) await api.put(`/tenants/${tenantId}/ups/${ups.id}`, payload);
      else        await api.post(`/tenants/${tenantId}/ups`, payload);
      onSave();
    } catch (err) {
      const d = err.response?.data?.detail;
      setError(typeof d === 'string' ? d : t('ups.form.saveError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {error && <Alert type="error" message={error} />}
      {/* WIDE_FORMS_UPS: levo osnovno + interval/retention, desno izvor i konekcija */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
      <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <F label={t('ups.form.name')}>
          <input className="input" value={form.name} onChange={e => set('name', e.target.value)} placeholder={t('ups.form.namePh')} />
        </F>
        <F label={t('ups.form.location')}>
          <input className="input" value={form.location} onChange={e => set('location', e.target.value)} />
        </F>
      </div>
      <F label={t('ups.form.description')}>
        <input className="input" value={form.description} onChange={e => set('description', e.target.value)} />
      </F>
      <F label={t('ups.form.pollInterval')}>
        <input className="input" type="number" min={10} value={form.pollIntervalSec}
          onChange={e => set('pollIntervalSec', parseInt(e.target.value) || 15)} />
      </F>

      <button type="button" className="text-xs text-blue-400 hover:underline"
        onClick={() => setShowAdvanced(v => !v)}>
        {showAdvanced ? t('ups.form.hideAdvanced') : t('ups.form.showAdvanced')}
      </button>
      {showAdvanced && (
        <div className="grid grid-cols-3 gap-3 border border-gray-800 rounded-lg p-3">
          <F label="Raw retention (h)"><input className="input" type="number" value={form.rawRetentionHours}
            onChange={e => set('rawRetentionHours', parseInt(e.target.value) || 72)} /></F>
          <F label="Rollup bucket (min)"><input className="input" type="number" value={form.rollupBucketMinutes}
            onChange={e => set('rollupBucketMinutes', parseInt(e.target.value) || 5)} /></F>
          <F label={t('ups.form.rollupDays')}><input className="input" type="number" value={form.rollupRetentionDays}
            onChange={e => set('rollupRetentionDays', parseInt(e.target.value) || 90)} /></F>
        </div>
      )}

      </div>
      <div className="space-y-4">
      <F label={t('ups.form.source')}>
        <Select className="input" value={form.source} onChange={e => changeSource(e.target.value)}>
          <option value="nut">{t('ups.form.srcNut')}</option>
          <option value="viewpower">{t('ups.form.srcVp')}</option>
          <option value="snmp">{t('ups.form.srcSnmp')}</option>
        </Select>
      </F>
      <div className="grid grid-cols-3 gap-3">
        <div className="col-span-2">
          <F label={isVP ? t('ups.form.hostVp') : isSNMP ? t('ups.form.hostSnmp') : t('ups.form.hostNut')}>
            <input className="input" value={form.host} onChange={e => set('host', e.target.value)} placeholder="192.168.1.10" />
          </F>
        </div>
        <F label={t('common.port')}>
          <input className="input" type="number" value={form.port}
            onChange={e => set('port', parseInt(e.target.value) || SOURCE_DEFAULTS[form.source].port)} />
        </F>
      </div>
      {isSNMP ? (
        <div className="space-y-3">
          <F label={t('ups.form.snmpVersion')}>
            <Select className="input" value={form.snmpVersion} onChange={e => set('snmpVersion', e.target.value)}>
              <option value="v2c">v2c</option>
              <option value="v3">v3</option>
            </Select>
          </F>
          {form.snmpVersion === 'v2c' && (
            <F label="Community string">
              <input className="input" type="password" value={form.community} onChange={e => set('community', e.target.value)}
                placeholder={isEdit && ups.has_community ? t('common.keepPasswordF') : 'public'} />
            </F>
          )}
          {form.snmpVersion === 'v3' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <F label={t('common.user')}><input className="input" value={form.v3Username} onChange={e => set('v3Username', e.target.value)} /></F>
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
                  <F label={t('ups.form.authProtocol')}>
                    <Select className="input" value={form.v3AuthProtocol} onChange={e => set('v3AuthProtocol', e.target.value)}>
                      <option value="SHA">SHA</option><option value="MD5">MD5</option>
                      <option value="SHA256">SHA256</option><option value="SHA384">SHA384</option><option value="SHA512">SHA512</option>
                    </Select>
                  </F>
                  <F label={t('ups.form.authPassword')}>
                    <input className="input" type="password" value={form.v3AuthPassword} onChange={e => set('v3AuthPassword', e.target.value)}
                      placeholder={isEdit ? t('common.keepPasswordF') : ''} />
                  </F>
                </div>
              )}
              {form.v3SecurityLevel === 'authPriv' && (
                <div className="grid grid-cols-2 gap-3">
                  <F label={t('ups.form.privProtocol')}>
                    <Select className="input" value={form.v3PrivProtocol} onChange={e => set('v3PrivProtocol', e.target.value)}>
                      <option value="AES">AES128</option><option value="AES192">AES192</option>
                      <option value="AES256">AES256</option><option value="DES">DES</option><option value="3DES">3DES</option>
                    </Select>
                  </F>
                  <F label={t('ups.form.privPassword')}>
                    <input className="input" type="password" value={form.v3PrivPassword} onChange={e => set('v3PrivPassword', e.target.value)}
                      placeholder={isEdit ? t('common.keepPasswordF') : ''} />
                  </F>
                </div>
              )}
            </>
          )}
          <p className="text-xs text-gray-500">{t('ups.form.snmpHint')}</p>
        </div>
      ) : isVP ? (
        <F label={t('ups.form.portName')}>
          <div className="flex gap-2">
            <input className="input flex-1" value={form.deviceName} onChange={e => set('deviceName', e.target.value)}
              placeholder={t('ups.form.portNamePh')} />
            <button type="button" className="btn btn-secondary whitespace-nowrap" onClick={handleDiscover} disabled={discovering}>
              {discovering ? <Spinner size={14} /> : <Search size={16} />} {t('ups.form.find')}
            </button>
          </div>
          {discoverMsg && (
            <p className={`text-xs mt-1 ${discoverMsg.error ? 'text-red-400' : discoverMsg.warn ? 'text-yellow-400' : 'text-gray-400'}`}>{discoverMsg.text}</p>
          )}
          {discoverList.length > 1 && (
            <Select className="input mt-2" value={form.deviceName} onChange={e => set('deviceName', e.target.value)}>
              {discoverList.map(d => (
                <option key={d.deviceName} value={d.deviceName}>
                  {[d.deviceName, d.serial && `S/N ${d.serial}`, d.workMode].filter(Boolean).join(' · ')}
                  {d.existing ? t('ups.form.alreadyAdded', { name: d.existing }) : ''}
                </option>
              ))}
            </Select>
          )}
        </F>
      ) : (
        <div className="grid grid-cols-3 gap-3">
          <F label={t('ups.form.upsName')}>
            <input className="input" value={form.deviceName} onChange={e => set('deviceName', e.target.value)} />
          </F>
          <F label={t('ups.form.userOpt')}>
            <input className="input" value={form.username} onChange={e => set('username', e.target.value)} />
          </F>
          <F label={t('ups.form.passOpt')}>
            <input className="input" type="password" value={form.password} onChange={e => set('password', e.target.value)}
              placeholder={isEdit && ups.has_password ? t('ups.form.passKeep') : ''} />
          </F>
        </div>
      )}

      <div className="flex items-center gap-3 flex-wrap">
        <button type="button" className="btn btn-secondary" onClick={handleTest} disabled={testing}>
          {testing ? <Spinner size={14} /> : <PlugZap size={16} />} {t('ups.form.testConn')}
        </button>
        {testRes && (testRes.error ? (
          <span className="text-xs text-red-400">{testRes.error}</span>
        ) : (
          <span className="text-xs text-gray-300 flex items-center gap-2 flex-wrap">
            <UpsStatusBadge status={testRes.status} />
            {[testRes.manufacturer, testRes.model].filter(Boolean).join(' ')}
            {testRes.profile && <span className="text-gray-500">{t('ups.form.profile', { p: testRes.profile === 'mikrotik' ? 'MikroTik' : 'RFC 1628' })}</span>}
            <span className="text-gray-500">{t('ups.form.vars', { count: testRes.varCount })}</span>
            {testRes.reason && <span className="text-yellow-400">· {msgT(testRes.reason)}</span>}
          </span>
        ))}
      </div>

      </div>
      </div>

      <div className="flex justify-end gap-2 pt-2">
        <button className="btn btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : (isEdit ? t('common.saveChanges') : t('ups.add'))}
        </button>
      </div>
    </div>
  );
}, () => true);

// COLRESIZE_V2/V3: podrazumevane sirine; ostatak uzima prazna kolona ispred akcija
const UPS_COL_ORDER = ['expand', 'name', 'source', 'status', 'load', 'battery', 'bvolt', 'runtime', 'io', 'temp', 'model', COL_SPACER, 'actions'];
const UPS_COL_WIDTHS = { expand: 28, name: 340, source: 150, status: 160, load: 120, battery: 120,
  bvolt: 85, runtime: 110, io: 120, temp: 65, model: 220, actions: 100 };

// EXPAND_V3: memo -- osvezavanje liste ne crta ponovo otvorene detalje
const UpsDetails = memo(function UpsDetails({ tenantId, upsId }) {
  const { t } = useTranslation();   // I18N_V1
  const [data, setData] = useState(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    api.get(`/tenants/${tenantId}/ups/${upsId}`).then(r => setData(r.data)).catch(() => setErr(true));
  }, [tenantId, upsId]);
  if (err) return <div className="text-xs text-red-400 py-2">{t('ups.detailsError')}</div>;
  if (!data) return <div className="py-3"><Spinner size={14} /></div>;
  let vars = {};
  try { vars = data.raw_vars_json ? JSON.parse(data.raw_vars_json) : {}; } catch {}
  const keys = Object.keys(vars).sort();
  return (
    <div className="space-y-3">   {/* prstenovi uklonjeni (8.12.2026) -- iste vrednosti su vec u redu tabele */}
      {data.last_error && <div className="text-xs text-yellow-400">{t('ups.lastMessage', { msg: msgT(data.last_error) })}</div>}
      {keys.length === 0 ? (
        <div className="text-xs text-gray-500 py-2">{t('ups.noData')}</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-x-6 gap-y-0.5 font-mono text-xs">
          {keys.map(k => (
            <div key={k} className="flex justify-between gap-3 border-b border-gray-800/30 py-0.5">
              <span className="text-gray-500 truncate">{k}</span>
              <span className="text-gray-300 text-right">{vars[k]}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

export default function UpsDevices() {
  const { activeTenant, hasPerm } = useAuthStore();
  const tenantId = activeTenant?.id;
  const canManage = hasPerm('perm_ups_manage');
  const { t } = useTranslation();   // I18N_V1
  const [searchParams, setSearchParams] = useSearchParams();

  const [items, setItems] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editName, setEditName] = useState(null);   // I18N_V1: null = dodavanje
  const [delConfirm, setDelConfirm] = useState(null);
  const [testing, setTesting] = useState(null);
  const [openingEdit, setOpeningEdit] = useState(null);
  const [expanded, setExpanded] = useState(null);
  const [closing, closeRow] = useClosing();   // EXPAND_V2
  const upsRef = React.useRef(null);

  const fetchItems = useCallback(async () => {
    if (!tenantId) return;
    try {
      const { data } = await api.get(`/tenants/${tenantId}/ups`);
      setItems(data);
    } catch {}
    setLoading(false);
  }, [tenantId]);

  useEffect(() => { fetchItems(); }, [fetchItems]);
  useEffect(() => {
    const t = setInterval(fetchItems, 60000);  // metrike se osvezavaju na 60s
    return () => clearInterval(t);
  }, [fetchItems]);
  useEffect(() => {
    const unsub = ws.on('ups_status', (data) => {
      setItems(prev => prev.map(u => u.id !== data.upsId ? u : {
        ...u, status: data.status, last_error: data.error || null,
      }));
    });
    return unsub;
  }, []);

  const openAdd = () => { upsRef.current = null; setEditName(null); setModalOpen(true); };
  const openEdit = async (u) => {
    setOpeningEdit(u.id);
    try {
      const { data } = await api.get(`/tenants/${tenantId}/ups/${u.id}`);
      upsRef.current = data;
      setEditName(u.name);
      setModalOpen(true);
    } catch {} finally { setOpeningEdit(null); }
  };
  const handleSaved = () => { setModalOpen(false); fetchItems(); };

  const handleDelete = async () => {
    if (!delConfirm) return;
    await api.delete(`/tenants/${tenantId}/ups/${delConfirm.id}`);
    setDelConfirm(null); fetchItems();
  };

  const handleTest = async (u) => {
    setTesting(u.id);
    try { await api.post(`/tenants/${tenantId}/ups/${u.id}/test`); } catch {}
    finally { setTesting(null); fetchItems(); }
  };

  const q = searchQuery.trim().toLowerCase();
  const statusFilter = searchParams.get('status') || '';
  const filtered = React.useMemo(() => items
    .filter(u => !q || [u.name, u.host, u.location, u.description, u.manufacturer, u.model]
      .filter(Boolean).some(v => String(v).toLowerCase().includes(q)))
    .filter(u => !statusFilter || u.status === statusFilter),
  [items, q, statusFilter]);

  // COLRESIZE_V2/V3: rucno podesavanje kolona
  const colw = useColumnWidths('ups', UPS_COL_WIDTHS, { filler: COL_SPACER, fixed: ['expand', 'actions'], deps: [filtered, expanded, closing] });
  if (loading) return <Spinner />;

  const COLS = 13;   // + prazna kolona (COLRESIZE_V3)

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center sticky top-0 z-10 py-2 page-bar">
        <h1 className="text-xl font-semibold">UPS</h1>
        <div className="flex items-center gap-2">
          <Select className="input py-1.5 text-sm w-40 flex-shrink-0 glass" value={statusFilter} onChange={e => setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            if (e.target.value) next.set('status', e.target.value); else next.delete('status');
            return next;
          })}>
            <option value="">{t('common.allStatuses')}</option>
            {Object.entries(UPS_STATUS).map(([k, v]) => <option key={k} value={k}>{t(v.label)}</option>)}
          </Select>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
            <input className="input pl-8 py-1.5 text-sm w-48 glass" placeholder={t('common.search')}
              value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          <ColumnsResetButton colw={colw} />
          {canManage && (
            <button className="btn btn-primary flex-shrink-0 whitespace-nowrap" onClick={openAdd}>
              <Plus size={16} /> {t('ups.add')}
            </button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <Empty icon={BatteryCharging} title={t('ups.emptyTitle')}
          subtitle={t('ups.emptySubtitle')}
          action={canManage && <button className="btn btn-primary" onClick={openAdd}><Plus size={16} /> {t('ups.add')}</button>} />
      ) : filtered.length === 0 ? (
        <Empty icon={Search} title={t('common.noResults')} subtitle={q ? t('servers.noMatchSearch', { q: searchQuery }) : t('ups.noMatchFilter')} />
      ) : (
        <div className="card p-0 overflow-hidden"><div className="overflow-x-auto" ref={colw.rootRef}>   {/* LISTS_CARD_V1 */}
          <table className="w-full text-sm table-fixed" style={{ minWidth: colw.tableMinWidth }}>
            <colgroup>
              {UPS_COL_ORDER.map(k => <col key={k} style={{ width: colw.width(k) }} />)}
            </colgroup>
            <thead>
              <tr className="border-b border-gray-800">
                <ResizeTh colw={colw} k="expand" /><ResizeTh colw={colw} k="name">{t('ups.col.name')}</ResizeTh><ResizeTh colw={colw} k="source">{t('ups.col.source')}</ResizeTh><ResizeTh colw={colw} k="status">{t('ups.col.status')}</ResizeTh><ResizeTh colw={colw} k="load">{t('ups.col.load')}</ResizeTh>
                <ResizeTh colw={colw} k="battery">{t('ups.col.battery')}</ResizeTh><ResizeTh colw={colw} k="bvolt">{t('ups.col.bvolt')}</ResizeTh><ResizeTh colw={colw} k="runtime"><span title={t('ups.col.runtimeTitle')}>{t('ups.col.runtime')}</span></ResizeTh><ResizeTh colw={colw} k="io">{t('ups.col.io')}</ResizeTh><ResizeTh colw={colw} k="temp">{t('ups.col.temp')}</ResizeTh><ResizeTh colw={colw} k="model">{t('ups.col.model')}</ResizeTh><th /><ResizeTh colw={colw} k="actions" />
              </tr>
            </thead>
            <tbody>
              {filtered.map(u => {
                const isOpen = expanded === u.id;
                const isClosing = closing.has(u.id);
                const toggleRow = () => isOpen
                  ? (!isClosing && closeRow(u.id, () => setExpanded(e => (e === u.id ? null : e))))
                  : setExpanded(u.id);
                const load = num(u.load_percent);
                return (
                  <React.Fragment key={u.id}>
                    <tr className="border-b border-gray-800/50 cursor-pointer hover:bg-gray-800/50 transition-colors"
                        onClick={toggleRow}>
                      <td className="py-2.5 pl-3 text-gray-500 w-6">
                        {isOpen && !isClosing ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="text-gray-200 font-medium truncate" title={u.name}><span data-cw="name" className="inline-block w-max">{u.name}</span></div>
                        {(u.location || u.description) && (
                          <div className="text-xs text-gray-500 truncate" title={[u.location, u.description].filter(Boolean).join(' · ')}>{[u.location, u.description].filter(Boolean).join(' · ')}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-gray-400 text-xs"><div data-cw="source" className="w-max">
                        <div className="truncate" title={`${u.host}:${u.port}`}>{u.host}:{u.port}</div>
                        <div className="text-gray-600 truncate" title={u.device_name}>{u.source === 'snmp'
                          ? `SNMP · ${u.snmp_version || 'v2c'}`
                          : `${UPS_SOURCE_LABEL[u.source] || 'NUT'} · ${u.device_name}`}</div>
                      </div></td>
                      <td className="py-2.5 px-3">
                        <div data-cw="status" className="flex items-center gap-1.5 w-max">
                          <UpsStatusBadge status={u.status} />
                          {u.replace_battery && <span className="badge-orange">{t('ups.replaceBattery')}</span>}
                        </div>
                        {u.status !== 'online' && u.last_error && (
                          <div className="text-xs text-gray-500 mt-0.5 truncate" title={msgT(u.last_error)}>{msgT(u.last_error)}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {load === null ? <span className="text-gray-600">—</span> : (
                          <div data-cw-fill="load" className="min-w-[96px]">   {/* COLRESIZE_V4: siri se sa kolonom */}
                            <div className="flex justify-between text-xs text-gray-500 mb-1"><span></span><span>{Math.round(load)}%</span></div>
                            <MeterBar value={load} />
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {num(u.battery_charge) === null ? <span className="text-gray-600">—</span> : (
                          <div data-cw-fill="battery" className="min-w-[96px]">
                            <div className="flex justify-between text-xs text-gray-500 mb-1"><span></span><span>{Math.round(num(u.battery_charge))}%</span></div>
                            <BatteryBar value={num(u.battery_charge)} />
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-gray-300 whitespace-nowrap"><div data-cw="bvolt" className="w-max">{fmt(u.battery_voltage, ' V', num(u.battery_voltage) !== null && num(u.battery_voltage) < 10 ? 2 : 1)}</div></td>
                      <td className="py-2.5 px-3 text-gray-300"><div data-cw="runtime" className="w-max">{fmtRuntime(u.battery_runtime_sec)}</div></td>
                      <td className="py-2.5 px-3 text-gray-300 whitespace-nowrap"><div data-cw="io" className="w-max">
                        {fmt(u.input_voltage, '')} / {fmt(u.output_voltage, ' V')}
                      </div></td>
                      <td className="py-2.5 px-3 text-gray-300"><div data-cw="temp" className="w-max">{fmt(u.temperature, '°C', 1)}</div></td>
                      <td className="py-2.5 px-3 text-xs text-gray-400 truncate" title={[u.manufacturer, u.model].filter(Boolean).join(' ')}>
                        {[u.manufacturer, u.model].filter(Boolean).join(' ') || '—'}
                      </td>
                      <td />
                      <td className="py-2.5 px-3" onClick={e => e.stopPropagation()}>
                        <div data-cw="actions" className="flex items-center gap-1 w-max ml-auto">
                          <button className="btn-ghost p-1.5" title={t('ups.pollNow')} onClick={() => handleTest(u)} disabled={testing === u.id}>
                            {testing === u.id ? <Spinner size={14} /> : <RefreshCw size={14} />}
                          </button>
                          {canManage && (
                            <>
                              <button className="btn-ghost p-1.5" title={t('common.edit')} onClick={() => openEdit(u)} disabled={openingEdit === u.id}>
                                {openingEdit === u.id ? <Spinner size={14} /> : <Edit size={14} />}
                              </button>
                              <button className="btn-ghost p-1.5 text-red-400" title={t('common.delete')} onClick={() => setDelConfirm(u)}>
                                <Trash2 size={14} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-gray-800/50 bg-gray-900/40">
                        <td></td>
                        <td colSpan={COLS - 1} className="px-3">
                          <ExpandPanel closing={isClosing} className="py-3"><UpsDetails tenantId={tenantId} upsId={u.id} /></ExpandPanel>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div></div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editName ? t('ups.editTitle', { name: editName }) : t('ups.add')} size="xl">
        <UpsForm upsRef={upsRef} tenantId={tenantId} onSave={handleSaved} onClose={() => setModalOpen(false)} />
      </Modal>

      <ConfirmDialog open={!!delConfirm} title={t('ups.deleteTitle')}
        message={t('ups.deleteMsg', { name: delConfirm?.name })}
        onConfirm={handleDelete} onCancel={() => setDelConfirm(null)} danger />
    </div>
  );
}
