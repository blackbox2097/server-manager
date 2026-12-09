// src/utils/networkDeviceColumns.jsx
// Deljena columns definicija za NetworkDevices.jsx i StatusOverview.jsx,
// po istom obrascu kao serverColumns.jsx. Handleri su OPCIONI -- kolona
// koja ih zahteva se izostavlja ako handler nije prosledjen. NetworkDevices.jsx
// zadrzava svoju custom tabelu (grupisanje po lokaciji + expand red za
// interfejse -- Table komponenta ne podrzava expand redove), ali renderuje
// celije preko ovih istih definicija. StatusOverview.jsx (cross-tenant, bez
// expand-a) koristi <Table> direktno sa getNetworkDeviceColumns({}).
import React from 'react';
import { ChevronRight, ChevronDown, Router, Edit, Trash2, Plug, MailX, Globe } from 'lucide-react';
import { StatusBadge, Badge, Spinner, formatUptimeFull } from '../components/ui';
import i18n from '../i18n';   // I18N_V1
import msgT from './msgText';   // I18N_V1

// I18N_V1: label je naziv za prikaz -- 'other' se prevodi (network.type.other); koristiti deviceTypeLabel()
export const DEVICE_TYPES = [
  { value: 'router',  label: 'Router' },
  { value: 'switch',  label: 'Switch' },
  { value: 'ap',      label: 'Access Point' },
  { value: 'other',   label: 'network.type.other' },
];

export function deviceTypeLabel(type) {
  const l = DEVICE_TYPES.find(t => t.value === type)?.label;
  return l ? i18n.t(l) : type;
}

export function getNetworkDeviceColumns({
  expanded, toggleExpand,
  testing, handleTest,
  canManage, openEdit, setDelConfirm,
  webOpening, handleWeb,
} = {}) {
  const t = i18n.t.bind(i18n);   // I18N_V1
  return [
    ...(toggleExpand ? [{
      key: 'expand', label: '', sortable: false, render: d => (
        expanded?.has(d.id) ? <ChevronDown size={16} className="text-gray-500" /> : <ChevronRight size={16} className="text-gray-500" />
      )
    }] : []),
    { key: 'name', label: t('network.col.name'), render: d => (
      <div>
        <div className="font-medium flex items-center gap-2 text-gray-200"><Router size={14} className="text-gray-500" />{d.name}</div>
        <div className="text-xs text-gray-500">{d.ip_address}</div>
      </div>
    )},
    // NET_COLS_V1: status odmah posle naziva, kao kod servera. NW_WARN_V1: razlog upozorenja ispod statusa + oznaka utisanog mejla
    { key: 'status', label: t('network.col.status'), sortKey: 'status', render: d => (
      <div>
        <div className="flex items-center gap-1.5">
          <StatusBadge status={d.status} />
          {d.email_alerts === false && (
            <span title={t('network.emailOff')}><MailX size={13} className="text-gray-500" /></span>
          )}
        </div>
        {d.status === 'warning' && d.last_error && (
          <div className="text-[11px] text-yellow-500/80 mt-0.5 max-w-[16rem] truncate" title={msgT(d.last_error)}>{msgT(d.last_error)}</div>
        )}
      </div>
    )},
    { key: 'device_type', label: t('network.col.type'), sortValue: d => deviceTypeLabel(d.device_type), render: d => (
      <span className="whitespace-nowrap"><Badge color="blue">{deviceTypeLabel(d.device_type)}</Badge></span>
    )},
    { key: 'vendor', label: t('network.col.device'), sortable: false, render: d => (
      d.vendor || d.model ? (
        <div>
          {d.vendor && <span>{d.vendor}</span>}
          {d.model && <div className="text-xs text-gray-500">{d.model}</div>}
        </div>
      ) : '—'
    )},
    { key: 'uptime', label: 'Uptime', sortValue: d => d.sys_uptime_ticks, render: d => (
      <span className="text-xs text-gray-500">{formatUptimeFull(d.sys_uptime_ticks != null ? d.sys_uptime_ticks / 100 : null)}</span>
    )},
    { key: 'interface_count', label: t('network.col.interfaces'), sortValue: d => d.interface_count, render: d => d.interface_count },
    { key: 'poll_interval_sec', label: t('network.col.interval'), sortValue: d => d.poll_interval_sec, render: d => `${d.poll_interval_sec}s` },
    ...(handleTest || canManage ? [{
      key: 'actions', label: '', sortable: false, render: d => (
        <div className="flex gap-1 justify-end" onClick={e => e.stopPropagation()}>
          {handleTest && (
            <button className="icon-btn" title={t('network.test')} disabled={testing === d.id} onClick={() => handleTest(d)}>
              {testing === d.id ? <Spinner size={14} /> : <Plug size={14} />}
            </button>
          )}
          {handleWeb && (
            <button className="icon-btn" title={t('network.web')} disabled={webOpening === d.id} onClick={() => handleWeb(d)}>
              {webOpening === d.id ? <Spinner size={14} /> : <Globe size={14} />}
            </button>
          )}
          {canManage && <>
            <button className="icon-btn" title={t('common.edit')} onClick={() => openEdit(d)}><Edit size={14} /></button>
            <button className="icon-btn text-red-400" title={t('common.delete')} onClick={() => setDelConfirm(d)}><Trash2 size={14} /></button>
          </>}
        </div>
      )
    }] : []),
  ];
}
