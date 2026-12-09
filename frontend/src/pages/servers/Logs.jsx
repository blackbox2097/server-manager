// src/pages/servers/Logs.jsx
import React, { useState, useEffect, useCallback } from 'react';
import {
  FileText, Search, Download, ChevronDown, ChevronUp,
  CheckCircle2, XCircle, Filter, X
} from 'lucide-react';
import clsx from 'clsx';
import api from '../../services/api';
import useAuthStore from '../../store/authStore';
import { Spinner, Empty, Select } from '../../components/ui';
import { useTranslation } from 'react-i18next';   // I18N_V1
import i18n, { dateLocale } from '../../i18n';
import msgT from '../../utils/msgText';   // I18N_V1

// I18N_V1: nazivi stanja iz prevoda (ups.status.*, status.*)
const upsSt = (st) => (['online', 'on_battery', 'low_battery', 'warning', 'offline', 'unknown'].includes(st) ? i18n.t(`ups.status.${st}`) : st);
const st = (s) => (['online', 'warning', 'offline', 'unknown'].includes(s) ? i18n.t(`status.${s}`) : s);
// "bio u stanju ..." (samo warning/offline)
const wasState = (from) => i18n.t(`status.${from === 'warning' ? 'warning' : 'offline'}`);

// I18N_V1: label je kljuc prevoda (logs.cat.*)
const CATEGORIES = [
  { label: 'all',       prefix: ''               },
  { label: 'servers',   prefix: 'server.'        },
  { label: 'network',   prefix: 'networkdevice.' },
  { label: 'ups',       prefix: 'ups.'           },
  { label: 'nas',       prefix: 'nas.'           },
  { label: 'patching',  prefix: 'patch.'         },
  { label: 'scripts',   prefix: 'script.'        },
  { label: 'schedules', prefix: 'schedule.'      },
  { label: 'auth',      prefix: 'auth.'          },
  { label: 'terminal',  prefix: 'terminal.'      },
  { label: 'sshkeys',   prefix: 'sshkey.'        },
  { label: 'tenants',   prefix: 'tenant.'        },
];

// I18N_V1: nazivi akcija su u logs.action.<oblast>.<akcija> (isti oblik kao kod akcije u bazi)
export function actionLabel(action, details) {
  if (action === 'script.execute' && ['cancelled', 'failed', 'timeout'].includes(details?.status)) {
    return i18n.t(`logs.scriptStatus.${details.status}`);
  }
  return i18n.t(`logs.action.${action}`, { defaultValue: action });
}

function formatDuration(seconds) {
  if (seconds == null) return null;
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}min` : `${hrs}h`;
}

function detailsSummary(log) {
  const t = i18n.t.bind(i18n);   // I18N_V1
  const d = log.details;
  if (!d) return null;
  if (log.action === 'script.execute') {
    const servers = (d.serverNames || []).join(', ');
    return (
      <>
        {servers && <div className="truncate">{t('logs.d.server', { count: d.serverNames?.length || 1 })}: {servers}</div>}
        {d.contentPreview && <div className="truncate font-mono text-gray-600">$ {d.contentPreview}</div>}
      </>
    );
  }
  // Pocetak problema — upozorenje ili nedostupnost, sa konkretnim vrednostima resursa
  if (log.action === 'server.status_warning' || log.action === 'server.status_offline') {
    const parts = [];
    if (d.cpuPercent  != null) parts.push(`CPU ${Math.round(d.cpuPercent)}%`);
    if (d.ramPercent  != null) parts.push(`RAM ${Math.round(d.ramPercent)}%`);
    if (d.diskPercent != null) parts.push(`Disk ${Math.round(d.diskPercent)}%`);
    return (
      <>
        {d.name && <div className="truncate">{t('logs.d.server', { count: 1 })}: {d.name}</div>}
        {parts.length > 0 && <div className="truncate text-gray-600">{parts.join(' · ')}</div>}
      </>
    );
  }
  // Kraj problema — oporavak, sa trajanjem incidenta ako je poznato
  if (log.action === 'server.recovery' || (log.action === 'server.status_online' && d.from && d.from !== 'unknown')) {
    const duration = formatDuration(d.durationSeconds);
    return (
      <>
        {d.name && <div className="truncate">{t('logs.d.server', { count: 1 })}: {d.name}{t('logs.d.wasIn', { state: wasState(d.from) })}</div>}
        {duration && <div className="truncate text-gray-600">{t('logs.d.duration', { d: duration })}</div>}
      </>
    );
  }
  if (log.action.startsWith('container.')) {
    const was = (d.from === 'warning' || d.from === 'offline') ? wasState(d.from) : null;
    return (
      <>
        {d.container && <div className="truncate">{t('logs.d.container')}: {d.container}{d.stack ? ` (stack: ${d.stack})` : ''}</div>}
        {d.state && <div className="truncate text-gray-600">{t('logs.d.state')}: {d.state}</div>}
        {log.action === 'container.recovery' && was && <div className="truncate text-gray-600">{t('logs.d.wasInPlain', { state: was })}</div>}
      </>
    );
  }
  if (log.action === 'server.docker_container_monitor' || log.action === 'server.docker_stack_monitor') {
    const what = log.action === 'server.docker_stack_monitor' ? t('logs.d.stackLabel', { name: d.stack }) : t('logs.d.containerLabel', { name: d.container });
    return <div className="truncate">{what} — {t('logs.d.monitoring', { state: t(d.enabled ? 'logs.d.on' : 'logs.d.off') })}</div>;
  }
  if (log.action.startsWith('server.status_') && d.name) {
    return <div className="truncate">{t('logs.d.server', { count: 1 })}: {d.name} ({st(d.from)} → {st(d.to)})</div>;
  }
  if (log.action === 'networkdevice.status_warning' || log.action === 'networkdevice.status_offline') {
    return (
      <>
        {d.name && <div className="truncate">{t('logs.d.device')}: {d.name}</div>}
      </>
    );
  }
  if (log.action === 'networkdevice.recovery' || (log.action === 'networkdevice.status_online' && d.from && d.from !== 'unknown')) {
    return (
      <>
        {d.name && <div className="truncate">{t('logs.d.device')}: {d.name}{t('logs.d.wasIn', { state: wasState(d.from) })}</div>}
      </>
    );
  }
  if (log.action.startsWith('nas.') && d.name) {   // NAS_V1
    const txt = d.text || msgT(d.reason) || (d.host ? `(${d.host})` : '');
    const trans = d.from ? ` (${st(d.from)} → ${st(d.to)})` : '';
    return <div className="truncate">NAS: {d.name}{trans}{txt && log.action !== 'nas.recovery' ? ` — ${txt}` : ''}</div>;
  }
  if (log.action === 'ups.power_blip' && d.name) {
    return <div className="truncate">UPS: {d.name} — {t('logs.d.outageShort', { start: d.start, end: d.end })}{d.duration != null ? ` (${d.duration} s)` : ''}</div>;
  }
  if (log.action === 'ups.event' && d.name) {
    return <div className="truncate">UPS: {d.name} — {d.event}{d.at ? ` (${d.at})` : ''}</div>;
  }
  if ((log.action.startsWith('ups.status_') || log.action === 'ups.recovery') && d.name) {
    return (
      <div className="truncate">
        UPS: {d.name}{d.from ? ` (${upsSt(d.from)} → ${upsSt(d.to)})` : ''}
        {d.reason && log.action !== 'ups.recovery' ? ` — ${msgT(d.reason)}` : ''}
      </div>
    );
  }
  if (['ups.create', 'ups.update', 'ups.delete'].includes(log.action) && d.name) {
    return <div className="truncate">UPS: {d.name}{d.host ? ` (${d.host})` : ''}</div>;
  }
  if (log.action === 'patch.schedule_saved' && d.name) {
    return <div className="truncate">{d.name} — {d.action}{d.autoReboot ? ' + restart' : ''} · {d.cron}{d.server ? t('logs.d.onlyServer', { name: d.server }) : ''}</div>;
  }
  if (log.action === 'patch.schedule_toggled' && d.name) {
    return <div className="truncate">{d.name} — {t(d.active ? 'logs.d.activated' : 'logs.d.paused')}</div>;
  }
  if (log.action === 'patch.automation_changed' && d.name) {
    return <div className="truncate">{t('logs.d.server', { count: 1 })}: {d.name} — {t(d.off ? 'logs.d.noAutoPatch' : 'logs.d.autoPatchOn')}</div>;
  }
  if (log.action.startsWith('patch.') && d.name) {
    return <div className="truncate">{t('logs.d.server', { count: 1 })}: {d.name}{d.count != null ? t('logs.d.packages', { count: d.count }) : ''}{d.security ? t('logs.d.security', { count: d.security }) : ''}{d.rebootRequired ? t('logs.d.needReboot') : ''}{d.downtimeSec != null ? t('logs.d.downFor', { sec: d.downtimeSec }) : ''}{d.autoReboot ? t('logs.d.withAutoReboot') : ''}{d.error ? ` — ${msgT(d.error)}` : ''}</div>;
  }
  if (log.action === 'server.web_open' && d.name) {
    return <div className="truncate">{t('logs.d.server', { count: 1 })}: {d.name}{d.kind === 'mgmt' ? ' — iLO/iDRAC' : ''}{d.target ? ` (${d.target})` : ''}</div>;
  }
  if (log.action === 'networkdevice.web_open' && d.name) {
    return <div className="truncate">{t('logs.d.device')}: {d.name}{d.target ? ` (${d.target})` : ''}</div>;
  }
  if (['networkdevice.create', 'networkdevice.update', 'networkdevice.delete'].includes(log.action) && d.name) {
    return <div className="truncate">{t('logs.d.device')}: {d.name}</div>;
  }
  if (['server.create', 'server.update', 'server.delete', 'server.restart', 'server.conn_fallback', 'server.conn_restored'].includes(log.action) && d.name) {
    return <div className="truncate">{t('logs.d.server', { count: 1 })}: {d.name}{d.ipAddress ? ` (${d.ipAddress})` : ''}</div>;
  }
  if (log.action.startsWith('schedule.') && d.name) {
    return <div className="truncate">{t('logs.d.schedule')}: {d.name}{d.category ? ` (${d.category})` : ''}</div>;
  }
  if (log.action.startsWith('script.') && log.action !== 'script.execute' && d.name) {
    return <div className="truncate">{t('logs.d.script')}: {d.name}</div>;
  }
  return null;
}

function detailsExpanded(log) {
  const t = i18n.t.bind(i18n);   // I18N_V1
  const d = log.details;
  if (!d) return null;

  if (log.action === 'server.status_warning' || log.action === 'server.status_offline') {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.name && <div>{t('logs.d.server', { count: 1 })}: <span className="text-gray-300">{d.name}</span></div>}
        {(d.from || d.to) && (
          <div>{t('logs.d.status')}: {st(d.from)} -&gt; {st(d.to)}</div>
        )}
        {d.cpuPercent != null && (
          <div className={d.cpuPercent >= 90 ? 'text-red-400 font-medium' : ''}>
            CPU: {Math.round(d.cpuPercent)}%{d.cpuPercent >= 90 ? t('logs.d.thresholdExceeded') : ''}
          </div>
        )}
        {d.ramPercent != null && (
          <div className={d.ramPercent >= 90 ? 'text-red-400 font-medium' : ''}>
            RAM: {Math.round(d.ramPercent)}%{d.ramPercent >= 90 ? t('logs.d.thresholdExceeded') : ''}
          </div>
        )}
        {d.diskPercent != null && (
          <div className={d.diskPercent >= 90 ? 'text-red-400 font-medium' : ''}>
            Disk: {Math.round(d.diskPercent)}%{d.diskPercent >= 90 ? t('logs.d.thresholdExceeded') : ''}
          </div>
        )}
      </div>
    );
  }

  if (log.action === 'server.recovery' || (log.action === 'server.status_online' && d.from && d.from !== 'unknown')) {
    const duration = formatDuration(d.durationSeconds);
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.name && (
          <div>
            {t('logs.d.server', { count: 1 })}: <span className="text-gray-300">{d.name}</span>
            {d.from && t('logs.d.wasIn', { state: wasState(d.from) })}
          </div>
        )}
        {duration && <div>{t('logs.d.duration', { d: duration })}</div>}
      </div>
    );
  }

  if (log.action.startsWith('container.')) {
    const duration = formatDuration(d.durationSeconds);
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.container && <div>{t('logs.d.container')}: <span className="text-gray-300">{d.container}</span></div>}
        {d.stack && <div>Stack: {d.stack}</div>}
        {(d.from || d.to) && <div>{t('logs.d.status')}: {st(d.from)} -&gt; {st(d.to)}</div>}
        {d.state && <div>{t('logs.d.state')}: {d.state}</div>}
        {duration && <div>{t('logs.d.duration', { d: duration })}</div>}
      </div>
    );
  }

  if (log.action === 'server.docker_container_monitor' || log.action === 'server.docker_stack_monitor') {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.stack && <div>Stack: <span className="text-gray-300">{d.stack}</span></div>}
        {d.container && <div>{t('logs.d.container')}: <span className="text-gray-300">{d.container}</span></div>}
        <div>{t('logs.d.monitoringLabel', { state: t(d.enabled ? 'logs.d.on' : 'logs.d.off') })}</div>
      </div>
    );
  }

  if (log.action === 'script.execute') {
    const servers = (d.serverNames || []).join(', ');
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.scriptName && <div>{t('logs.d.script')}: <span className="text-gray-300">{msgT(d.scriptName)}</span></div>}
        {servers && <div>{t('logs.d.server', { count: d.serverNames?.length || 1 })}: {servers}</div>}
        {(d.successCount != null || d.errorCount != null) && (
          <div>
            {t('logs.d.result')}: <span className="text-green-400">{t('logs.d.ok', { count: d.successCount ?? 0 })}</span>
            {d.errorCount > 0 && <span className="text-red-400">{t('logs.d.notOk', { count: d.errorCount })}</span>}
          </div>
        )}
        {d.contentPreview && (
          <div className="font-mono text-gray-500 whitespace-pre-wrap break-all mt-1">$ {d.contentPreview}</div>
        )}
      </div>
    );
  }

  if (['server.create', 'server.update', 'server.delete', 'server.restart', 'server.conn_fallback', 'server.conn_restored'].includes(log.action) && d.name) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>{t('logs.d.server', { count: 1 })}: <span className="text-gray-300">{d.name}</span></div>
        {d.ipAddress && <div>{t('logs.d.ipAddress')}: {d.ipAddress}</div>}
        {d.osType && <div>{t('logs.d.osType')}: {d.osType}</div>}
      </div>
    );
  }

  if (log.action.startsWith('server.status_') && d.name) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>{t('logs.d.server', { count: 1 })}: <span className="text-gray-300">{d.name}</span> ({st(d.from)} -&gt; {st(d.to)})</div>
      </div>
    );
  }
  if (log.action === 'networkdevice.status_warning' || log.action === 'networkdevice.status_offline' || log.action === 'networkdevice.recovery' || log.action === 'networkdevice.status_online') {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.name && <div>{t('logs.d.device')}: <span className="text-gray-300">{d.name}</span></div>}
        {(d.from || d.to) && (
          <div>{t('logs.d.status')}: {st(d.from)} -&gt; {st(d.to)}</div>
        )}
      </div>
    );
  }
  if (log.action.startsWith('nas.') && d.name) {   // NAS_V1
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>NAS: <span className="text-gray-300">{d.name}</span></div>
        {d.host && <div>{t('logs.d.address')}: <span className="text-gray-300">{d.host}</span></div>}
        {(d.from || d.to) && <div>{t('logs.d.status')}: {st(d.from)} -&gt; {st(d.to)}</div>}
        {d.reason && <div>{t('logs.d.reason')}: <span className="text-gray-300">{msgT(d.reason)}</span></div>}
        {d.text && <div>{t('logs.d.alarm', { level: d.level, event: d.one_shot ? t('logs.d.eventSuffix') : '' })}<span className="text-gray-300 whitespace-pre-line">{d.text}</span></div>}
        {d.at && <div>{t('logs.d.timeNas')}: <span className="text-gray-300">{new Date(d.at).toLocaleString(dateLocale())}</span></div>}
      </div>
    );
  }
  if (log.action.startsWith('ups.') && (d.name || d.from || d.event)) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.name && <div>UPS: <span className="text-gray-300">{d.name}</span></div>}
        {d.host && <div>{t('logs.d.sourceAddress')}: <span className="text-gray-300">{d.host}</span></div>}
        {(d.from || d.to) && (
          <div>{t('logs.d.status')}: {upsSt(d.from)} -&gt; {upsSt(d.to)}</div>
        )}
        {d.reason && <div>{t('logs.d.reason')}: <span className="text-gray-300">{msgT(d.reason)}</span></div>}
        {d.event && <div>{t('logs.d.event')}: <span className="text-gray-300">{d.event}</span>{d.type ? ` (${d.type})` : ''}</div>}
        {d.at && <div>{t('logs.d.timeSource')}: <span className="text-gray-300">{d.at}</span></div>}
        {d.start && <div>{t('logs.d.outage')}: <span className="text-gray-300">{d.start} – {d.end}</span>{d.duration != null ? ` (${d.duration} s)` : ''}</div>}
      </div>
    );
  }
  if ((log.action === 'networkdevice.web_open' || log.action === 'server.web_open') && d.name) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>{log.action === 'server.web_open' ? t('logs.d.server', { count: 1 }) : t('logs.d.device')}: <span className="text-gray-300">{d.name}</span>{d.kind === 'mgmt' ? ' (iLO/iDRAC)' : ''}</div>
        {d.target && <div>{t('logs.d.address')}: <span className="text-gray-300">{d.target}</span></div>}
        {d.proxyPort && <div>{t('logs.d.proxyPort')}: <span className="text-gray-300">{d.proxyPort}</span></div>}
      </div>
    );
  }
  if (['networkdevice.create', 'networkdevice.update', 'networkdevice.delete'].includes(log.action) && d.name) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>{t('logs.d.device')}: <span className="text-gray-300">{d.name}</span></div>
      </div>
    );
  }

  if (log.action.startsWith('schedule.') && d.name) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>{t('logs.d.schedule')}: <span className="text-gray-300">{d.name}</span></div>
        {d.category && <div>{t('logs.d.category')}: {d.category}</div>}
        {d.cron && <div>Cron: <span className="font-mono">{d.cron}</span></div>}
        {d.once && <div>{t('logs.d.once')}: {new Date(d.once).toLocaleString(dateLocale())}</div>}
        {d.active !== undefined && <div>{t('logs.d.active')}: {t(d.active ? 'logs.d.yes' : 'logs.d.no')}</div>}
      </div>
    );
  }

  if (log.action.startsWith('script.') && log.action !== 'script.execute' && d.name) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>{t('logs.d.script')}: <span className="text-gray-300">{d.name}</span></div>
      </div>
    );
  }

  return null;
}

export function LogRow({ log, showTenant = false }) {
  const { t } = useTranslation();   // I18N_V1 (ponovo iscrtavanje pri promeni jezika)
  const [expanded, setExpanded] = useState(false);
  const hasDetails = log.details && Object.keys(log.details).length > 0;
  const summary = detailsSummary(log);

  return (
    <div className="border-b border-gray-800/50">
      <div className="flex items-center gap-3 px-4 py-2.5 hover:bg-gray-800/30 transition-colors">
        <span className={log.success ? 'text-green-500' : 'text-red-500'} title={log.success ? t('logs.success') : t('logs.failure')}>
          {log.success ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-200">{actionLabel(log.action, log.details)}</span>
            {showTenant && log.tenant_name && <span className="badge-gray text-xs">{log.tenant_name}</span>}
          </div>
          {summary && <div className="text-xs text-gray-500 mt-0.5">{summary}</div>}
          <div className="text-xs text-gray-500 mt-0.5">
            {log.username || t('logs.system')} {log.ip_address && `· ${log.ip_address}`}
            {log.error_message && <span className="text-red-500"> · {msgT(log.error_message)}</span>}
          </div>
        </div>
        <span className="text-xs text-gray-600 flex-shrink-0">
          {new Date(log.occurred_at).toLocaleString(dateLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
        </span>
        {hasDetails && (
          <button className="text-gray-600 hover:text-gray-400 flex-shrink-0" onClick={() => setExpanded(e => !e)}>
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        )}
      </div>
      {expanded && hasDetails && (
        <div className="px-4 pb-3 pl-10">
          {detailsExpanded(log) || (
            <pre className="text-xs text-gray-500 bg-gray-900 rounded-lg p-2 overflow-x-auto">
              {JSON.stringify(log.details, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export default function Logs() {
  const { activeTenant } = useAuthStore();
  const tenantId = activeTenant?.id;
  const { t } = useTranslation();   // I18N_V1

  const [logs,     setLogs]     = useState([]);
  const [loading,  setLoading]  = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore,  setHasMore]  = useState(true);

  const [category, setCategory] = useState('');
  const [successFilter, setSuccessFilter] = useState(''); // '', 'true', 'false'
  const [search,   setSearch]   = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo,   setDateTo]   = useState('');
  const [showFilters, setShowFilters] = useState(false);

  const PAGE_SIZE = 50;

  const buildParams = (offset) => {
    const p = new URLSearchParams();
    if (category)      p.set('action', category);
    if (successFilter) p.set('success', successFilter);
    if (search)         p.set('search', search);
    if (dateFrom)        p.set('dateFrom', dateFrom);
    if (dateTo)          p.set('dateTo', dateTo + 'T23:59:59');
    p.set('limit', PAGE_SIZE);
    p.set('offset', offset);
    return p;
  };

  const fetchLogs = useCallback(async (reset = true) => {
    if (!tenantId) return;
    reset ? setLoading(true) : setLoadingMore(true);
    try {
      const offset = reset ? 0 : logs.length;
      const { data } = await api.get(`/tenants/${tenantId}/logs?${buildParams(offset)}`);
      setLogs(prev => reset ? data : [...prev, ...data]);
      setHasMore(data.length === PAGE_SIZE);
    } catch {}
    setLoading(false);
    setLoadingMore(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, category, successFilter, search, dateFrom, dateTo]);

  useEffect(() => { fetchLogs(true); }, [tenantId, category, successFilter, dateFrom, dateTo]); // eslint-disable-line

  // debounce za slobodan tekst pretragu
  useEffect(() => {
    const tm = setTimeout(() => fetchLogs(true), 400);
    return () => clearTimeout(tm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    setExporting(true);
    try {
      const params = buildParams(0);
      params.delete('limit'); params.delete('offset');
      const res = await api.get(`/tenants/${tenantId}/logs/export?${params}`, { responseType: 'blob' });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${t('logs.exportFile')}_${activeTenant?.name || tenantId}_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      alert(t('logs.exportFailed'));
    } finally {
      setExporting(false);
    }
  };

  const activeFilterCount = [category, successFilter, search, dateFrom, dateTo].filter(Boolean).length;
  const clearFilters = () => { setCategory(''); setSuccessFilter(''); setSearch(''); setDateFrom(''); setDateTo(''); };

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">{t('common.selectTenant')}</div>;

  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-10 py-2 space-y-4 page-bar">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-gray-100 flex items-center gap-2">
            <FileText size={18} /> {t('logs.title')}
          </h1>
          <p className="text-sm text-gray-500">{t('logs.subtitle', { tenant: activeTenant?.name })}</p>
        </div>
        <button className="btn-secondary glass" onClick={handleExport} disabled={exporting}>
          {exporting ? <Spinner size={14} /> : <><Download size={14} /> {t('logs.exportCsv')}</>}
        </button>
      </div>

      {/* Kategorije */}
      <div className="flex flex-wrap gap-1.5">
        {CATEGORIES.map(c => (
          <button key={c.label} type="button"
            className={clsx('text-xs px-2.5 py-1 rounded-md border transition-colors',
              category === c.prefix
                ? 'bg-brand-900/50 border-brand-700 text-brand-300'
                : 'bg-gray-800 border-gray-700 text-gray-400 hover:bg-gray-700')}
            onClick={() => setCategory(c.prefix)}>
            {t(`logs.cat.${c.label}`)}
          </button>
        ))}
      </div>

      {/* Napredni filteri */}
      <div className="card p-0 overflow-hidden">
        <button
          className="w-full flex items-center justify-between px-4 py-2.5 text-sm text-gray-400 hover:bg-gray-800/30"
          onClick={() => setShowFilters(v => !v)}>
          <span className="flex items-center gap-2">
            <Filter size={14} /> {t('logs.advanced')}
            {activeFilterCount > 0 && <span className="badge-gray text-xs">{activeFilterCount}</span>}
          </span>
          {showFilters ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {showFilters && (
          <div className="border-t border-gray-800 p-4 grid grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <label className="label">{t('logs.search')}</label>
              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-2.5 text-gray-600" />
                <input className="input pl-7" placeholder={t('logs.searchPh')}
                  value={search} onChange={e => setSearch(e.target.value)} />
              </div>
            </div>
            <div>
              <label className="label">{t('logs.status')}</label>
              <Select className="input" value={successFilter} onChange={e => setSuccessFilter(e.target.value)}>
                <option value="">{t('logs.all')}</option>
                <option value="true">{t('logs.success')}</option>
                <option value="false">{t('logs.failure')}</option>
              </Select>
            </div>
            <div>
              <label className="label">{t('logs.dateFrom')}</label>
              <input className="input" type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
            </div>
            <div>
              <label className="label">{t('logs.dateTo')}</label>
              <input className="input" type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} />
            </div>
            {activeFilterCount > 0 && (
              <button className="btn-ghost text-xs col-span-2 md:col-span-4 justify-center" onClick={clearFilters}>
                <X size={13} /> {t('logs.clear')}
              </button>
            )}
          </div>
        )}
      </div>
      </div>

      {/* Lista */}
      {loading ? (
        <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>
      ) : logs.length === 0 ? (
        <Empty icon={FileText} title={t('logs.emptyTitle')} subtitle={t('logs.emptySubtitle')} />
      ) : (
        <div className="card p-0 overflow-hidden">
          {logs.map(log => <LogRow key={log.id} log={log} />)}
          {hasMore && (
            <div className="p-3 flex justify-center border-t border-gray-800">
              <button className="btn-secondary text-sm" onClick={() => fetchLogs(false)} disabled={loadingMore}>
                {loadingMore ? <Spinner size={14} /> : t('logs.loadMore')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
