// src/pages/nas/NasDevices.jsx
// NAS uredjaji -- sopstvena kategorija (NAS_V1, 7.12.2026), prvi izvor TrueNAS
// (REST API kljuc). Obrazac preslikan iz UpsDevices.jsx.
import React, { useState, useEffect, useCallback, memo } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Plus, HardDrive, Search, RefreshCw, Edit, Trash2, ChevronDown, ChevronRight, PlugZap, AlertTriangle,
} from 'lucide-react';
import api from '../../services/api';
import ws from '../../services/ws';
import useAuthStore from '../../store/authStore';
import { Modal, ConfirmDialog, Alert, Spinner, Empty, MeterBar, formatUptime, Select, useClosing, ExpandPanel,
  useColumnWidths, ResizeTh, ColumnsResetButton, COL_SPACER } from '../../components/ui';
import AreaHistory, { CHART_COLORS, RangePicker } from '../../components/charts/AreaHistory';   // NAS_HIST_V1
import { useTranslation } from 'react-i18next';   // I18N_V1
import { dateLocale } from '../../i18n';
import msgT from '../../utils/msgText';   // I18N_V1

// I18N_V1: label je kljuc prevoda (status.*)
export const NAS_STATUS = {
  online:  { cls: 'badge-green',  label: 'status.online' },
  warning: { cls: 'badge-yellow', label: 'status.warning' },
  offline: { cls: 'badge-red',    label: 'status.offline' },
  unknown: { cls: 'badge-gray',   label: 'status.unknown' },
};
export const NAS_SOURCE_LABEL = { truenas: 'TrueNAS Core', synology: 'Synology', qnap: 'QNAP' };
const SOURCE_PORT = { truenas: 443, synology: 161, qnap: 161 };   // NAS_SYNO_V1, NAS_QNAP_V1
const SNMP_SOURCES = new Set(['synology', 'qnap']);

export function NasStatusBadge({ status }) {
  const { t } = useTranslation();
  const { cls, label: key } = NAS_STATUS[status] || NAS_STATUS.unknown;
  const label = t(key);
  return (
    <span className={cls}>
      <span className={`w-1.5 h-1.5 rounded-full bg-current inline-block mr-1 badge-dot ${status === 'offline' ? 'badge-dot-blink' : ''}`} />
      {label}
    </span>
  );
}

const BAD = new Set(['DEGRADED', 'FAULTED', 'OFFLINE', 'UNAVAIL', 'REMOVED']);
const OK_TXT = new Set(['ONLINE', 'NORMAL', 'HOT SPARE', 'INITIALIZED']);
const poolBadge = st => (!st || OK_TXT.has(String(st).toUpperCase())) ? 'badge-green'
  : BAD.has(String(st).toUpperCase()) || /crash|fail/i.test(st) ? 'badge-red' : 'badge-yellow';
// NAS_SYNO_V1: kad izvor sam proceni zdravlje (Synology), boja ide po proceni
const healthBadge = (x) => x.health ? ({ ok: 'badge-green', warning: 'badge-yellow', problem: 'badge-red' }[x.health] || 'badge-gray') : poolBadge(x.status);

function F({ label, hint, children }) {
  return <div><label className="label">{label}</label>{children}{hint && <p className="text-xs text-gray-500 mt-1">{hint}</p>}</div>;
}

// NAS_IEC_V1: binarne jedinice (1024) kao u TrueNAS/Synology/QNAP GUI-ju
function fmtBytes(b) {
  const n = Number(b);
  if (!n) return '—';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const i = Math.max(0, Math.min(u.length - 1, Math.floor(Math.log2(n) / 10)));
  return `${(n / 1024 ** i).toFixed(i >= 3 ? (i >= 4 ? 2 : 1) : 0)} ${u[i]}`;
}
const diskErrors = d => (d.read_errors || 0) + (d.write_errors || 0) + (d.checksum_errors || 0) + (d.bad_sectors || 0);
const diskBad = d => d.health ? d.health !== 'ok' : (d.pool && d.status && d.status !== 'ONLINE');

const NasForm = memo(function NasForm({ nasRef, tenantId, defaults, onSave, onClose }) {
  const nas = nasRef.current;
  const isEdit = !!nas?.id;
  const { t } = useTranslation();   // I18N_V1
  const [form, setForm] = useState(() => ({
    name: '', description: '', location: '', source: 'truenas', host: '', scheme: 'https', port: 443,
    verifyTls: false, apiKey: '', pollIntervalSec: 60, warnPoolPct: '', warnDiskTempC: '', emailAlerts: true,
    rawRetentionHours: 72, rollupBucketMinutes: 60, rollupRetentionDays: 365,
    snmpVersion: 'v2c', community: '', v3Username: '', v3SecurityLevel: 'authPriv', v3AuthProtocol: 'SHA',
    v3AuthPassword: '', v3PrivProtocol: 'AES', v3PrivPassword: '',
    ...(isEdit ? {
      name: nas.name, description: nas.description || '', location: nas.location || '', source: nas.source,
      host: nas.host, scheme: nas.scheme, port: nas.port, verifyTls: nas.verify_tls,
      pollIntervalSec: nas.poll_interval_sec, emailAlerts: nas.email_alerts,
      warnPoolPct: nas.warn_pool_pct ?? '', warnDiskTempC: nas.warn_disk_temp_c ?? '',
      rawRetentionHours: nas.raw_retention_hours, rollupBucketMinutes: nas.rollup_bucket_minutes,
      rollupRetentionDays: nas.rollup_retention_days,
      snmpVersion: nas.snmp_version || 'v2c', v3Username: nas.v3_username || '',
      v3SecurityLevel: nas.v3_security_level || 'authPriv', v3AuthProtocol: nas.v3_auth_protocol || 'SHA',
      v3PrivProtocol: nas.v3_priv_protocol || 'AES',
    } : {}),
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [testing, setTesting] = useState(false);
  const [testRes, setTestRes] = useState(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const isSyno = SNMP_SOURCES.has(form.source);   // NAS_QNAP_V1: SNMP izvori (Synology, QNAP)
  // promena izvora menja port samo ako je ostao podrazumevani
  const setSource = src => { setTestRes(null); setForm(f => ({ ...f, source: src,
    port: f.port === SOURCE_PORT[f.source] ? SOURCE_PORT[src] : f.port })); };
  const secrets = () => ({ apiKey: form.apiKey || undefined, community: form.community || undefined,
    v3AuthPassword: form.v3AuthPassword || undefined, v3PrivPassword: form.v3PrivPassword || undefined });
  const optInt = v => (v === '' || v === null || v === undefined) ? null : parseInt(v);

  const setScheme = s => setForm(f => ({ ...f, scheme: s,
    port: (f.scheme === 'https' && f.port === 443) ? 80 : (f.scheme === 'http' && f.port === 80) ? 443 : f.port }));

  const handleTest = async () => {
    if (!form.host) { setTestRes({ error: t('nas.form.enterHost') }); return; }
    setTesting(true); setTestRes(null);
    try {
      const { data } = await api.post(`/tenants/${tenantId}/nas/test-connection`, {
        source: form.source, host: form.host, scheme: form.scheme, port: form.port, verifyTls: form.verifyTls,
        snmpVersion: form.snmpVersion, v3Username: form.v3Username, v3SecurityLevel: form.v3SecurityLevel,
        v3AuthProtocol: form.v3AuthProtocol, v3PrivProtocol: form.v3PrivProtocol,
        nasId: isEdit ? nas.id : undefined, ...secrets(),
      });
      setTestRes(data);
    } catch (err) {
      setTestRes({ error: err.response?.data?.detail || t('nas.form.connFail') });
    } finally { setTesting(false); }
  };

  const handleSave = async () => {
    if (!form.name || !form.host) { setError(t('nas.form.required')); return; }
    if (!isEdit && !isSyno && !form.apiKey) { setError(t('nas.form.apiKeyRequired')); return; }
    setSaving(true); setError('');
    try {
      const payload = { ...form, ...secrets(),
        warnPoolPct: optInt(form.warnPoolPct), warnDiskTempC: optInt(form.warnDiskTempC) };
      if (isEdit) await api.put(`/tenants/${tenantId}/nas/${nas.id}`, payload);
      else        await api.post(`/tenants/${tenantId}/nas`, payload);
      onSave();
    } catch (err) {
      const d = err.response?.data?.detail;
      setError(typeof d === 'string' ? d : Array.isArray(d) ? d.map(x => x.msg).join(', ') : t('nas.form.saveError'));
    } finally { setSaving(false); }
  };

  return (
    <div className="space-y-4">
      {error && <Alert type="error" message={error} />}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <F label={t('nas.form.name')}><input className="input" value={form.name} onChange={e => set('name', e.target.value)} placeholder={t('nas.form.namePh')} /></F>
            <F label={t('nas.form.location')}><input className="input" value={form.location} onChange={e => set('location', e.target.value)} /></F>
          </div>
          <F label={t('nas.form.description')}><input className="input" value={form.description} onChange={e => set('description', e.target.value)} /></F>
          <div className="grid grid-cols-3 gap-3">
            <F label={t('nas.form.interval')}>
              <input className="input" type="number" min={15} value={form.pollIntervalSec}
                onChange={e => set('pollIntervalSec', parseInt(e.target.value) || 60)} />
            </F>
            <F label={t('nas.form.warnPool')}>
              <input className="input" type="number" min={0} max={100} value={form.warnPoolPct}
                onChange={e => set('warnPoolPct', e.target.value)} placeholder={t('nas.form.global', { v: defaults.warnPoolPct })} />
            </F>
            <F label={t('nas.form.warnTemp')}>
              <input className="input" type="number" min={0} max={100} value={form.warnDiskTempC}
                onChange={e => set('warnDiskTempC', e.target.value)} placeholder={t('nas.form.global', { v: defaults.warnDiskTempC })} />
            </F>
          </div>
          <p className="text-xs text-gray-500 -mt-2">{t('nas.form.thresholdsHint')}</p>
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
              <input type="checkbox" className="accent-brand-500 w-4 h-4" checked={form.emailAlerts}
                onChange={e => set('emailAlerts', e.target.checked)} />
              {t('nas.form.emailAlerts')}
            </label>
            <p className="text-xs text-gray-500 mt-1 ml-6">{t('nas.form.emailAlertsHint')}</p>
          </div>
          <button type="button" className="text-xs text-blue-400 hover:underline" onClick={() => setShowAdvanced(v => !v)}>
            {showAdvanced ? t('nas.form.hideAdvanced') : t('nas.form.showAdvanced')}
          </button>
          {showAdvanced && (
            <div className="grid grid-cols-3 gap-3 border border-gray-800 rounded-lg p-3">
              <F label="Raw retention (h)"><input className="input" type="number" value={form.rawRetentionHours}
                onChange={e => set('rawRetentionHours', parseInt(e.target.value) || 72)} /></F>
              <F label="Rollup bucket (min)"><input className="input" type="number" value={form.rollupBucketMinutes}
                onChange={e => set('rollupBucketMinutes', parseInt(e.target.value) || 60)} /></F>
              <F label={t('nas.form.rollupDays')}><input className="input" type="number" value={form.rollupRetentionDays}
                onChange={e => set('rollupRetentionDays', parseInt(e.target.value) || 365)} /></F>
            </div>
          )}
        </div>

        <div className="space-y-4">
          <F label={t('nas.form.source')}>
            <Select className="input" value={form.source} onChange={e => setSource(e.target.value)}>
              <option value="truenas">TrueNAS Core (REST API)</option>
              <option value="synology">Synology (SNMP)</option>
              <option value="qnap">QNAP (SNMP)</option>
            </Select>
          </F>
          {isSyno ? (
            <>
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <F label={t('nas.form.host')}>
                    <input className="input" value={form.host} onChange={e => set('host', e.target.value)} placeholder="192.168.1.20" />
                  </F>
                </div>
                <F label={t('common.port')}><input className="input" type="number" value={form.port} onChange={e => set('port', parseInt(e.target.value) || 161)} /></F>
              </div>
              <F label={t('nas.form.snmpVersion')}>
                <Select className="input" value={form.snmpVersion} onChange={e => set('snmpVersion', e.target.value)}>
                  <option value="v2c">v2c</option><option value="v3">v3</option>
                </Select>
              </F>
              {form.snmpVersion === 'v2c' && (
                <F label="Community string" hint={form.source === 'qnap' ? 'QTS: Control Panel → Network & File Services → SNMP' : 'DSM: Control Panel → Terminal & SNMP → SNMP'}>
                  <input className="input" type="password" value={form.community} onChange={e => set('community', e.target.value)}
                    placeholder={isEdit && nas.has_community ? t('nas.form.keepM') : 'public'} autoComplete="new-password" />
                </F>
              )}
              {form.snmpVersion === 'v3' && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <F label={t('common.user')}><input className="input" value={form.v3Username} onChange={e => set('v3Username', e.target.value)} /></F>
                    <F label="Security level">
                      <Select className="input" value={form.v3SecurityLevel} onChange={e => set('v3SecurityLevel', e.target.value)}>
                        <option value="noAuthNoPriv">noAuthNoPriv</option><option value="authNoPriv">authNoPriv</option><option value="authPriv">authPriv</option>
                      </Select>
                    </F>
                  </div>
                  {form.v3SecurityLevel !== 'noAuthNoPriv' && (
                    <div className="grid grid-cols-2 gap-3">
                      <F label={t('nas.form.authProtocol')}>
                        <Select className="input" value={form.v3AuthProtocol} onChange={e => set('v3AuthProtocol', e.target.value)}>
                          <option value="SHA">SHA</option><option value="MD5">MD5</option><option value="SHA256">SHA256</option>
                          <option value="SHA384">SHA384</option><option value="SHA512">SHA512</option>
                        </Select>
                      </F>
                      <F label={t('nas.form.authPassword')}>
                        <input className="input" type="password" value={form.v3AuthPassword} onChange={e => set('v3AuthPassword', e.target.value)}
                          placeholder={isEdit ? t('nas.form.keepF') : ''} autoComplete="new-password" />
                      </F>
                    </div>
                  )}
                  {form.v3SecurityLevel === 'authPriv' && (
                    <div className="grid grid-cols-2 gap-3">
                      <F label={t('nas.form.privProtocol')}>
                        <Select className="input" value={form.v3PrivProtocol} onChange={e => set('v3PrivProtocol', e.target.value)}>
                          <option value="AES">AES128</option><option value="AES192">AES192</option><option value="AES256">AES256</option>
                          <option value="DES">DES</option><option value="3DES">3DES</option>
                        </Select>
                      </F>
                      <F label={t('nas.form.privPassword')}>
                        <input className="input" type="password" value={form.v3PrivPassword} onChange={e => set('v3PrivPassword', e.target.value)}
                          placeholder={isEdit ? t('nas.form.keepF') : ''} autoComplete="new-password" />
                      </F>
                    </div>
                  )}
                </>
              )}
            </>
          ) : (<>
          <div className="grid grid-cols-4 gap-3">
            <F label={t('nas.form.scheme')}>
              <Select className="input" value={form.scheme} onChange={e => setScheme(e.target.value)}>
                <option value="https">https</option><option value="http">http</option>
              </Select>
            </F>
            <div className="col-span-2">
              <F label={t('nas.form.host')}>
                <input className="input" value={form.host} onChange={e => set('host', e.target.value)} placeholder="192.168.1.20" />
              </F>
            </div>
            <F label={t('common.port')}>
              <input className="input" type="number" value={form.port} onChange={e => set('port', parseInt(e.target.value) || 443)} />
            </F>
          </div>
          <F label={isEdit ? t('nas.form.apiKey') : t('nas.form.apiKeyReq')}
             hint={t('nas.form.apiKeyHint')}>
            <input className="input" type="password" value={form.apiKey} onChange={e => set('apiKey', e.target.value)}
              placeholder={isEdit && nas.has_api_key ? t('nas.form.keepM') : ''} autoComplete="new-password" />
          </F>
          <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
            <input type="checkbox" className="accent-brand-500 w-4 h-4" checked={form.verifyTls}
              onChange={e => set('verifyTls', e.target.checked)} disabled={form.scheme !== 'https'} />
            {t('nas.form.verifyTls')} <span className="text-xs text-gray-500">{t('nas.form.selfSigned')}</span>
          </label>
          </>)}
          <div className="flex items-center gap-3 flex-wrap">
            <button type="button" className="btn btn-secondary" onClick={handleTest} disabled={testing}>
              {testing ? <Spinner size={14} /> : <PlugZap size={16} />} {t('nas.form.testConn')}
            </button>
            {testRes && (testRes.error ? (
              <span className="text-xs text-red-400">{testRes.error}</span>
            ) : (
              <span className="text-xs text-gray-300 flex items-center gap-2 flex-wrap">
                <span className="badge-green">OK</span>
                {testRes.model && <span>{testRes.model} ·</span>}
                {testRes.version}
                <span className="text-gray-500">· {testRes.hostname}</span>
                <span className="text-gray-500">· {testRes.pools.map(p => `${p.name} (${p.status})`).join(', ') || t('nas.form.noPools')}</span>
                <span className="text-gray-500">{t('nas.form.diskCount', { count: testRes.diskCount })}</span>
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="flex justify-end gap-2 pt-2">
        <button className="btn btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : (isEdit ? t('common.saveChanges') : t('nas.add'))}
        </button>
      </div>
    </div>
  );
}, () => true);

// ── NAS_HIST_V1: istorija (popunjenost, temperature, load) ───────────────────
const HIST_RANGES = [[24, '24 h'], [24 * 7, '7 d'], [24 * 30, '30 d'], [24 * 90, '90 d']];
const MAX_POINTS = 300;

// redovi [{t, ...}] -> najvise MAX_POINTS tacaka; po vremenskom odsecku se uzima
// maksimum (bitan je vrh: najveca popunjenost, najtoplije, najveci load).
// TIME_AXIS_V1: odsecci se racunaju preko CELOG izabranog perioda (range), ne
// samo preko postojecih tacaka; osa X je vremenska (AreaHistory range)
function binRows(rows, keys, [a, b]) {
  if (!rows.length) return [];
  const step = Math.max((b - a) / MAX_POINTS, 1);
  const bins = new Map();
  for (const r of rows) {
    const i = Math.floor((r.t - a) / step);
    const cur = bins.get(i) || { t: r.t };
    for (const k of keys) if (r[k] != null) cur[k] = Math.max(cur[k] ?? -Infinity, r[k]);
    bins.set(i, cur);
  }
  return [...bins.values()];
}

function NasHistory({ tenantId, nasId }) {
  const { t } = useTranslation();   // I18N_V1
  const [hours, setHours] = useState(24);
  const [data, setData] = useState(null);
  const [loaded, setLoaded] = useState(null);   // za koji period su podaci u `data`
  const [err, setErr] = useState(false);
  useEffect(() => {
    let alive = true;
    // NAS_HIST_KEEP_V1: stari grafikoni ostaju dok stizu novi -- da se visina sekcije ne
    // skupi (spinner umesto grafikona) i ne pomeri skrol stranice nagore
    const load = () => api.get(`/tenants/${tenantId}/nas/${nasId}/history`, { params: { hours } })
      .then(r => { if (alive) { setData(r.data); setLoaded({ hours, at: Date.now() }); setErr(false); } })
      .catch(() => alive && setErr(true));
    load();
    const t = setInterval(load, 5 * 60 * 1000);
    return () => { alive = false; clearInterval(t); };
  }, [tenantId, nasId, hours]);

  const charts = React.useMemo(() => {
    if (!data || !loaded) return null;
    const range = [loaded.at - loaded.hours * 3600000, loaded.at];
    const ms = t => new Date(t).getTime(), nb = v => (v == null ? null : Number(v));
    // popunjenost: pivot po vremenu (pool-ovi istog polla upisani su u par ms -> zaokruzi na 5 s)
    const poolNames = [...new Set(data.pools.map(p => p.pool_name))];
    const byT = new Map();
    for (const p of data.pools) {
      const t = Math.round(ms(p.t) / 5000) * 5000;
      const row = byT.get(t) || { t };
      row['p' + poolNames.indexOf(p.pool_name)] = nb(p.cap);
      byT.set(t, row);
    }
    const poolKeys = poolNames.map((_, i) => 'p' + i);
    const sys = data.system.map(r => ({ t: ms(r.t), temp: nb(r.temp), cpu: nb(r.cpu_temp), sys: nb(r.sys_temp), load: nb(r.load1) }));
    const has = k => sys.some(r => r[k] != null);
    return {
      range,
      pools: binRows([...byT.values()].sort((a, b) => a.t - b.t), poolKeys, range),
      poolSeries: poolNames.map((name, i) => ({ key: 'p' + i, label: name, color: CHART_COLORS[i % CHART_COLORS.length] })),
      temps: binRows(sys, ['temp', 'cpu', 'sys'], range),
      tempSeries: [
        has('temp') && { key: 'temp', label: t('nas.hist.hottestDisk'), color: CHART_COLORS[2] },
        has('cpu') && { key: 'cpu', label: 'CPU', color: CHART_COLORS[0], fillOpacity: 0.2 },
        has('sys') && { key: 'sys', label: t('nas.hist.system'), color: CHART_COLORS[1], fillOpacity: 0.15 },
      ].filter(Boolean),
      load: has('load') ? binRows(sys, ['load'], range) : null,
    };
  }, [data, loaded, t]);   // osa prati period ucitanih podataka, ne izabranog

  const pct = v => `${Math.round(v)}%`, deg = v => `${Math.round(v)} °C`;
  const busy = data && loaded?.hours !== hours;
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <p className="text-gray-400 font-medium">{t('nas.hist.title')}</p>
        <RangePicker value={hours} options={HIST_RANGES} onChange={setHours} busy={busy} />
      </div>
      {err ? <div className="text-red-400">{t('nas.hist.loadError')}</div>
        : !charts ? <div className="h-[200px] flex items-center justify-center"><Spinner size={14} /></div>
        : (
        <div className={`grid gap-4 xl:grid-cols-2 transition-opacity ${busy ? 'opacity-60' : ''}`}>
          <div>
            <p className="text-gray-500 mb-1">{t('nas.hist.usage')}</p>
            {charts.pools.length > 1 && charts.poolSeries.length
              ? <AreaHistory data={charts.pools} range={charts.range} series={charts.poolSeries} height={180}
                  yDomain={[0, 100]} yTicks={[0, 25, 50, 75, 100]} yFormat={pct} valueFormat={pct} />
              : <div className="text-gray-600 py-6">{t('monitoring.noDataPeriod')}</div>}
          </div>
          <div>
            <p className="text-gray-500 mb-1">{t('nas.hist.temperature')}</p>
            {charts.temps.length > 1 && charts.tempSeries.length
              ? <AreaHistory data={charts.temps} range={charts.range} series={charts.tempSeries} height={180}
                  yDomain={[0, 'auto']} yFormat={v => `${Math.round(v)}°`} valueFormat={deg} />
              : <div className="text-gray-600 py-6">{t('monitoring.noDataPeriod')}</div>}
          </div>
          {charts.load && charts.load.length > 1 && (
            <div>
              <p className="text-gray-500 mb-1">Load</p>
              <AreaHistory data={charts.load} range={charts.range} height={150} legend={false}
                series={[{ key: 'load', label: 'Load (1 min)', color: CHART_COLORS[3] }]}
                yDomain={[0, 'auto']} yFormat={v => Number(v).toFixed(1)} valueFormat={v => Number(v).toFixed(2)} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// COLRESIZE_V2/V3: podrazumevane sirine; ostatak uzima prazna kolona ispred akcija
const NAS_COL_ORDER = ['expand', 'name', 'source', 'status', 'pools', 'disks', 'load', COL_SPACER, 'actions'];
const NAS_COL_WIDTHS = { expand: 28, name: 300, source: 180, status: 260, pools: 300, disks: 170, load: 130, actions: 100 };

// EXPAND_V3: memo -- ponovo se crta samo kad se promeni bas ovaj NAS
const NasDetails = memo(function NasDetails({ n, defaults, tenantId }) {
  const { t } = useTranslation();   // I18N_V1
  // NAS_CONTRACT_V1: prikaz ne zavisi od izvora -- ista polja i kolone za sve,
  // a ono sto izvor ne daje prikazuje se kao "—"
  const pools = n.pools || [], disks = n.disks || [], alerts = (n.alerts || []).filter(a => !a.dismissed);
  const info = n.info || {};
  const tempThr = n.warn_disk_temp_c ?? defaults.warnDiskTempC;
  const TH = ({ children, r }) => <th className={`py-1.5 px-2 font-medium text-gray-500 ${r ? 'text-right' : 'text-left'}`}>{children}</th>;
  const dash = <span className="text-gray-600">—</span>;
  const val = (v, mono) => (v === null || v === undefined || v === '') ? dash
    : <span className={`text-gray-200${mono ? ' font-mono' : ''}`}>{v}</span>;
  const deg = v => (v === null || v === undefined) ? null : `${v} °C`;
  const upd = info.update_available === true ? <span className="badge-blue">{t('nas.d.available')}</span>
    : info.update_available === false ? <span className="text-gray-200">{t('nas.d.none')}</span> : dash;
  const sys = [
    [t('nas.d.version'), val(n.version)], [t('nas.d.model'), val(n.model)], [t('nas.d.hostname'), val(n.hostname)],
    [t('nas.d.serial'), val(info.serial, true)],
    [t('nas.d.cpu'), val(n.cpu_model ? `${n.cpu_model}${n.cores ? t('nas.d.cores', { count: n.cores }) : ''}` : null)],
    [t('nas.d.ram'), val(n.physmem ? fmtBytes(n.physmem) : null)], [t('nas.d.uptime'), val(n.uptime_sec ? formatUptime(n.uptime_sec) : null)],
    [t('nas.d.cpuTemp'), val(deg(info.cpu_temp))], [t('nas.d.sysTemp'), val(deg(info.sys_temp))], [t('nas.d.update'), upd],
  ];
  const errText = d => msgT(d.error_text)
    || (d.read_errors != null ? `R/W/C ${d.read_errors || 0}/${d.write_errors || 0}/${d.checksum_errors || 0}` : null);
  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-gray-400">
        {sys.map(([k, v]) => <span key={k}>{k}: {v}</span>)}
      </div>
      {n.status !== 'online' && n.last_error && <div className="text-yellow-400">{t('nas.d.reason', { msg: msgT(n.last_error) })}</div>}

      <div>
        <p className="text-gray-400 font-medium mb-1">{t('nas.d.storage')}</p>
        <table className="w-full">
          <thead><tr className="border-b border-gray-800"><TH>{t('nas.d.name')}</TH><TH>{t('nas.d.kind')}</TH><TH>{t('nas.d.state')}</TH><TH>{t('nas.d.layout')}</TH><TH r>{t('nas.d.size')}</TH><TH r>{t('nas.d.used')}</TH><TH>{t('nas.d.usage')}</TH><TH>{t('nas.d.lastScrub')}</TH></tr></thead>
          <tbody>
            {pools.map(p => (
              <tr key={`${p.kind}:${p.name}`} className="border-b border-gray-800/30">
                <td className="py-1.5 px-2 text-gray-200">{p.name}{p.boot && <span className="text-gray-500"> (boot)</span>}</td>
                <td className="py-1.5 px-2 text-gray-400">{p.kind || 'pool'}</td>
                <td className="py-1.5 px-2"><span className={healthBadge(p)}>{p.status || '?'}</span></td>
                <td className="py-1.5 px-2 text-gray-400">{p.layout || dash}</td>
                <td className="py-1.5 px-2 text-right text-gray-300">{fmtBytes(p.size)}</td>
                <td className="py-1.5 px-2 text-right text-gray-300">{p.assigned ? dash : fmtBytes(p.allocated)}</td>
                <td className="py-1.5 px-2 w-40">{p.capacity_pct != null ? (
                  <div className="flex items-center gap-2"><div className="w-24"><MeterBar value={p.capacity_pct} /></div>{Math.round(p.capacity_pct)}%</div>)
                  : p.assigned ? <span className="text-gray-500">{t('nas.d.assigned')}</span> : dash}</td>
                <td className="py-1.5 px-2 text-gray-400">{p.scrub?.end ? new Date(p.scrub.end).toLocaleDateString(dateLocale()) : dash}
                  {p.scrub?.errors ? <span className="text-red-400">{t('nas.d.scrubErrors', { count: p.scrub.errors })}</span> : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div>
        <p className="text-gray-400 font-medium mb-1">{t('nas.d.disks')}</p>
        <table className="w-full">
          <thead><tr className="border-b border-gray-800"><TH>{t('nas.d.disk')}</TH><TH>{t('nas.d.model')}</TH><TH>{t('nas.d.serial')}</TH><TH r>{t('nas.d.size')}</TH><TH>{t('nas.d.membership')}</TH><TH>{t('nas.d.state')}</TH><TH r>{t('nas.d.errors')}</TH><TH r>{t('nas.d.temp')}</TH></tr></thead>
          <tbody>
            {disks.map(d => (
              <tr key={d.name} className="border-b border-gray-800/30">
                <td className="py-1.5 px-2 text-gray-200 font-mono">{d.name}{d.slot != null && <span className="text-gray-500 font-sans"> · slot {d.slot}</span>}</td>
                <td className="py-1.5 px-2 text-gray-400">{d.model || dash}{d.type && <span className="text-gray-600"> {d.type}</span>}</td>
                <td className="py-1.5 px-2 text-gray-500 font-mono">{d.serial || dash}</td>
                <td className="py-1.5 px-2 text-right text-gray-300">{fmtBytes(d.size)}</td>
                <td className="py-1.5 px-2 text-gray-400">{d.pool || d.role || dash}</td>
                <td className="py-1.5 px-2">{d.status ? <span className={healthBadge(d)} title={d.status_text || ''}>{d.status}</span> : dash}
                  {d.health && d.health !== 'ok' && d.status_text && <div className="text-gray-500 mt-0.5">{d.status_text}</div>}</td>
                <td className={`py-1.5 px-2 text-right ${diskErrors(d) ? 'text-red-400' : 'text-gray-500'}`}>{errText(d) || dash}</td>
                <td className={`py-1.5 px-2 text-right ${tempThr && d.temperature >= tempThr ? 'text-yellow-400' : 'text-gray-300'}`}>
                  {d.temperature != null ? `${Math.round(d.temperature)} °C` : dash}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {alerts.length > 0 && (
        <div>
          <p className="text-gray-400 font-medium mb-1">{t('nas.d.alerts')}</p>
          <div className="space-y-1">
            {alerts.map(a => (
              <div key={a.id} className="flex gap-2 items-start">
                <span className={a.level === 'WARNING' ? 'badge-yellow' : 'badge-red'}>{a.level}</span>
                <span className="text-gray-300 whitespace-pre-line">{a.text}</span>
                <span className="text-gray-600 whitespace-nowrap">{a.one_shot ? t('nas.d.event') : t('nas.d.active')}{a.at ? ` · ${new Date(a.at).toLocaleString(dateLocale())}` : ''}</span>
              </div>
            ))}
          </div>
          <p className="text-gray-600 mt-1">{t('nas.d.dismissedNote')}</p>
        </div>
      )}

      {tenantId && <NasHistory tenantId={tenantId} nasId={n.id} />}
    </div>
  );
});

export default function NasDevices() {
  const { activeTenant, hasPerm } = useAuthStore();
  const tenantId = activeTenant?.id;
  const canManage = hasPerm('perm_nas_manage');
  const { t } = useTranslation();   // I18N_V1
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState([]);
  const [defaults, setDefaults] = useState({ warnPoolPct: 80, warnDiskTempC: 50 });
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editName, setEditName] = useState(null);   // I18N_V1: null = dodavanje
  const [delConfirm, setDelConfirm] = useState(null);
  const [testing, setTesting] = useState(null);
  const [expanded, setExpanded] = useState(null);
  const [closing, closeRow] = useClosing();   // EXPAND_V2
  const nasRef = React.useRef(null);

  const fetchItems = useCallback(async () => {
    if (!tenantId) return;
    try {
      const { data } = await api.get(`/tenants/${tenantId}/nas`);
      setItems(data.devices); setDefaults(data.defaults);
    } catch {}
    setLoading(false);
  }, [tenantId]);

  useEffect(() => { fetchItems(); }, [fetchItems]);
  useEffect(() => { const t = setInterval(fetchItems, 60000); return () => clearInterval(t); }, [fetchItems]);
  useEffect(() => ws.on('nas_status', (data) => {
    setItems(prev => prev.map(n => n.id !== data.nasId ? n : { ...n, status: data.status, last_error: data.error || null }));
  }), []);

  const openAdd = () => { nasRef.current = null; setEditName(null); setModalOpen(true); };
  const openEdit = n => { nasRef.current = n; setEditName(n.name); setModalOpen(true); };
  const handleSaved = () => { setModalOpen(false); fetchItems(); };
  const handleDelete = async () => {
    if (!delConfirm) return;
    await api.delete(`/tenants/${tenantId}/nas/${delConfirm.id}`);
    setDelConfirm(null); fetchItems();
  };
  const handleRefresh = async n => {
    setTesting(n.id);
    try {
      const { data } = await api.post(`/tenants/${tenantId}/nas/${n.id}/test`);
      setItems(prev => prev.map(x => x.id === n.id ? data : x));
    } catch {} finally { setTesting(null); }
  };

  const q = searchQuery.trim().toLowerCase();
  const statusFilter = searchParams.get('status') || '';
  const filtered = React.useMemo(() => items
    .filter(n => !q || [n.name, n.host, n.location, n.description, n.version, n.hostname, n.model]
      .filter(Boolean).some(v => String(v).toLowerCase().includes(q)))
    .filter(n => !statusFilter || n.status === statusFilter),
  [items, q, statusFilter]);

  // COLRESIZE_V2/V3: rucno podesavanje kolona
  const colw = useColumnWidths('nas', NAS_COL_WIDTHS, { filler: COL_SPACER, fixed: ['expand', 'actions'], deps: [filtered, expanded, closing] });
  if (loading) return <Spinner />;
  const COLS = 9;   // + prazna kolona (COLRESIZE_V3)

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center sticky top-0 z-10 py-2 page-bar">
        <h1 className="text-xl font-semibold">NAS</h1>
        <div className="flex items-center gap-2">
          <Select className="input py-1.5 text-sm w-40 flex-shrink-0 glass" value={statusFilter} onChange={e => setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            if (e.target.value) next.set('status', e.target.value); else next.delete('status');
            return next;
          })}>
            <option value="">{t('common.allStatuses')}</option>
            {Object.entries(NAS_STATUS).map(([k, v]) => <option key={k} value={k}>{t(v.label)}</option>)}
          </Select>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
            <input className="input pl-8 py-1.5 text-sm w-48 glass" placeholder={t('common.search')} value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          <ColumnsResetButton colw={colw} />
          {canManage && <button className="btn btn-primary flex-shrink-0 whitespace-nowrap" onClick={openAdd}><Plus size={16} /> {t('nas.add')}</button>}
        </div>
      </div>

      {items.length === 0 ? (
        <Empty icon={HardDrive} title={t('nas.emptyTitle')} subtitle={t('nas.emptySubtitle')}
          action={canManage && <button className="btn btn-primary" onClick={openAdd}><Plus size={16} /> {t('nas.add')}</button>} />
      ) : filtered.length === 0 ? (
        <Empty icon={Search} title={t('common.noResults')} subtitle={q ? t('servers.noMatchSearch', { q: searchQuery }) : t('nas.noMatchFilter')} />
      ) : (
        <div className="card p-0 overflow-hidden"><div className="overflow-x-auto" ref={colw.rootRef}>   {/* LISTS_CARD_V1 */}
          <table className="w-full text-sm table-fixed" style={{ minWidth: colw.tableMinWidth }}>
            <colgroup>
              {NAS_COL_ORDER.map(k => <col key={k} style={{ width: colw.width(k) }} />)}
            </colgroup>
            <thead>
              <tr className="border-b border-gray-800">
                <ResizeTh colw={colw} k="expand" /><ResizeTh colw={colw} k="name">{t('nas.col.name')}</ResizeTh><ResizeTh colw={colw} k="source">{t('nas.col.source')}</ResizeTh><ResizeTh colw={colw} k="status">{t('nas.col.status')}</ResizeTh>
                <ResizeTh colw={colw} k="pools">{t('nas.col.pools')}</ResizeTh><ResizeTh colw={colw} k="disks">{t('nas.col.disks')}</ResizeTh><ResizeTh colw={colw} k="load">{t('nas.col.load')}</ResizeTh><th /><ResizeTh colw={colw} k="actions" />
              </tr>
            </thead>
            <tbody>
              {filtered.map(n => {
                const isOpen = expanded === n.id;
                const isClosing = closing.has(n.id);
                const toggleRow = () => isOpen
                  ? (!isClosing && closeRow(n.id, () => setExpanded(e => (e === n.id ? null : e))))
                  : setExpanded(n.id);
                const pools = (n.pools || []).filter(p => !p.boot);
                const disks = n.disks || [];
                const badDisks = disks.filter(d => diskBad(d) || diskErrors(d)).length;
                return (
                  <React.Fragment key={n.id}>
                    <tr className="border-b border-gray-800/50 cursor-pointer hover:bg-gray-800/50 transition-colors" onClick={toggleRow}>
                      <td className="py-2.5 pl-3 text-gray-500 w-6">{isOpen && !isClosing ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</td>
                      <td className="py-2.5 px-3">
                        <div className="text-gray-200 font-medium truncate" title={n.name}><span data-cw="name" className="inline-block w-max">{n.name}</span></div>
                        {(n.location || n.description) && <div className="text-xs text-gray-500 truncate">{[n.location, n.description].filter(Boolean).join(' · ')}</div>}
                      </td>
                      <td className="py-2.5 px-3 text-gray-400 text-xs"><div data-cw="source" className="w-max">
                        <div className="truncate" title={n.host}>{n.host}</div>
                        <div className="text-gray-600 truncate" title={[n.model, n.version].filter(Boolean).join(' · ')}>{NAS_SOURCE_LABEL[n.source] || n.source}{n.version ? ` · ${n.version.replace(/^TrueNAS-/, '')}` : ''}</div>
                      </div></td>
                      <td className="py-2.5 px-3">
                        <div data-cw="status" className="flex items-center gap-1.5 w-max">
                          <NasStatusBadge status={n.status} />
                          {n.pool_alarm && <span className="badge-red"><AlertTriangle size={11} className="inline mr-0.5" />Pool</span>}
                        </div>
                        {n.status !== 'online' && n.last_error && <div className="text-xs text-gray-500 mt-0.5 truncate" title={msgT(n.last_error)}>{msgT(n.last_error)}</div>}
                      </td>
                      <td className="py-2.5 px-3">
                        {pools.length === 0 ? <span className="text-gray-600">—</span> : (
                          <div className="space-y-1">
                            {pools.map(p => (
                              <div key={p.name} className="text-xs">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-gray-300 truncate" title={p.name}>{p.name}</span>
                                  {healthBadge(p) !== 'badge-green' && <span className={`${healthBadge(p)} flex-shrink-0`}>{p.status}</span>}
                                </div>
                                {p.capacity_pct != null && (
                                  <div className="flex items-center gap-2 mt-0.5">
                                    <div className="flex-1 min-w-[7rem]"><MeterBar value={p.capacity_pct} /></div>   {/* COLRESIZE_V4: siri se sa kolonom */}
                                    <span className="text-gray-400">{Math.round(p.capacity_pct)}%</span>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-xs"><div data-cw="disks" className="w-max">
                        <div className="text-gray-300">{t('nas.disksCount', { count: disks.length })}{n.max_disk_temp != null ? ` · max ${Math.round(n.max_disk_temp)} °C` : ''}</div>
                        {badDisks > 0 && <div className="text-red-400">{t('nas.withProblem', { count: badDisks })}</div>}
                      </div></td>
                      <td className="py-2.5 px-3 text-xs text-gray-400"><div data-cw="load" className="w-max">
                        <div>{n.load1 != null ? Number(n.load1).toFixed(2) : '—'}{n.cores ? <span className="text-gray-600">{t('nas.cores', { count: n.cores })}</span> : ''}</div>
                        <div className="text-gray-600">{n.uptime_sec ? formatUptime(n.uptime_sec) : ''}</div>
                      </div></td>
                      <td />
                      <td className="py-2.5 px-3" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center gap-1 justify-end">
                          <button className="btn-ghost p-1.5" title={t('nas.pollNow')} onClick={() => handleRefresh(n)} disabled={testing === n.id}>
                            {testing === n.id ? <Spinner size={14} /> : <RefreshCw size={14} />}
                          </button>
                          {canManage && (<>
                            <button className="btn-ghost p-1.5" title={t('common.edit')} onClick={() => openEdit(n)}><Edit size={14} /></button>
                            <button className="btn-ghost p-1.5 text-red-400" title={t('common.delete')} onClick={() => setDelConfirm(n)}><Trash2 size={14} /></button>
                          </>)}
                        </div>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-gray-800/50 bg-gray-900/40">
                        <td></td>
                        <td colSpan={COLS - 1} className="px-3"><ExpandPanel closing={isClosing} className="py-3"><NasDetails n={n} defaults={defaults} tenantId={tenantId} /></ExpandPanel></td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div></div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editName ? t('nas.editTitle', { name: editName }) : t('nas.add')} size="xl">
        <NasForm nasRef={nasRef} tenantId={tenantId} defaults={defaults} onSave={handleSaved} onClose={() => setModalOpen(false)} />
      </Modal>
      <ConfirmDialog open={!!delConfirm} title={t('nas.deleteTitle')}
        message={t('nas.deleteMsg', { name: delConfirm?.name })}
        onConfirm={handleDelete} onCancel={() => setDelConfirm(null)} danger />
    </div>
  );
}
