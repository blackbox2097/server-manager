// src/pages/servers/VmList.jsx
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, RefreshCw, Server, Plus, ChevronDown, ChevronRight, AlertTriangle, Bell, BellOff } from 'lucide-react';
import useAuthStore from '../../store/authStore';
import api from '../../services/api';
import { Table, Spinner, Empty } from '../../components/ui';
import { useTranslation } from 'react-i18next';   // I18N_V1

// "8000->8000/tcp" -> "8000/tcp (8000)" -- port kontejnera, u zagradi port na hostu
function fmtContainerPort(p) {
  const [host, container = ''] = p.split('->');
  return `${container} (${host})`;
}

// Fiksne sirine kolona za Docker liste -- da kolone budu iste u svim stack grupama.
// Kolona 'name' nema sirinu i uzima ostatak.
const DOCKER_COL_WIDTHS = { image: '24%', power: '120px', ip: '150px', ports: '26%', monitor: '120px' };

function formatMb(mb) {
  if (mb == null) return '—';
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${mb} MB`;
}

// I18N_V1: nazivi stanja su u vms.power.*
const POWER_STATES = ['running', 'stopped', 'paused', 'unhealthy', 'restarting', 'unknown'];

export default function VmList() {
  const { serverId } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();   // I18N_V1
  const [searchParams] = useSearchParams();
  const vmType = searchParams.get('type'); // 'vm' | 'container' | null (sve)
  const { activeTenant, hasPerm } = useAuthStore();
  const tenantId = activeTenant?.id;
  const canManage = hasPerm('perm_servers_manage');

  // Ako operater promeni tenant dok je na VM listi, server sa ove stranice
  // ne pripada novom tenantu -- vrati na listu servera umesto greske.
  const initialTenantId = useRef(tenantId);
  useEffect(() => {
    if (tenantId !== initialTenantId.current) {
      navigate('/servers');
    }
  }, [tenantId, navigate]);

  const handleAddAsServer = (vm) => {
    const params = new URLSearchParams();
    params.set('addName', vm.name);
    if (vm.ip_address) params.set('addIp', vm.ip_address);
    if (vm.guest_os) params.set('addOs', vm.guest_os);
    params.set('addVmId', vm.id); // VMLINK_V1: novi server se odmah povezuje sa ovom VM
    navigate(`/servers?${params.toString()}`);
  };

  const [hypervisorName, setHypervisorName] = useState('');
  const [isDockerHost, setIsDockerHost] = useState(false);
  const [hypervisorIp, setHypervisorIp] = useState('');
  const [stackMon, setStackMon] = useState({});
  const [vms, setVms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [collapsed, setCollapsed] = useState({});
  const toggleGroup = (key) => setCollapsed(c => ({ ...c, [key]: !c[key] }));

  const setStackMonitor = async (stack, enabled) => {
    try {
      await api.put(`/tenants/${tenantId}/servers/${serverId}/docker/stack-monitor`, { stackName: stack, enabled });
      fetchVms();
    } catch (err) {
      setError(err.response?.data?.detail || t('vms.monError'));
    }
  };
  const setVmMonitor = async (vm, enabled) => {
    try {
      await api.put(`/tenants/${tenantId}/servers/${serverId}/vms/${vm.id}/monitor`, { enabled });
      fetchVms();
    } catch (err) {
      setError(err.response?.data?.detail || t('vms.monError'));
    }
  };

  // Grupisanje po stack-u samo kad barem jedna stavka ima stack_name (Docker);
  // Proxmox/ESXi/Hyper-V liste ostaju ravne.
  const groups = useMemo(() => {
    if (!vms.some(v => v.stack_name)) {
      return [{ key: '__all__', label: '', rows: vms, showHeader: false }];
    }
    const map = new Map();
    for (const v of vms) {
      const k = v.stack_name || '__none__';
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(v);
    }
    const keys = [...map.keys()].filter(k => k !== '__none__').sort((a, b) => a.localeCompare(b));
    if (map.has('__none__')) keys.push('__none__');
    return keys.map(k => {
      const rows = map.get(k);
      const running = rows.filter(v => v.power_state === 'running').length;
      return {
        key: k, label: k === '__none__' ? t('vms.noStack') : k, rows, showHeader: true,
        running, total: rows.length, warn: running < rows.length, monitored: !!stackMon[k],
      };
    });
  }, [vms, stackMon, t]);

  // Docker kontejneri nemaju CPU/RAM/disk -- te kolone se za Docker hostove ne prikazuju.
  const hiddenCols = isDockerHost ? new Set(['cpu', 'ram', 'disk']) : new Set();

  const fetchVms = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    try {
      const { data } = await api.get(`/tenants/${tenantId}/servers/${serverId}/vms`, {
        params: vmType ? { vm_type: vmType } : {},
      });
      setHypervisorName(data.hypervisorName);
      setIsDockerHost(!!data.isDockerHost);
      setHypervisorIp(data.hypervisorIp || '');
      setStackMon(data.stackMonitoring || {});
      setVms(data.vms);
      setError('');
    } catch (err) {
      setError(err.response?.data?.detail || t('vms.loadError'));
    } finally {
      setLoading(false);
    }
  }, [tenantId, serverId, vmType]);

  useEffect(() => { fetchVms(); }, [fetchVms]);

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">{t('common.selectTenant')}</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between sticky top-0 z-10 py-2 page-bar">
        <div className="flex items-center gap-3 min-w-0">
          <button className="btn-ghost py-1.5 px-2 flex-shrink-0" onClick={() => navigate('/servers')}>
            <ArrowLeft size={16} />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-gray-100 truncate">
              {vmType === 'container' ? t('vms.containers') : t('vms.vms')} {hypervisorName && `— ${hypervisorName}`}
            </h1>
            <p className="text-xs text-gray-500">
              {vmType === 'container' ? t('vms.countContainers', { count: vms.length }) : vmType === 'vm' ? t('vms.countVms', { count: vms.length }) : t('vms.countAll', { count: vms.length })}
              {isDockerHost && hypervisorIp ? t('vms.publishedOn', { ip: hypervisorIp }) : ''}
            </p>
          </div>
        </div>
        <button className="btn-ghost py-1.5 px-2" onClick={fetchVms} title={t('common.refresh')} disabled={loading}>
          <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>
      ) : error ? (
        <div className="text-red-400 text-sm p-4">{error}</div>
      ) : vms.length === 0 ? (
        <Empty icon={Server} title={vmType === 'container' ? t('vms.noContainers') : t('vms.noVms')}
          subtitle={t('vms.emptySubtitle')} />
      ) : (
        <div className="space-y-4">
          {groups.map(g => (
            <div key={g.key} className="card p-0 overflow-hidden">
              {g.showHeader && (
                <div className="flex items-stretch bg-gray-900/60">
                <button type="button" onClick={() => toggleGroup(g.key)}
                  className="w-full flex items-center justify-between px-4 py-2.5 bg-gray-900/60 hover:bg-gray-900 border-b border-gray-800 text-left">
                  <span className="flex items-center gap-2 text-sm font-medium text-gray-200">
                    {collapsed[g.key] ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                    {g.key !== '__none__' && <span className="text-gray-500 font-normal">Stack:</span>}
                    {g.label}
                  </span>
                  <span className={`flex items-center gap-1.5 text-xs ${g.warn ? 'text-yellow-500' : 'text-gray-500'}`}>
                    {g.warn && <AlertTriangle size={12} />}
                    {t('vms.running', { running: g.running, total: g.total })}
                  </span>
                </button>
                {g.key !== '__none__' && (
                  <button type="button" disabled={!canManage}
                    onClick={() => setStackMonitor(g.key, !g.monitored)}
                    title={g.monitored ? t('vms.stackMonOn') : t('vms.stackMonOff')}
                    className={`flex-shrink-0 flex items-center gap-1.5 px-3 text-xs border-b border-gray-800 hover:bg-gray-900 disabled:cursor-default ${g.monitored ? 'text-green-500' : 'text-gray-500'}`}>
                    {g.monitored ? <Bell size={13} /> : <BellOff size={13} />}
                    {g.monitored ? t('vms.monitoring') : t('vms.notMonitored')}
                  </button>
                )}
                </div>
              )}
              {!collapsed[g.key] && (
          <Table
            resizeKey="vms"
            columns={[
              { key: 'name', label: t('vms.col.name'), render: v => (
                <div>
                  <div className="font-medium text-gray-200 truncate" title={v.name}>{v.name}</div>
                  {!isDockerHost && (
                    <div className="text-xs text-gray-600">
                      ID: {v.vm_id_on_host}{v.guest_os ? ` · ${v.guest_os}` : ''}
                    </div>
                  )}
                </div>
              )},
              ...(isDockerHost ? [{ key: 'image', label: 'Image', sortValue: v => v.guest_os, render: v => (
                <span className="block truncate text-xs text-gray-400 font-mono" title={v.guest_os || ''}>{v.guest_os || '—'}</span>
              )}] : []),
              { key: 'power', label: t('vms.col.state'), sortKey: 'power_state', render: v => (
                <span className={
                  v.power_state === 'running' ? 'text-green-500' :
                  v.power_state === 'stopped' ? 'text-gray-500' : 'text-yellow-500'
                }>
                  {POWER_STATES.includes(v.power_state) ? t(`vms.power.${v.power_state}`) : v.power_state}
                </span>
              )},
              { key: 'cpu', label: 'CPU', sortValue: v => v.cpu_cores, render: v => (
                <span className="text-xs text-gray-400">{v.cpu_cores != null ? t('vms.cores', { count: v.cpu_cores }) : '—'}</span>
              )},
              { key: 'ram', label: 'RAM', sortValue: v => v.ram_mb, render: v => (
                <span className="text-xs text-gray-400">{formatMb(v.ram_mb)}</span>
              )},
              { key: 'disk', label: 'Disk', sortValue: v => v.disk_gb, render: v => (
                <span className="text-xs text-gray-400">
                  {v.disk_sizes_gb && v.disk_sizes_gb.length > 1
                    ? v.disk_sizes_gb.map(d => `${d}GB`).join(', ')
                    : (v.disk_gb != null ? `${v.disk_gb} GB` : '—')}
                </span>
              )},
              { key: 'ip', label: isDockerHost ? 'Docker IP' : t('vms.col.ip'), sortable: false, render: v => (
                <span className="text-xs text-gray-500">{v.ip_address || '—'}</span>
              )},
              ...(isDockerHost ? [{ key: 'ports', label: 'Port (host)', sortable: false, render: v => (
                v.ports
                  ? <div className="flex flex-wrap gap-1">{v.ports.split(', ').map(p => (
                      <span key={p} className="text-xs font-mono text-gray-300 bg-gray-800 rounded px-1.5 py-0.5">{fmtContainerPort(p)}</span>
                    ))}</div>
                  : <span className="text-xs text-gray-600">—</span>
              )}] : []),
              ...(isDockerHost ? [{ key: 'monitor', label: t('vms.col.monitor'), sortable: false, render: v => (
                <button type="button" disabled={!canManage}
                  onClick={() => setVmMonitor(v, !v.monitored)}
                  title={v.monitor_override == null
                    ? (v.monitored ? t('vms.inherited') : t('vms.offClick'))
                    : (v.monitored ? t('vms.manualOn') : t('vms.manualOff'))}
                  className={`flex items-center gap-1.5 text-xs disabled:cursor-default ${v.monitored ? 'text-green-500' : 'text-gray-600 hover:text-gray-400'}`}>
                  {v.monitored ? <Bell size={13} /> : <BellOff size={13} />}
                  {v.monitored ? t('common.on') : t('common.off')}
                </button>
              )}] : []),
              ...(canManage && !isDockerHost ? [{
                key: 'actions', label: '', sortable: false, render: v => (
                  v.linked_server_id ? (
                    <span className="text-xs text-gray-400" title={t('vms.linkedTitle')}>⤷ {v.linked_server_name || t('vms.linked')}</span>
                  ) : (
                    <button className="btn-ghost text-xs py-1 px-2 flex items-center gap-1 flex-shrink-0"
                      onClick={() => handleAddAsServer(v)} title={t('vms.addAsServer')}>
                      <Plus size={12} />
                      {t('vms.addAsServer')}
                    </button>
                  )
                )
              }] : []),
            ].filter(c => !hiddenCols.has(c.key)).map(c => (isDockerHost && DOCKER_COL_WIDTHS[c.key]) ? { ...c, width: DOCKER_COL_WIDTHS[c.key] } : c)}
            rows={g.rows}
          />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
