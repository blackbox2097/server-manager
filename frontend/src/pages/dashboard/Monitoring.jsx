// src/pages/dashboard/Monitoring.jsx
import React, { useState, useEffect } from 'react';
import AreaHistory, { CHART_COLORS, CHART_COLOR_PAIRS, RangePicker } from '../../components/charts/AreaHistory';   // CHARTS_V1
import RingGauge from '../../components/charts/RingGauge';   // RINGS_V1
import { RefreshCw } from 'lucide-react';
import api from '../../services/api';
import ws from '../../services/ws';
import useAuthStore from '../../store/authStore';
import { StatusBadge, MeterBar, Spinner, formatUptime, formatNetSpeed } from '../../components/ui';
import ProcessListModal from '../../components/ProcessListModal';
import { useTranslation } from 'react-i18next';   // I18N_V1

const METRIC_SERIES = [
  { key: 'cpu',  label: 'CPU',  color: CHART_COLORS[0] },
  { key: 'ram',  label: 'RAM',  color: CHART_COLORS[1] },
  { key: 'disk', label: 'Disk', color: CHART_COLORS[2] },
];
const NET_SERIES = [
  { key: 'rx', label: 'Download', color: CHART_COLORS[3] },
  { key: 'tx', label: 'Upload',   color: CHART_COLORS[4], fill: false },
];

// MON_RANGE_V1: svaki grafikon ima svoj izbor perioda (gornji desni ugao); osa X
// uvek pokriva ceo period. 72 h = koliko se cuvaju detaljna merenja (posle toga rollup)
const MON_RANGES = [[30, '30 min'], [24 * 60, '24 h'], [72 * 60, '72 h']];
const toPoint = m => ({
  t:    new Date(m.collected_at).getTime(),
  cpu:  m.cpu_percent  == null ? null : Math.round(m.cpu_percent),
  ram:  m.ram_percent  == null ? null : Math.round(m.ram_percent),
  disk: m.disk_percent == null ? null : Math.round(m.disk_percent),
  rx:   m.net_rx_kbps == null ? null : Number(m.net_rx_kbps),   // NET_NULL_V1: null = rupa (preskace se)
  tx:   m.net_tx_kbps == null ? null : Number(m.net_tx_kbps),
});
// NET_AXIS_V1: oznake ose -- ispod 10 KB/s sa decimalama (ranije sve "0 KB/s" kod malog saobracaja)
const netTick = v => v === 0 ? '0 KB/s'
  : v < 1 ? `${v.toFixed(2)} KB/s` : v < 10 ? `${v.toFixed(1)} KB/s`
  : v < 1024 ? `${Math.round(v)} KB/s` : `${(v / 1024).toFixed(1)} MB/s`;

function ServerHistoryCard({ tenantId, serverId, title, refreshKey, children }) {
  const { t: tr } = useTranslation();
  const [minutes, setMinutes] = useState(30);
  const [state, setState] = useState(null);   // { minutes, at, data } -- poslednje ucitano
  useEffect(() => {
    let alive = true;
    const load = () => api.get(`/tenants/${tenantId}/monitoring/${serverId}/history`, { params: { minutes } })
      .then(r => alive && setState({ sid: serverId, minutes, at: Date.now(), data: r.data.map(toPoint) }))
      .catch(() => {});
    load();
    // 30 min: osvezavanje svakog minuta; duzi periodi: na 5 minuta
    const t = setInterval(load, minutes <= 30 ? 60000 : 300000);
    return () => { alive = false; clearInterval(t); };
  }, [tenantId, serverId, minutes, refreshKey]);
  const busy = state && state.minutes !== minutes;
  const range = state && [state.at - state.minutes * 60000, state.at];
  return (
    <div className="card">
      <div className="flex items-center justify-between mb-2 gap-2">
        <p className="text-xs font-medium text-gray-500">{title}</p>
        <RangePicker value={minutes} options={MON_RANGES} onChange={setMinutes} busy={busy} />
      </div>
      <div className={`transition-opacity ${busy ? 'opacity-60' : ''}`}>
        {/* drugi server: stari grafikon se ne prikazuje dok ne stignu njegovi podaci */}
        {!state || state.sid !== serverId
          ? <div className="flex items-center justify-center" style={{ height: 200 }}><Spinner size={16} /></div>
          : state.data.length > 1 ? children(state.data, range)
          : <div className="text-xs text-gray-600 py-10 text-center">{tr('monitoring.noDataPeriod')}</div>}
      </div>
    </div>
  );
}

export default function Monitoring() {
  const { activeTenant, accessToken } = useAuthStore();
  const tenantId = activeTenant?.id;
  const { t } = useTranslation();   // I18N_V1

  const [servers,  setServers]   = useState([]);
  const [selected, setSelected]  = useState(null);
  const [histKey,  setHistKey]   = useState(0);   // MON_RANGE_V1: posle rucnog polla grafikoni se osveze
  const [loading,  setLoading]   = useState(true);
  const [polling,  setPolling]   = useState(null);
  const [procModalServer, setProcModalServer] = useState(null);

  const fetchLatest = async () => {
    if (!tenantId) return;
    const { data } = await api.get(`/tenants/${tenantId}/monitoring`);
    setServers(data); setLoading(false);
    if (!selected && data.length) setSelected(data[0].id);
  };


  useEffect(() => {
    fetchLatest();
    if (accessToken) ws.connect(accessToken);

    const unsub = ws.on('metrics', (data) => {
      if (data.tenantId !== tenantId) return;
      setServers(prev => prev.map(s =>
        s.id === data.serverId ? { ...s, status: data.status, ...data.metrics && {
          cpu_percent:  data.metrics.cpu,
          ram_percent:  data.metrics.ram,
          disk_percent: data.metrics.disk,
          disks:        data.metrics.disks,
          uptime_seconds: data.metrics.uptime,
          net_rx_kbps:  data.metrics.netRxKbps,
          net_tx_kbps:  data.metrics.netTxKbps,
          process_count: data.metrics.processCount,
        }} : s
      ));
    });
    return unsub;
  }, [tenantId, accessToken]);


  const handlePoll = async (serverId) => {
    setPolling(serverId);
    try {
      await api.post(`/tenants/${tenantId}/monitoring/${serverId}/poll`);
      await fetchLatest();
      setHistKey(k => k + 1);
    } finally { setPolling(null); }
  };

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">{t('common.selectTenant')}</div>;
  if (loading)   return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  const selServer = servers.find(s => s.id === selected);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-gray-100">Monitoring</h1>
        <p className="text-sm text-gray-500">{t('monitoring.subtitle')}</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Server lista */}
        <div className="card p-0 overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-800 text-sm font-medium text-gray-400">{t('monitoring.servers')}</div>
          <div className="divide-y divide-gray-800/50">
            {servers.map(s => (
              <div key={s.id}
                className={`flex items-center gap-3 px-4 py-3 cursor-pointer transition-colors ${selected === s.id ? 'row-active' : 'hover:bg-gray-800/40'}`}
                onClick={() => setSelected(s.id)}>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-gray-200 truncate">{s.name}</div>
                  <StatusBadge status={s.status} />
                </div>
                <button className="text-gray-600 hover:text-gray-300 transition-colors" onClick={e => { e.stopPropagation(); handlePoll(s.id); }} title={t('monitoring.pollNow')}>
                  <RefreshCw size={13} className={polling === s.id ? 'animate-spin' : ''} />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Detalji + grafici */}
        <div className="lg:col-span-2 space-y-4">
          {selServer && (
            <>
              {/* Stat kartice: kvadrati sa prstenovima + info desno -- MON_COMPACT_V1 */}
              <div className="grid grid-cols-3 sm:grid-cols-[repeat(3,8.5rem)_minmax(0,1fr)] gap-3">
                {[['CPU', selServer.cpu_percent], ['RAM', selServer.ram_percent], ['Disk', selServer.disk_percent]].map(([l, v], i) => (
                  <div key={l} className="card !p-2 aspect-square flex items-center justify-center">
                    {/* RINGS_COLOR_V1: boja kao serija u grafikonu, zuto/crveno na pragovima */}
                    <RingGauge value={v} label={l} size={84} stroke={8} colors={CHART_COLOR_PAIRS[i]} />
                  </div>
                ))}
                <div className="card col-span-3 sm:col-span-1 flex flex-col justify-center gap-1.5 text-xs">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-gray-500 flex-shrink-0">OS</span>
                    <span className="text-gray-300 truncate text-right" title={selServer.os_name || ''}>{selServer.os_name || '—'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-gray-500">Uptime</span>
                    <span className="text-gray-300">{formatUptime(selServer.uptime_seconds)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-gray-500 flex-shrink-0">{t('monitoring.network')}</span>
                    <span className="text-gray-300 text-right">
                      {formatNetSpeed(selServer.net_rx_kbps)} / {formatNetSpeed(selServer.net_tx_kbps)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-gray-500">{t('monitoring.activeProcesses')}</span>
                    <button
                      className="text-brand-400 hover:text-brand-300 hover:underline font-medium disabled:cursor-not-allowed disabled:no-underline disabled:text-gray-300"
                      onClick={() => setProcModalServer(selServer)}
                      disabled={selServer.process_count == null}
                      title={selServer.process_count == null ? t('common.noData') : t('servers.showProcesses')}>
                      {selServer.process_count ?? '—'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Detaljan pregled diskova po drajvu — samo ako ih ima vise od jednog */}
              {Array.isArray(selServer.disks) && selServer.disks.length > 1 && (
                <div className="card">
                  <p className="text-xs font-medium text-gray-500 mb-3">{t('monitoring.disksByDrive', { name: selServer.name })}</p>
                  <div className="space-y-2.5">
                    {selServer.disks
                      .slice()
                      .sort((a, b) => b.percent - a.percent)
                      .map(d => (
                        <div key={d.name}>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-xs text-gray-400 font-mono">{d.name}</span>
                            <span className="text-xs font-medium text-gray-300">{Math.round(d.percent)}%</span>
                          </div>
                          <MeterBar value={d.percent} />
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {/* Grafik CPU/RAM/Disk -- CHARTS_V1 */}
              <ServerHistoryCard tenantId={tenantId} serverId={selServer.id} refreshKey={histKey}
                title={t('monitoring.metricHistory', { name: selServer.name })}>
                {(data, range) => (
                  <AreaHistory data={data} range={range} series={METRIC_SERIES} height={200}
                    yDomain={[0, 100]} yTicks={[0, 25, 50, 75, 100]} yFormat={v => `${v}%`} valueFormat={v => `${v}%`} />
                )}
              </ServerHistoryCard>

              {/* Grafik mrezni saobracaj -- CHARTS_V1 */}
              <ServerHistoryCard tenantId={tenantId} serverId={selServer.id} refreshKey={histKey}
                title={t('monitoring.netTraffic', { name: selServer.name })}>
                {(data, range) => (
                  <AreaHistory data={data} range={range} series={NET_SERIES} height={170}
                    yFormat={netTick} yWidth={64}
                    valueFormat={v => formatNetSpeed(v)} />
                )}
              </ServerHistoryCard>
            </>
          )}
        </div>
      </div>

      <ProcessListModal
        server={procModalServer}
        tenantId={tenantId}
        onClose={() => setProcModalServer(null)}
      />
    </div>
  );
}
