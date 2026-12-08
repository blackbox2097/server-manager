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

const UPS_STATUS_LABELS = {
  online: 'Online', on_battery: 'Na bateriji', low_battery: 'Prazna baterija',
  warning: 'Upozorenje', offline: 'Offline', unknown: 'Nepoznato',
};

const CATEGORIES = [
  { label: 'Sve',        prefix: ''            },
  { label: 'Serveri',    prefix: 'server.'      },
  { label: 'Mrežni uređaji', prefix: 'networkdevice.' },
  { label: 'UPS', prefix: 'ups.' },
  { label: 'NAS', prefix: 'nas.' },
  { label: 'Patching', prefix: 'patch.' },
  { label: 'Skripte',    prefix: 'script.'      },
  { label: 'Zakazivanje',prefix: 'schedule.'    },
  { label: 'Prijave',    prefix: 'auth.'        },
  { label: 'Terminal',   prefix: 'terminal.'    },
  { label: 'SSH kljucevi', prefix: 'sshkey.'    },
  { label: 'Tenant/Korisnici', prefix: 'tenant.' },
];

export function actionLabel(action, details) {
  if (action === 'script.execute' && details?.status) {
    const statusMap = {
      cancelled: 'Skripta otkazana',
      failed: 'Skripta neuspesna',
      timeout: 'Skripta istekla (timeout)',
    };
    if (statusMap[details.status]) return statusMap[details.status];
  }
  const map = {
    'auth.login': 'Prijava', 'auth.login_failed': 'Neuspela prijava',
    'auth.logout': 'Odjava', 'auth.password_change': 'Promena lozinke',
    'server.create': 'Server dodat', 'server.update': 'Server izmenjen', 'server.delete': 'Server obrisan',
    'server.restart': 'Server restartovan',
    'server.conn_fallback': 'SSH nedostupan -- prelazak na WinRM fallback',  // WINRM_FB_V1
    'server.conn_restored': 'SSH ponovo dostupan -- kraj WinRM fallback-a',
    'server.status_warning': 'Upozorenje počelo', 'server.status_offline': 'Server nedostupan',
    'server.status_online': 'Server online', 'server.recovery': 'Server se oporavio',
    'container.status_offline': 'Kontejner nedostupan',
    'container.status_warning': 'Kontejner nezdrav ili se restartuje',
    'container.recovery': 'Kontejner ponovo radi',
    'server.docker_container_monitor': 'Praćenje kontejnera promenjeno',
    'server.docker_stack_monitor': 'Praćenje stack-a promenjeno',
    'networkdevice.web_open': 'Otvoren web interfejs',
    'server.web_open': 'Otvoren web interfejs servera',
    'patch.check': 'Provera ažuriranja', 'patch.started': 'Ažuriranje pokrenuto',
    'patch.apply_requested': 'Zatraženo ažuriranje (čeka odobrenje)', 'patch.approved': 'Ažuriranje odobreno',
    'patch.rejected': 'Ažuriranje odbijeno', 'patch.cancelled': 'Provera/zahtev otkazan',
    'patch.completed': 'Ažuriranje završeno', 'patch.failed': 'Ažuriranje neuspešno',
    'patch.reboot_requested': 'Zatražen restart (patching)', 'patch.reboot_approved': 'Restart odobren',
    'patch.reboot_rejected': 'Restart odbijen', 'patch.reboot_cancelled': 'Zahtev za restart otkazan',
    'patch.reboot_started': 'Restart pokrenut (patching)', 'patch.reboot_done': 'Server se vratio posle restarta',
    'patch.reboot_failed': 'Restart neuspešan',
    'patch.schedule_saved': 'Zakazani patching sačuvan', 'patch.schedule_deleted': 'Zakazani patching obrisan',
    'patch.schedule_toggled': 'Zakazani patching uključen/pauziran', 'patch.schedule_run_now': 'Zakazani patching pokrenut ručno',
    'patch.automation_changed': 'Automatski patching za server izmenjen',
    'networkdevice.create': 'Mrežni uređaj dodat', 'networkdevice.update': 'Mrežni uređaj izmenjen', 'networkdevice.delete': 'Mrežni uređaj obrisan',
    'networkdevice.status_warning': 'Upozorenje počelo', 'networkdevice.status_offline': 'Mrežni uređaj nedostupan',
    'networkdevice.status_online': 'Mrežni uređaj online', 'networkdevice.recovery': 'Mrežni uređaj se oporavio',
    'ups.create': 'UPS dodat', 'ups.update': 'UPS izmenjen', 'ups.delete': 'UPS obrisan',
    'ups.status_on_battery': 'UPS na bateriji', 'ups.status_low_battery': 'UPS — prazna baterija',
    'ups.status_offline': 'UPS nedostupan', 'ups.status_warning': 'Upozorenje na UPS-u',
    'ups.status_online': 'UPS online', 'ups.recovery': 'UPS se oporavio',
    'nas.create': 'NAS dodat', 'nas.update': 'NAS izmenjen', 'nas.delete': 'NAS obrisan',
    'nas.status_warning': 'Upozorenje na NAS-u', 'nas.status_offline': 'NAS nedostupan',
    'nas.status_online': 'NAS online', 'nas.recovery': 'NAS se oporavio',
    'nas.pool_problem': 'NAS — problem sa pool-om', 'nas.pool_ok': 'NAS — pool ponovo ispravan',
    'nas.alert': 'NAS — alarm sa uređaja',
    'ups.event': 'UPS događaj', 'ups.power_blip': 'UPS — kratak prekid napajanja',
    'script.create': 'Skripta dodata', 'script.update': 'Skripta izmenjena', 'script.delete': 'Skripta obrisana',
    'script.execute': 'Skripta izvrsena',
    'schedule.create': 'Zakazivanje dodato', 'schedule.update': 'Zakazivanje izmenjeno',
    'schedule.delete': 'Zakazivanje obrisano', 'schedule.toggle': 'Zakazivanje pauzirano/aktivirano',
    'schedule.run_now': 'Zakazivanje pokrenuto ručno',  // SCHED_UNIFIED_V1
    'terminal.connect': 'Terminal otvoren', 'terminal.disconnect': 'Terminal zatvoren',
    'sshkey.create': 'SSH kljuc dodat', 'sshkey.delete': 'SSH kljuc obrisan',
    'tenant.create': 'Tenant kreiran', 'tenant.update': 'Tenant izmenjen', 'tenant.delete': 'Tenant obrisan',
    'user.create': 'Operater kreiran', 'user.update': 'Operater izmenjen', 'user.delete': 'Operater obrisan',
    'user.tenant_assign': 'Dodela tenanata', 'smtp.update': 'SMTP izmenjen',
    'backup.create': 'Backup kreiran', 'backup.delete': 'Backup obrisan',
    'backup.passphrase_set': 'Backup lozinka podešena',  // BACKUP_KEY_V1
    'backup.upload': 'Backup otpremljen', 'backup.restore': 'Baza vracena iz backup-a',
  };
  return map[action] || action;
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
  const d = log.details;
  if (!d) return null;
  if (log.action === 'script.execute') {
    const servers = (d.serverNames || []).join(', ');
    return (
      <>
        {servers && <div className="truncate">Server{d.serverNames?.length > 1 ? 'i' : ''}: {servers}</div>}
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
        {d.name && <div className="truncate">Server: {d.name}</div>}
        {parts.length > 0 && <div className="truncate text-gray-600">{parts.join(' · ')}</div>}
      </>
    );
  }
  // Kraj problema — oporavak, sa trajanjem incidenta ako je poznato
  if (log.action === 'server.recovery' || (log.action === 'server.status_online' && d.from && d.from !== 'unknown')) {
    const duration = formatDuration(d.durationSeconds);
    return (
      <>
        {d.name && <div className="truncate">Server: {d.name} — bio u stanju "{d.from === 'warning' ? 'upozorenje' : 'offline'}"</div>}
        {duration && <div className="truncate text-gray-600">Trajanje problema: {duration}</div>}
      </>
    );
  }
  if (log.action.startsWith('container.')) {
    const was = d.from === 'warning' ? 'upozorenje' : d.from === 'offline' ? 'offline' : null;
    return (
      <>
        {d.container && <div className="truncate">Kontejner: {d.container}{d.stack ? ` (stack: ${d.stack})` : ''}</div>}
        {d.state && <div className="truncate text-gray-600">Stanje: {d.state}</div>}
        {log.action === 'container.recovery' && was && <div className="truncate text-gray-600">Bio u stanju "{was}"</div>}
      </>
    );
  }
  if (log.action === 'server.docker_container_monitor' || log.action === 'server.docker_stack_monitor') {
    const what = log.action === 'server.docker_stack_monitor' ? `Stack: ${d.stack}` : `Kontejner: ${d.container}`;
    return <div className="truncate">{what} — praćenje {d.enabled ? 'uključeno' : 'isključeno'}</div>;
  }
  if (log.action.startsWith('server.status_') && d.name) {
    return <div className="truncate">Server: {d.name} ({d.from} → {d.to})</div>;
  }
  if (log.action === 'networkdevice.status_warning' || log.action === 'networkdevice.status_offline') {
    return (
      <>
        {d.name && <div className="truncate">Uređaj: {d.name}</div>}
      </>
    );
  }
  if (log.action === 'networkdevice.recovery' || (log.action === 'networkdevice.status_online' && d.from && d.from !== 'unknown')) {
    return (
      <>
        {d.name && <div className="truncate">Uređaj: {d.name} — bio u stanju "{d.from === 'warning' ? 'upozorenje' : 'offline'}"</div>}
      </>
    );
  }
  if (log.action.startsWith('nas.') && d.name) {   // NAS_V1
    const txt = d.text || d.reason || (d.host ? `(${d.host})` : '');
    const st = d.from ? ` (${d.from} → ${d.to})` : '';
    return <div className="truncate">NAS: {d.name}{st}{txt && log.action !== 'nas.recovery' ? ` — ${txt}` : ''}</div>;
  }
  if (log.action === 'ups.power_blip' && d.name) {
    return <div className="truncate">UPS: {d.name} — prekid {d.start} – {d.end}{d.duration != null ? ` (${d.duration} s)` : ''}</div>;
  }
  if (log.action === 'ups.event' && d.name) {
    return <div className="truncate">UPS: {d.name} — {d.event}{d.at ? ` (${d.at})` : ''}</div>;
  }
  if ((log.action.startsWith('ups.status_') || log.action === 'ups.recovery') && d.name) {
    return (
      <div className="truncate">
        UPS: {d.name}{d.from ? ` (${UPS_STATUS_LABELS[d.from] || d.from} → ${UPS_STATUS_LABELS[d.to] || d.to})` : ''}
        {d.reason && log.action !== 'ups.recovery' ? ` — ${d.reason}` : ''}
      </div>
    );
  }
  if (['ups.create', 'ups.update', 'ups.delete'].includes(log.action) && d.name) {
    return <div className="truncate">UPS: {d.name}{d.host ? ` (${d.host})` : ''}</div>;
  }
  if (log.action === 'patch.schedule_saved' && d.name) {
    return <div className="truncate">{d.name} — {d.action}{d.autoReboot ? ' + restart' : ''} · {d.cron}{d.server ? ` · samo ${d.server}` : ''}</div>;
  }
  if (log.action === 'patch.schedule_toggled' && d.name) {
    return <div className="truncate">{d.name} — {d.active ? 'aktivirano' : 'pauzirano'}</div>;
  }
  if (log.action === 'patch.automation_changed' && d.name) {
    return <div className="truncate">Server: {d.name} — {d.off ? 'bez automatskog patchinga' : 'automatski patching uključen'}</div>;
  }
  if (log.action.startsWith('patch.') && d.name) {
    return <div className="truncate">Server: {d.name}{d.count != null ? ` — ${d.count} paketa` : ''}{d.security ? ` (${d.security} bezb.)` : ''}{d.rebootRequired ? ' — treba restart' : ''}{d.downtimeSec != null ? ` — nedostupan ${d.downtimeSec} s` : ''}{d.autoReboot ? ' — uz automatski restart' : ''}{d.error ? ` — ${d.error}` : ''}</div>;
  }
  if (log.action === 'server.web_open' && d.name) {
    return <div className="truncate">Server: {d.name}{d.kind === 'mgmt' ? ' — iLO/iDRAC' : ''}{d.target ? ` (${d.target})` : ''}</div>;
  }
  if (log.action === 'networkdevice.web_open' && d.name) {
    return <div className="truncate">Uređaj: {d.name}{d.target ? ` (${d.target})` : ''}</div>;
  }
  if (['networkdevice.create', 'networkdevice.update', 'networkdevice.delete'].includes(log.action) && d.name) {
    return <div className="truncate">Uređaj: {d.name}</div>;
  }
  if (['server.create', 'server.update', 'server.delete', 'server.restart', 'server.conn_fallback', 'server.conn_restored'].includes(log.action) && d.name) {
    return <div className="truncate">Server: {d.name}{d.ipAddress ? ` (${d.ipAddress})` : ''}</div>;
  }
  if (log.action.startsWith('schedule.') && d.name) {
    return <div className="truncate">Zakazivanje: {d.name}{d.category ? ` (${d.category})` : ''}</div>;
  }
  if (log.action.startsWith('script.') && log.action !== 'script.execute' && d.name) {
    return <div className="truncate">Skripta: {d.name}</div>;
  }
  return null;
}

function detailsExpanded(log) {
  const d = log.details;
  if (!d) return null;
  const STATUS_LABELS = { unknown: 'nepoznato', online: 'online', warning: 'upozorenje', offline: 'offline' };

  if (log.action === 'server.status_warning' || log.action === 'server.status_offline') {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.name && <div>Server: <span className="text-gray-300">{d.name}</span></div>}
        {(d.from || d.to) && (
          <div>Status: {STATUS_LABELS[d.from] || d.from} -&gt; {STATUS_LABELS[d.to] || d.to}</div>
        )}
        {d.cpuPercent != null && (
          <div className={d.cpuPercent >= 90 ? 'text-red-400 font-medium' : ''}>
            CPU: {Math.round(d.cpuPercent)}%{d.cpuPercent >= 90 ? ' (prag prekoracen)' : ''}
          </div>
        )}
        {d.ramPercent != null && (
          <div className={d.ramPercent >= 90 ? 'text-red-400 font-medium' : ''}>
            RAM: {Math.round(d.ramPercent)}%{d.ramPercent >= 90 ? ' (prag prekoracen)' : ''}
          </div>
        )}
        {d.diskPercent != null && (
          <div className={d.diskPercent >= 90 ? 'text-red-400 font-medium' : ''}>
            Disk: {Math.round(d.diskPercent)}%{d.diskPercent >= 90 ? ' (prag prekoracen)' : ''}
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
            Server: <span className="text-gray-300">{d.name}</span>
            {d.from && <> - bio u stanju "{d.from === 'warning' ? 'upozorenje' : 'offline'}"</>}
          </div>
        )}
        {duration && <div>Trajanje problema: {duration}</div>}
      </div>
    );
  }

  if (log.action.startsWith('container.')) {
    const duration = formatDuration(d.durationSeconds);
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.container && <div>Kontejner: <span className="text-gray-300">{d.container}</span></div>}
        {d.stack && <div>Stack: {d.stack}</div>}
        {(d.from || d.to) && <div>Status: {STATUS_LABELS[d.from] || d.from} -&gt; {STATUS_LABELS[d.to] || d.to}</div>}
        {d.state && <div>Stanje: {d.state}</div>}
        {duration && <div>Trajanje problema: {duration}</div>}
      </div>
    );
  }

  if (log.action === 'server.docker_container_monitor' || log.action === 'server.docker_stack_monitor') {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.stack && <div>Stack: <span className="text-gray-300">{d.stack}</span></div>}
        {d.container && <div>Kontejner: <span className="text-gray-300">{d.container}</span></div>}
        <div>Praćenje: {d.enabled ? 'uključeno' : 'isključeno'}</div>
      </div>
    );
  }

  if (log.action === 'script.execute') {
    const servers = (d.serverNames || []).join(', ');
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.scriptName && <div>Skripta: <span className="text-gray-300">{d.scriptName}</span></div>}
        {servers && <div>Server{d.serverNames?.length > 1 ? 'i' : ''}: {servers}</div>}
        {(d.successCount != null || d.errorCount != null) && (
          <div>
            Rezultat: <span className="text-green-400">{d.successCount ?? 0} uspesno</span>
            {d.errorCount > 0 && <span className="text-red-400">, {d.errorCount} neuspesno</span>}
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
        <div>Server: <span className="text-gray-300">{d.name}</span></div>
        {d.ipAddress && <div>IP adresa: {d.ipAddress}</div>}
        {d.osType && <div>OS tip: {d.osType}</div>}
      </div>
    );
  }

  if (log.action.startsWith('server.status_') && d.name) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>Server: <span className="text-gray-300">{d.name}</span> ({STATUS_LABELS[d.from] || d.from} -&gt; {STATUS_LABELS[d.to] || d.to})</div>
      </div>
    );
  }
  if (log.action === 'networkdevice.status_warning' || log.action === 'networkdevice.status_offline' || log.action === 'networkdevice.recovery' || log.action === 'networkdevice.status_online') {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.name && <div>Uređaj: <span className="text-gray-300">{d.name}</span></div>}
        {(d.from || d.to) && (
          <div>Status: {STATUS_LABELS[d.from] || d.from} -&gt; {STATUS_LABELS[d.to] || d.to}</div>
        )}
      </div>
    );
  }
  if (log.action.startsWith('nas.') && d.name) {   // NAS_V1
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>NAS: <span className="text-gray-300">{d.name}</span></div>
        {d.host && <div>Adresa: <span className="text-gray-300">{d.host}</span></div>}
        {(d.from || d.to) && <div>Status: {d.from} -&gt; {d.to}</div>}
        {d.reason && <div>Razlog: <span className="text-gray-300">{d.reason}</span></div>}
        {d.text && <div>Alarm ({d.level}{d.one_shot ? ', događaj' : ''}): <span className="text-gray-300 whitespace-pre-line">{d.text}</span></div>}
        {d.at && <div>Vreme (NAS): <span className="text-gray-300">{new Date(d.at).toLocaleString('sr-RS')}</span></div>}
      </div>
    );
  }
  if (log.action.startsWith('ups.') && (d.name || d.from || d.event)) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        {d.name && <div>UPS: <span className="text-gray-300">{d.name}</span></div>}
        {d.host && <div>Adresa izvora: <span className="text-gray-300">{d.host}</span></div>}
        {(d.from || d.to) && (
          <div>Status: {UPS_STATUS_LABELS[d.from] || d.from} -&gt; {UPS_STATUS_LABELS[d.to] || d.to}</div>
        )}
        {d.reason && <div>Razlog: <span className="text-gray-300">{d.reason}</span></div>}
        {d.event && <div>Događaj: <span className="text-gray-300">{d.event}</span>{d.type ? ` (${d.type})` : ''}</div>}
        {d.at && <div>Vreme (izvor): <span className="text-gray-300">{d.at}</span></div>}
        {d.start && <div>Prekid: <span className="text-gray-300">{d.start} – {d.end}</span>{d.duration != null ? ` (${d.duration} s)` : ''}</div>}
      </div>
    );
  }
  if ((log.action === 'networkdevice.web_open' || log.action === 'server.web_open') && d.name) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>{log.action === 'server.web_open' ? 'Server' : 'Uređaj'}: <span className="text-gray-300">{d.name}</span>{d.kind === 'mgmt' ? ' (iLO/iDRAC)' : ''}</div>
        {d.target && <div>Adresa: <span className="text-gray-300">{d.target}</span></div>}
        {d.proxyPort && <div>Proxy port: <span className="text-gray-300">{d.proxyPort}</span></div>}
      </div>
    );
  }
  if (['networkdevice.create', 'networkdevice.update', 'networkdevice.delete'].includes(log.action) && d.name) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>Uređaj: <span className="text-gray-300">{d.name}</span></div>
      </div>
    );
  }

  if (log.action.startsWith('schedule.') && d.name) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>Zakazivanje: <span className="text-gray-300">{d.name}</span></div>
        {d.category && <div>Kategorija: {d.category}</div>}
        {d.cron && <div>Cron: <span className="font-mono">{d.cron}</span></div>}
        {d.once && <div>Jednom: {new Date(d.once).toLocaleString('sr-Latn-RS')}</div>}
        {d.active !== undefined && <div>Aktivno: {d.active ? 'da' : 'ne'}</div>}
      </div>
    );
  }

  if (log.action.startsWith('script.') && log.action !== 'script.execute' && d.name) {
    return (
      <div className="text-xs text-gray-400 bg-gray-900 rounded-lg p-3 space-y-1">
        <div>Skripta: <span className="text-gray-300">{d.name}</span></div>
      </div>
    );
  }

  return null;
}

export function LogRow({ log, showTenant = false }) {
  const [expanded, setExpanded] = useState(false);
  const hasDetails = log.details && Object.keys(log.details).length > 0;
  const summary = detailsSummary(log);

  return (
    <div className="border-b border-gray-800/50">
      <div className="flex items-center gap-3 px-4 py-2.5 hover:bg-gray-800/30 transition-colors">
        <span className={log.success ? 'text-green-500' : 'text-red-500'} title={log.success ? 'Uspesno' : 'Neuspesno'}>
          {log.success ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-200">{actionLabel(log.action, log.details)}</span>
            {showTenant && log.tenant_name && <span className="badge-gray text-xs">{log.tenant_name}</span>}
          </div>
          {summary && <div className="text-xs text-gray-500 mt-0.5">{summary}</div>}
          <div className="text-xs text-gray-500 mt-0.5">
            {log.username || 'sistem'} {log.ip_address && `· ${log.ip_address}`}
            {log.error_message && <span className="text-red-500"> · {log.error_message}</span>}
          </div>
        </div>
        <span className="text-xs text-gray-600 flex-shrink-0">
          {new Date(log.occurred_at).toLocaleString('sr', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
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
    const t = setTimeout(() => fetchLogs(true), 400);
    return () => clearTimeout(t);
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
      a.download = `logovi_${activeTenant?.name || tenantId}_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      alert('Izvoz nije uspeo');
    } finally {
      setExporting(false);
    }
  };

  const activeFilterCount = [category, successFilter, search, dateFrom, dateTo].filter(Boolean).length;
  const clearFilters = () => { setCategory(''); setSuccessFilter(''); setSearch(''); setDateFrom(''); setDateTo(''); };

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">Odaberi tenant.</div>;

  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-10 bg-gray-950 py-2 space-y-4 border-b border-gray-800/50">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-gray-100 flex items-center gap-2">
            <FileText size={18} /> Logovi
          </h1>
          <p className="text-sm text-gray-500">Aktivnosti u {activeTenant?.name} — poslednjih 30 dana</p>
        </div>
        <button className="btn-secondary" onClick={handleExport} disabled={exporting}>
          {exporting ? <Spinner size={14} /> : <><Download size={14} /> Izvezi CSV</>}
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
            {c.label}
          </button>
        ))}
      </div>

      {/* Napredni filteri */}
      <div className="card p-0 overflow-hidden">
        <button
          className="w-full flex items-center justify-between px-4 py-2.5 text-sm text-gray-400 hover:bg-gray-800/30"
          onClick={() => setShowFilters(v => !v)}>
          <span className="flex items-center gap-2">
            <Filter size={14} /> Napredni filteri
            {activeFilterCount > 0 && <span className="badge-gray text-xs">{activeFilterCount}</span>}
          </span>
          {showFilters ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {showFilters && (
          <div className="border-t border-gray-800 p-4 grid grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <label className="label">Pretraga</label>
              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-2.5 text-gray-600" />
                <input className="input pl-7" placeholder="korisnik, ID, tekst..."
                  value={search} onChange={e => setSearch(e.target.value)} />
              </div>
            </div>
            <div>
              <label className="label">Status</label>
              <Select className="input" value={successFilter} onChange={e => setSuccessFilter(e.target.value)}>
                <option value="">Svi</option>
                <option value="true">Uspesno</option>
                <option value="false">Neuspesno</option>
              </Select>
            </div>
            <div>
              <label className="label">Od datuma</label>
              <input className="input" type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
            </div>
            <div>
              <label className="label">Do datuma</label>
              <input className="input" type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} />
            </div>
            {activeFilterCount > 0 && (
              <button className="btn-ghost text-xs col-span-2 md:col-span-4 justify-center" onClick={clearFilters}>
                <X size={13} /> Ocisti filtere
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
        <Empty icon={FileText} title="Nema logova" subtitle="Nema zabelezenih aktivnosti za odabrane filtere" />
      ) : (
        <div className="card p-0 overflow-hidden">
          {logs.map(log => <LogRow key={log.id} log={log} />)}
          {hasMore && (
            <div className="p-3 flex justify-center border-t border-gray-800">
              <button className="btn-secondary text-sm" onClick={() => fetchLogs(false)} disabled={loadingMore}>
                {loadingMore ? <Spinner size={14} /> : 'Ucitaj vise'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
