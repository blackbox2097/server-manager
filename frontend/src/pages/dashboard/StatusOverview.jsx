// src/pages/dashboard/StatusOverview.jsx
import React, { useState, useEffect, useCallback } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Server, Router } from 'lucide-react';
import api from '../../services/api';
import ws from '../../services/ws';
import useAuthStore from '../../store/authStore';
import { Spinner, Empty, Table } from '../../components/ui';
import { getServerColumns } from '../../utils/serverColumns';
import { getNetworkDeviceColumns } from '../../utils/networkDeviceColumns';
import { useTranslation } from 'react-i18next';   // I18N_V1

export default function StatusOverview() {
  const { type } = useParams(); // 'servers' | 'network-devices'
  const [searchParams] = useSearchParams();
  const status = searchParams.get('status') || 'warning';
  const navigate = useNavigate();
  const { t } = useTranslation();   // I18N_V1
  const statusLabel = ['online', 'warning', 'offline'].includes(status) ? t(`status.${status}`) : status;
  const { tenants, setActiveTenant } = useAuthStore();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  const isServers = type === 'servers';
  const endpoint = isServers ? '/dashboard/servers-by-status' : '/dashboard/network-devices-by-status';
  const title = isServers ? t('nav.servers') : t('nav.networkDevices');

  const fetchItems = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get(`${endpoint}?status=${encodeURIComponent(status)}`);
      setItems(Array.isArray(data) ? data : []);
    } catch {
      setItems([]);
    }
    setLoading(false);
  }, [endpoint, status]);

  useEffect(() => { fetchItems(); }, [fetchItems]);

  useEffect(() => {
    if (!isServers) return;
    const unsub = ws.on('metrics', (data) => {
      setItems(prev => {
        const list = Array.isArray(prev) ? prev : [];
        const idx = list.findIndex(it => it.id === data.serverId);
        if (data.status !== status) {
          return idx === -1 ? list : list.filter(it => it.id !== data.serverId);
        }
        if (idx === -1) {
          fetchItems();
          return list;
        }
        const next = [...list];
        next[idx] = {
          ...next[idx], status: data.status, last_error: data.error || null,
          cpu_percent: data.metrics?.cpu ?? next[idx].cpu_percent,
          ram_percent: data.metrics?.ram ?? next[idx].ram_percent,
          disk_percent: data.metrics?.disk ?? next[idx].disk_percent,
          disks: data.metrics?.disks ?? next[idx].disks,
          uptime_seconds: data.metrics?.uptime ?? next[idx].uptime_seconds,
        };
        return next;
      });
    });
    return unsub;
  }, [isServers, status, fetchItems]);

  useEffect(() => {
    if (isServers) return;
    const unsub = ws.on('network_status', (data) => {
      setItems(prev => {
        const list = Array.isArray(prev) ? prev : [];
        const idx = list.findIndex(it => it.id === data.deviceId);
        if (data.status !== status) {
          return idx === -1 ? list : list.filter(it => it.id !== data.deviceId);
        }
        if (idx === -1) {
          fetchItems();
          return list;
        }
        const next = [...list];
        next[idx] = { ...next[idx], status: data.status, last_error: data.error || null };
        return next;
      });
    });
    return unsub;
  }, [isServers, status, fetchItems]);

  const groups = [];
  const groupIndex = new Map();
  for (const item of items) {
    if (!groupIndex.has(item.tenant_id)) {
      groupIndex.set(item.tenant_id, groups.length);
      groups.push({ tenantId: item.tenant_id, tenantName: item.tenant_name, items: [] });
    }
    groups[groupIndex.get(item.tenant_id)].items.push(item);
  }

  const handleOpen = (item) => {
    const tenant = tenants.find(t => t.id === item.tenant_id);
    if (tenant) setActiveTenant(tenant);
    navigate(isServers ? '/servers' : '/network-devices');
  };

  const serverColumns = getServerColumns({});
  const networkColumns = getNetworkDeviceColumns({});

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <button className="btn-ghost py-1.5 px-2 flex-shrink-0" onClick={() => navigate('/dashboard')}>
          <ArrowLeft size={16} />
        </button>
        <div>
          <h1 className="text-lg font-semibold text-gray-100">
            {title} — {statusLabel}
          </h1>
          <p className="text-xs text-gray-500">
            {t(isServers ? 'statusOverview.subtitleServers' : 'statusOverview.subtitleDevices', { count: items.length })}
          </p>
        </div>
      </div>
      {loading ? (
        <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>
      ) : items.length === 0 ? (
        <Empty icon={isServers ? Server : Router} title={t('common.noResults')}
          subtitle={t(isServers ? 'statusOverview.noneServer' : 'statusOverview.noneDevice', { status: statusLabel })} />
      ) : (
        <div className="space-y-4">
          {groups.map(group => (
            <div key={group.tenantId}>
              <p className="section-title mb-2">{group.tenantName}</p>
              {isServers ? (
                <div className="card p-0 overflow-hidden">
                  <Table resizeKey="status-servers" columns={serverColumns} rows={group.items} onRowClick={handleOpen} />
                </div>
              ) : (
                <div className="card p-0 overflow-hidden">
                  <Table resizeKey="status-network" columns={networkColumns} rows={group.items} onRowClick={handleOpen} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
