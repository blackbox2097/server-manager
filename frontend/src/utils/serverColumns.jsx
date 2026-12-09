// src/utils/serverColumns.jsx
// Deljena columns definicija za Servers.jsx i StatusOverview.jsx -- da red
// izgleda IDENTICNO na oba mesta (isti Table komponent, CPU/RAM/Disk kolone
// se poravnavaju). Handleri (navigate, openProcesses, itd.) su OPCIONI --
// kolona koja ih zahteva se izostavlja ako handler nije prosledjen. Npr.
// StatusOverview ne prosledjuje NIJEDAN handler (cross-tenant pregled bez
// akcija) -- klik na ceo red umesto toga prebacuje tenant i navigira.
import React from 'react';
import { Server, ArrowDown, ArrowUp, Cpu, Plug, TerminalSquare, Edit, Trash2, RotateCw, MailX, Globe, ServerCog } from 'lucide-react';
import { StatusBadge, Badge, MetricCell, DiskCell, Spinner, formatUptime, formatNetSpeed } from '../components/ui';
import i18n from '../i18n';   // I18N_V1
import msgT from './msgText';   // I18N_V1

// I18N_V1: none/unknown su kljucevi prevoda (servers.virt.*), ostalo su nazivi proizvoda
export const VIRT_LABELS = {
  none: 'servers.virt.none',
  kvm: 'ProxMox VM',
  vmware: 'ESXi VM',
  microsoft: 'HyperV VM',
  oracle: 'VirtualBox VM',
  xen: 'Xen VM',
  unknown: 'servers.virt.unknown',
};

export const VIRT_COLORS = {
  kvm: 'purple',
  vmware: 'orange',
  microsoft: 'blue',
  oracle: 'gray',
  xen: 'gray',
  unknown: 'gray',
};

export function getServerColumns({
  navigate, openProcesses, handleTest, testing, testResult, restarting,
  openEdit, setDelConfirm, setRestartConfirm,
  canTerminal, canManage,
  webOpening, handleWeb,
} = {}) {
  const t = i18n.t.bind(i18n);   // I18N_V1
  return [
    { key: 'name', label: t('servers.col.server'), render: s => (
      <div>
        <div className="font-medium text-gray-200 flex items-center gap-2">
          {s.name}
          {s.os_type === 'proxmox' && <Badge color="purple">Proxmox</Badge>}
          {s.os_type === 'hyperv' && <Badge color="blue">Hyper-V</Badge>}
          {s.os_type === 'esxi' && <Badge color="orange">ESXi</Badge>}
          {s.is_docker_host && s.os_type === 'linux' && <Badge color="blue">Docker</Badge>}
          {!['proxmox', 'hyperv', 'esxi'].includes(s.os_type) && s.virt_type && s.virt_type !== 'none' && (
            <Badge color={VIRT_COLORS[s.virt_type] || 'gray'}>{t(VIRT_LABELS[s.virt_type] || s.virt_type)}</Badge>
          )}
          {/* VMLINK_V1: hipervizor na kom server radi (rucno povezivanje u formi servera) */}
          {s.vm_host_name && (
            <span title={t('servers.vmOnHost', { vm: s.vm_link_name, host: s.vm_host_name })}
              className={navigate ? 'cursor-pointer' : ''}
              onClick={navigate ? (e => { e.stopPropagation(); navigate(`/servers/${s.vm_host_id}/vms?type=vm`); }) : undefined}>
              <Badge color={{ proxmox: 'purple', hyperv: 'blue', esxi: 'orange' }[s.vm_host_type] || 'gray'}>⤷ {s.vm_host_name}</Badge>
            </span>
          )}
        </div>
        <div className="text-xs text-gray-500">
          {s.ip_address} · {s.os_type === 'windows' ? '🪟 Windows' : s.os_type === 'proxmox' ? `🖥️ ${t('servers.hypervisor')}` : s.os_type === 'hyperv' ? `🖥️ ${t('servers.hypervisor')} (Hyper-V)` : s.os_type === 'esxi' ? `🖥️ ${t('servers.hypervisor')} (ESXi)` : '🐧 Linux'}
        </div>
      </div>
    )},
    ...(navigate ? [{
      key: 'vms', label: 'VM', sortable: false, render: s => (
        ['proxmox', 'hyperv', 'esxi'].includes(s.os_type) ? (
          <div className="flex items-center gap-1.5">
            <button className="btn-secondary text-xs py-1 px-2 flex items-center gap-1.5"
              onClick={() => navigate(`/servers/${s.id}/vms?type=vm`)} title={t('servers.showVms')}>
              <Server size={12} />
              {s.vm_count ?? 0} VM
            </button>
            {s.os_type === 'proxmox' && (
              <button className="btn-secondary text-xs py-1 px-2 flex items-center gap-1.5"
                onClick={() => navigate(`/servers/${s.id}/vms?type=container`)} title={t('servers.showContainers')}>
                <Server size={12} />
                {s.container_count ?? 0} LXC
              </button>
            )}
          </div>
        ) : s.is_docker_host ? (
          <button className="btn-secondary text-xs py-1 px-2 flex items-center gap-1.5"
            onClick={() => navigate(`/servers/${s.id}/vms?type=container`)} title={t('servers.showContainers')}>
            <Server size={12} />
            {t('servers.containers', { count: s.container_count ?? 0 })}
          </button>
        ) : null
      )
    }] : []),
    // NSRV_WARN_V1: razlog upozorenja ispod statusa + oznaka utisanog mejla
    { key: 'status', label: t('servers.col.status'),   sortKey: 'status', render: s => (
      <div>
        <div className="flex items-center gap-1.5">
          <StatusBadge status={s.status} />
          {s.email_alerts === false && (
            <span title={t('servers.emailOff')}><MailX size={13} className="text-gray-500" /></span>
          )}
        </div>
        {s.status === 'warning' && s.last_error && (
          <div className="text-[11px] text-yellow-500/80 mt-0.5 max-w-[14rem] truncate" title={msgT(s.last_error)}>{msgT(s.last_error)}</div>
        )}
      </div>
    )},
    // COLRESIZE_V4: stretch -- trake se sire sa kolonom
    { key: 'cpu',    stretch: true, label: 'CPU',       sortValue: s => s.cpu_percent, render: s => <MetricCell value={s.cpu_percent}  label="CPU"  /> },
    { key: 'ram',    stretch: true, label: 'RAM',       sortValue: s => s.ram_percent, render: s => <MetricCell value={s.ram_percent}  label="RAM"  /> },
    { key: 'disk',   stretch: true, label: 'Disk',      sortValue: s => s.disk_percent, render: s => <DiskCell value={s.disk_percent} disks={s.disks} /> },
    { key: 'uptime', label: 'Uptime',    sortValue: s => s.uptime_seconds, render: s => <span className="text-xs text-gray-500">{formatUptime(s.uptime_seconds)}</span> },
    { key: 'net',    label: t('servers.col.network'),     sortable: false, render: s => (
      <div className="text-xs text-gray-500 space-y-0.5">
        <div className="flex items-center gap-1">
          <ArrowDown size={10} className="text-green-500" />
          {formatNetSpeed(s.net_rx_kbps)}
        </div>
        <div className="flex items-center gap-1">
          <ArrowUp size={10} className="text-blue-500" />
          {formatNetSpeed(s.net_tx_kbps)}
        </div>
      </div>
    )},
    ...(openProcesses ? [{
      key: 'procs',  label: t('servers.col.processes'),   sortable: false, render: s => (
        s.os_type === 'proxmox' ? null : (
          <button
            className="text-xs text-gray-500 hover:text-brand-400 hover:underline flex items-center gap-1 transition-colors disabled:cursor-not-allowed disabled:no-underline disabled:hover:text-gray-500"
            onClick={() => openProcesses(s)}
            disabled={s.process_count == null}
            title={s.process_count == null ? t('common.noData') : t('servers.showProcesses')}>
            <Cpu size={11} />
            {s.process_count ?? '—'}
          </button>
        )
      )
    }] : []),
    ...(handleTest ? [{
      key: 'test',   label: t('servers.col.connection'), sortable: false, render: s => (
        <div className="flex flex-col items-start gap-1">
          <div className="flex items-center gap-2">
            <button className="btn-ghost text-xs py-1 px-2"
              onClick={() => handleTest(s)} disabled={testing === s.id}>
              {testing === s.id ? <Spinner size={12} /> : <Plug size={12} />}
              <span className="ml-1">Test</span>
            </button>
            {testResult?.[s.id] && (
              <span title={testResult[s.id].error || ''}>
                <Badge color={testResult[s.id].ok ? 'green' : 'red'}>
                  {testResult[s.id].ok
                    ? (testResult[s.id].via === 'fallback' ? '✓ OK · fallback' : '✓ OK')
                    : '✗ Fail'}
                </Badge>
              </span>
            )}
          </div>
          {/* WINRM_FB_V1: SSH nedostupan, server radi preko WinRM rezerve */}
          {s.conn_via === 'fallback' && s.status !== 'offline' && (
            <span title={t('servers.fallbackTitle')}>
              <Badge color="orange">fallback</Badge>
            </span>
          )}
        </div>
      )
    }] : []),
    ...(canTerminal && navigate ? [{
      key: 'terminal', label: '', sortable: false, render: s => (
        s.os_type === 'proxmox' ? null : (
          <button className="btn-ghost py-1 px-2 text-brand-400 hover:text-brand-300"
            onClick={() => navigate(`/servers/${s.id}/terminal`)} title={t('servers.openTerminal')}>
            <TerminalSquare size={14} />
          </button>
        )
      )
    }] : []),
    ...(canManage ? [{
      key: 'actions', label: '', sortable: false, render: s => (
        <div className="flex items-center gap-1">
          {s.os_type !== 'proxmox' && (
            <button className="btn-ghost py-1 px-2 text-yellow-500 hover:text-yellow-400"
              onClick={() => setRestartConfirm(s)} disabled={restarting === s.id} title={t('servers.restart')}>
              {restarting === s.id ? <Spinner size={14} /> : <RotateCw size={14} />}
            </button>
          )}
          {/* WEBPROXY_SRV_V1: web servera i iLO/iDRAC kroz Server Manager */}
          {handleWeb && (['proxmox', 'esxi'].includes(s.os_type) || s.web_scheme || s.web_port) && (
            <button className="btn-ghost py-1 px-2 text-purple-400 hover:text-purple-300"
              onClick={() => handleWeb(s, 'server')} disabled={webOpening === `${s.id}:server`}
              title={t('servers.webServer')}>
              {webOpening === `${s.id}:server` ? <Spinner size={14} /> : <Globe size={14} />}
            </button>
          )}
          {handleWeb && s.mgmt_ip && (
            <button className="btn-ghost py-1 px-2 text-sky-400 hover:text-sky-300"
              onClick={() => handleWeb(s, 'mgmt')} disabled={webOpening === `${s.id}:mgmt`}
              title={t('servers.webMgmt', { ip: s.mgmt_ip })}>
              {webOpening === `${s.id}:mgmt` ? <Spinner size={14} /> : <ServerCog size={14} />}
            </button>
          )}
          <button className="btn-ghost py-1 px-2" onClick={() => openEdit(s)} title={t('common.edit')}>
            <Edit size={14} />
          </button>
          <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400"
            onClick={() => setDelConfirm(s)} title={t('common.delete')}>
            <Trash2 size={14} />
          </button>
        </div>
      )
    }] : []),
  ];
}
