// src/pages/dashboard/Monitoring.jsx
import React, { useState, useEffect } from 'react';
import AreaHistory, { CHART_COLORS } from '../../components/charts/AreaHistory';   // CHARTS_V1
import RingGauge from '../../components/charts/RingGauge';   // RINGS_V1
import { RefreshCw } from 'lucide-react';
import api from '../../services/api';
import ws from '../../services/ws';
import useAuthStore from '../../store/authStore';
import { StatusBadge, MeterBar, Spinner, formatUptime, formatNetSpeed } from '../../components/ui';
import ProcessListModal from '../../components/ProcessListModal';

const METRIC_SERIES = [
  { key: 'cpu',  label: 'CPU',  color: CHART_COLORS[0] },
  { key: 'ram',  label: 'RAM',  color: CHART_COLORS[1] },
  { key: 'disk', label: 'Disk', color: CHART_COLORS[2] },
];
const NET_SERIES = [
  { key: 'rx', label: 'Download', color: CHART_COLORS[3] },
  { key: 'tx', label: 'Upload',   color: CHART_COLORS[4], fill: false },
];

export default function Monitoring() {
  const { activeTenant, accessToken } = useAuthStore();
  const tenantId = activeTenant?.id;

  const [servers,  setServers]   = useState([]);
  const [selected, setSelected]  = useState(null);
  const [history,  setHistory]   = useState([]);
  const [loading,  setLoading]   = useState(true);
  const [polling,  setPolling]   = useState(null);
  const [procModalServer, setProcModalServer] = useState(null);

  const fetchLatest = async () => {
    if (!tenantId) return;
    const { data } = await api.get(`/tenants/${tenantId}/monitoring`);
    setServers(data); setLoading(false);
    if (!selected && data.length) setSelected(data[0].id);
  };

  const fetchHistory = async (serverId) => {
    const { data } = await api.get(`/tenants/${tenantId}/monitoring/${serverId}/history?limit=60`);
    setHistory(data.map(m => ({
      t:    new Date(m.collected_at).toLocaleTimeString('sr', { hour: '2-digit', minute: '2-digit' }),
      cpu:  Math.round(m.cpu_percent  || 0),
      ram:  Math.round(m.ram_percent  || 0),
      disk: Math.round(m.disk_percent || 0),
      rx:   Number(m.net_rx_kbps) || 0,
      tx:   Number(m.net_tx_kbps) || 0,
    })));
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

  useEffect(() => {
    if (selected) fetchHistory(selected);
  }, [selected]);

  const handlePoll = async (serverId) => {
    setPolling(serverId);
    try {
      await api.post(`/tenants/${tenantId}/monitoring/${serverId}/poll`);
      await fetchLatest();
      await fetchHistory(serverId);
    } finally { setPolling(null); }
  };

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">Odaberi tenant.</div>;
  if (loading)   return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  const selServer = servers.find(s => s.id === selected);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-gray-100">Monitoring</h1>
        <p className="text-sm text-gray-500">Live metrike — osvežava se automatski</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Server lista */}
        <div className="card p-0 overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-800 text-sm font-medium text-gray-400">Serveri</div>
          <div className="divide-y divide-gray-800/50">
            {servers.map(s => (
              <div key={s.id}
                className={`flex items-center gap-3 px-4 py-3 cursor-pointer transition-colors ${selected === s.id ? 'row-active' : 'hover:bg-gray-800/40'}`}
                onClick={() => setSelected(s.id)}>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-gray-200 truncate">{s.name}</div>
                  <StatusBadge status={s.status} />
                </div>
                <button className="text-gray-600 hover:text-gray-300 transition-colors" onClick={e => { e.stopPropagation(); handlePoll(s.id); }}>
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
                {[['CPU', selServer.cpu_percent], ['RAM', selServer.ram_percent], ['Disk', selServer.disk_percent]].map(([l, v]) => (
                  <div key={l} className="card !p-2 aspect-square flex items-center justify-center">
                    <RingGauge value={v} label={l} size={84} stroke={8} />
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
                    <span className="text-gray-500 flex-shrink-0">Mreža (down / up)</span>
                    <span className="text-gray-300 text-right">
                      {formatNetSpeed(selServer.net_rx_kbps)} / {formatNetSpeed(selServer.net_tx_kbps)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-gray-500">Aktivni procesi</span>
                    <button
                      className="text-brand-400 hover:text-brand-300 hover:underline font-medium disabled:cursor-not-allowed disabled:no-underline disabled:text-gray-300"
                      onClick={() => setProcModalServer(selServer)}
                      disabled={selServer.process_count == null}
                      title={selServer.process_count == null ? 'Nema podataka' : 'Prikaži procese'}>
                      {selServer.process_count ?? '—'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Detaljan pregled diskova po drajvu — samo ako ih ima vise od jednog */}
              {Array.isArray(selServer.disks) && selServer.disks.length > 1 && (
                <div className="card">
                  <p className="text-xs font-medium text-gray-500 mb-3">Diskovi po drajvu — {selServer.name}</p>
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
              {history.length > 1 && (
                <div className="card">
                  <p className="text-xs font-medium text-gray-500 mb-2">Istorija metrika — {selServer.name}</p>
                  <AreaHistory data={history} series={METRIC_SERIES} height={200}
                    yDomain={[0, 100]} yTicks={[0, 25, 50, 75, 100]} yFormat={v => `${v}%`} valueFormat={v => `${v}%`} />
                </div>
              )}

              {/* Grafik mrezni saobracaj -- CHARTS_V1 */}
              {history.length > 1 && (
                <div className="card">
                  <p className="text-xs font-medium text-gray-500 mb-2">Mrežni saobraćaj — {selServer.name}</p>
                  <AreaHistory data={history} series={NET_SERIES} height={170}
                    yFormat={v => v < 1024 ? `${Math.round(v)} KB/s` : `${(v / 1024).toFixed(1)} MB/s`}
                    valueFormat={v => formatNetSpeed(v)} />
                </div>
              )}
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
