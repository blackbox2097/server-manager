// src/pages/scripts/Execute.jsx
import React, { useState, useEffect, useRef } from 'react';
import { Play, CheckCircle, XCircle, Clock, ChevronDown, ChevronRight, StopCircle } from 'lucide-react';
import api from '../../services/api';
import ws from '../../services/ws';
import useAuthStore from '../../store/authStore';
import { Spinner, Alert, formatUptime, Select } from '../../components/ui';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';   // I18N_V1

// I18N_V1: name je kljuc prevoda (execute.builtin.*); sadrzaj skripti se ne prevodi
const BUILTIN_SCRIPTS = {
  linux: [
    {
      name: 'execute.builtin.aptUpdate',
      content: `#!/bin/bash
set -e
echo "=== APT UPDATE === $(date)"
sudo apt-get update -y
sudo apt-get upgrade -y
sudo apt-get autoremove -y
echo "=== GOTOVO: $(date) ==="`,
    },
    {
      name: 'execute.builtin.systemd',
      content: `#!/bin/bash
systemctl list-units --type=service --state=running --no-pager`,
    },
    {
      name: 'execute.builtin.disk',
      content: `#!/bin/bash
df -h
echo ""
sudo du -sh /var/log /var/cache /tmp 2>/dev/null || du -sh /var/log /var/cache /tmp 2>/dev/null`,
    },
    {
      name: 'execute.builtin.connections',
      content: `#!/bin/bash
ss -tulnp
echo ""
ss -s`,
    },
    {
      name: 'execute.builtin.journal',
      content: `#!/bin/bash
sudo journalctl -n 50 --no-pager -p err`,
    },
    {
      name: 'execute.builtin.nginx',
      content: `#!/bin/bash
sudo systemctl restart nginx
echo "Nginx restartan: $(date)"
sudo systemctl status nginx --no-pager | head -10`,
    },
    {
      name: 'execute.builtin.apache',
      content: `#!/bin/bash
sudo systemctl restart apache2
echo "Apache restartan: $(date)"
sudo systemctl status apache2 --no-pager | head -10`,
    },
    {
      name: 'execute.builtin.memory',
      content: `#!/bin/bash
echo "=== Memorija ==="
free -h
echo ""
echo "=== Top 10 procesa po RAM ==="
ps aux --sort=-%mem | head -11`,
    },
  ],
  windows: [
    {
      name: 'execute.builtin.psUpdate',
      content: `Install-Module PSWindowsUpdate -Force -ErrorAction SilentlyContinue
Get-WindowsUpdate -Install -AutoReboot:$false -Confirm:$false`,
    },
    {
      name: 'execute.builtin.services',
      content: `Get-Service | Where-Object {$_.Status -eq "Running"} | Sort-Object DisplayName | Format-Table -AutoSize`,
    },
    {
      name: 'execute.builtin.disk',
      content: `Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,
  @{N="Size(GB)";E={[math]::Round($_.Size/1GB,1)}},
  @{N="Free(GB)";E={[math]::Round($_.FreeSpace/1GB,1)}},
  @{N="Used%";E={[math]::Round((($_.Size-$_.FreeSpace)/$_.Size)*100,0)}} | Format-Table -AutoSize`,
    },
    {
      name: 'execute.builtin.eventlog',
      content: `Get-EventLog -LogName System -EntryType Error -Newest 20 | Select-Object TimeGenerated,Source,Message | Format-List`,
    },
    {
      name: 'execute.builtin.iis',
      content: `iisreset /restart
Write-Output "IIS restartan: $(Get-Date)"`,
    },
    {
      name: 'execute.builtin.memory',
      content: [
        '$os = Get-CimInstance Win32_OperatingSystem',
        '$total = [math]::Round($os.TotalVisibleMemorySize/1MB, 2)',
        '$free  = [math]::Round($os.FreePhysicalMemory/1MB, 2)',
        '$used  = [math]::Round($total - $free, 2)',
        'Write-Output "Ukupno: $($total)GB | Zauzeto: $($used)GB | Slobodno: $($free)GB"',
        'Get-Process | Sort-Object WorkingSet -Descending | Select-Object -First 10 Name,@{N="RAM(MB)";E={[math]::Round($_.WorkingSet/1MB,1)}} | Format-Table -AutoSize',
      ].join('\n'),
    },
  ],
};

function ResultRow({ result }) {
  const [open, setOpen] = useState(result.status === 'running');
  const hasOutput = result.stdout || result.stderr;
  const stdoutRef = useRef(null);

  useEffect(() => {
    if (result.status === 'running') setOpen(true);
  }, [result.status]);

  useEffect(() => {
    if (stdoutRef.current) stdoutRef.current.scrollTop = stdoutRef.current.scrollHeight;
  }, [result.stdout]);

  return (
    <div className="border border-gray-800 rounded-lg overflow-hidden">
      <div
        className={clsx('flex items-center gap-3 px-3 py-2.5 cursor-pointer hover:bg-gray-800/50 transition-colors',
          hasOutput && 'cursor-pointer')}
        onClick={() => hasOutput && setOpen(o => !o)}>
        {result.status === 'success' ? <CheckCircle size={15} className="text-green-500 flex-shrink-0" />
         : result.status === 'error'  ? <XCircle size={15} className="text-red-500 flex-shrink-0" />
         : result.status === 'running'? <Spinner size={15} className="text-brand-500 flex-shrink-0" />
         : <Clock size={15} className="text-gray-600 flex-shrink-0" />}

        <span className="text-sm font-medium text-gray-200 flex-1">{result.serverName}</span>
        <span className="text-xs text-gray-600">{result.serverIp}</span>
        {result.durationMs && <span className="text-xs text-gray-600">{(result.durationMs / 1000).toFixed(1)}s</span>}
        {result.exitCode !== null && result.exitCode !== undefined && (
          <span className={clsx('text-xs px-1.5 py-0.5 rounded', result.exitCode === 0 ? 'bg-green-900/50 text-green-400' : 'bg-red-900/50 text-red-400')}>
            exit {result.exitCode}
          </span>
        )}
        {hasOutput && (open ? <ChevronDown size={14} className="text-gray-600" /> : <ChevronRight size={14} className="text-gray-600" />)}
      </div>

      {open && hasOutput && (
        <div className="border-t border-gray-800 bg-gray-950">
          {result.stdout && (
            <pre ref={stdoutRef} className="text-xs text-green-300 p-3 overflow-x-auto whitespace-pre-wrap font-mono max-h-48 overflow-y-auto">
              {result.stdout}
            </pre>
          )}
          {result.stderr && (
            <pre className="text-xs text-red-300 p-3 border-t border-gray-800 overflow-x-auto whitespace-pre-wrap font-mono max-h-48 overflow-y-auto">
              {result.stderr}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export default function Execute() {
  const { activeTenant, hasPerm, accessToken } = useAuthStore();
  const tenantId  = activeTenant?.id;
  const canRun    = hasPerm('perm_scripts_run');
  const { t } = useTranslation();   // I18N_V1

  const [servers,  setServers]  = useState([]);
  const [scripts,  setScripts]  = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [osFilter, setOsFilter] = useState('all');
  const [content,  setContent]  = useState('');
  const [scriptName, setScriptName] = useState(() => t('execute.adhoc'));
  const [running,  setRunning]  = useState(false);
  const [execId,   setExecId]   = useState(null);
  const [results,  setResults]  = useState({});
  const [error,    setError]    = useState('');
  const [warning,  setWarning]  = useState('');   // PATCHING_SCHED_V2
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [timeoutMin, setTimeoutMin] = useState('');
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    if (!tenantId) return;
    Promise.all([
      api.get(`/tenants/${tenantId}/servers`),
      api.get(`/tenants/${tenantId}/scripts`),
    ]).then(([s, sc]) => {
      setServers(s.data);
      setScripts(sc.data);
    });
    // ws.connect() se NE poziva ovde -- vec je globalno pozvan u App.jsx.
    // Lokalni poziv je pravio race (dupli soket) dok je globalna konekcija
    // jos bila CONNECTING, sto je izazivalo duple WS evente (isti princip
    // kao StatusOverview.jsx).
  }, [tenantId]);

  // Live WS rezultati
  useEffect(() => {
    const unsubStart = ws.on('exec_server_start', data => {
      if (data.executionId !== execId) return;
      setResults(prev => ({
        ...prev,
        [data.serverId]: { ...prev[data.serverId], serverName: data.serverName, status: 'running' }
      }));
    });

    const unsubChunk = ws.on('exec_output_chunk', data => {
      if (data.executionId !== execId) return;
      const key = data.stream === 'stderr' ? 'stderr' : 'stdout';
      setResults(prev => ({
        ...prev,
        [data.serverId]: {
          ...prev[data.serverId],
          [key]: (prev[data.serverId]?.[key] || '') + data.text,
        }
      }));
    });

    const unsubDone = ws.on('exec_server_done', data => {
      if (data.executionId !== execId) return;
      setResults(prev => ({
        ...prev,
        [data.serverId]: {
          serverName: data.serverName, serverIp: prev[data.serverId]?.serverIp,
          status: data.status, exitCode: data.exitCode,
          stdout: data.stdout, stderr: data.stderr, durationMs: data.durationMs,
        }
      }));
      setProgress(p => ({ ...p, done: p.done + 1 }));
    });

    const unsubFinish = ws.on('exec_finished', data => {
      if (data.executionId !== execId) return;
      setRunning(false);
    });

    return () => { unsubStart(); unsubChunk(); unsubDone(); unsubFinish(); };
  }, [execId]);

  const toggleServer = (id) => {
    setSelected(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    const filtered = servers.filter(s => osFilter === 'all' || s.os_type === osFilter);
    setSelected(new Set(filtered.map(s => s.id)));
  };
  const clearAll = () => setSelected(new Set());

  const handleRun = async () => {
    if (!content.trim()) { setError(t('execute.empty')); return; }
    if (!selected.size)  { setError(t('execute.chooseOne')); return; }
    const timeoutMinNum = timeoutMin === '' ? null : Number(timeoutMin);
    if (timeoutMinNum != null && (timeoutMinNum < 1 || timeoutMinNum > 60)) {
      setError(t('common.timeoutRange'));
      return;
    }
    setError(''); setWarning(''); setRunning(true);

    // Inicijalizuj rezultate
    const initResults = {};
    servers.filter(s => selected.has(s.id)).forEach(s => {
      initResults[s.id] = { serverName: s.name, serverIp: s.ip_address, status: 'pending' };
    });
    setResults(initResults);
    setProgress({ done: 0, total: selected.size });

    try {
      const { data } = await api.post(`/tenants/${tenantId}/execute`, {
        serverIds:     [...selected],
        scriptContent: content,
        scriptName,
        timeoutSec:    timeoutMinNum ? timeoutMinNum * 60 : null,
      });
      setExecId(data.executionId);
      if (data.warning) setWarning(data.warning);
    } catch (err) {
      setError(err.response?.data?.detail || err.response?.data?.error || t('execute.startError'));
      setRunning(false);
    }
  };

  const handleCancel = async () => {
    if (!execId) return;
    setCancelling(true);
    try {
      await api.post(`/tenants/${tenantId}/executions/${execId}/cancel`);
    } catch (err) {
      setError(err.response?.data?.detail || err.response?.data?.error || t('execute.cancelError'));
    } finally {
      setCancelling(false);
    }
  };
  if (!tenantId) return <div className="text-gray-500 text-sm p-4">{t('common.selectTenant')}</div>;
  if (!canRun)   return <div className="text-gray-500 text-sm p-4">{t('execute.noPermission')}</div>;

  const filteredServers = servers.filter(s => osFilter === 'all' || s.os_type === osFilter);
  const resultList      = Object.entries(results).map(([id, r]) => ({ id, ...r }));
  const successCount    = resultList.filter(r => r.status === 'success').length;
  const errorCount      = resultList.filter(r => r.status === 'error').length;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-gray-100">{t('execute.title')}</h1>
        <p className="text-sm text-gray-500">{t('execute.subtitle')}</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Levo: skripta */}
        <div className="space-y-3">
          <div className="card space-y-3">
            <div className="flex items-center justify-between">
              <label className="label mb-0">{t('execute.scriptName')}</label>
            </div>
            <input className="input" value={scriptName} onChange={e => setScriptName(e.target.value)} />
            <div>
              <label className="label">{t('common.timeoutLabel')}</label>
              <input type="number" min="1" max="60" className="input" value={timeoutMin}
                onChange={e => setTimeoutMin(e.target.value)} placeholder="15" />
            </div>

            {scripts.length > 0 && (
              <div>
                <label className="label">{t('execute.loadTemplate')}</label>
                <Select className="input" onChange={e => {
                  const s = scripts.find(sc => sc.id === e.target.value);
                  if (s) {
                    setContent(s.content); setScriptName(s.name);
                    setTimeoutMin(s.timeout_sec ? String(Math.round(s.timeout_sec / 60)) : '');
                  }
                  e.target.value = '';
                }}>
                  <option value="">{t('execute.chooseTemplate')}</option>
                  {scripts.map(s => <option key={s.id} value={s.id}>{s.name} ({s.os_type})</option>)}
                </Select>
              </div>
            )}

            <div>
              <label className="label">{t('execute.quickTemplates')}</label>
              <div className="flex flex-wrap gap-1.5">
                {[...BUILTIN_SCRIPTS.linux, ...BUILTIN_SCRIPTS.windows].map(s => (
                  <button key={s.name} className="text-xs px-2 py-1 bg-gray-800 hover:bg-gray-700 rounded text-gray-400 hover:text-gray-100 transition-colors"
                    onClick={() => { setContent(s.content); setScriptName(t(s.name)); }}>
                    {t(s.name)}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="label">{t('execute.content')}</label>
              <textarea className="input font-mono text-xs h-48 resize-y"
                value={content}
                onChange={e => setContent(e.target.value)}
                placeholder="#!/bin/bash&#10;echo 'Hello from $(hostname)'" />
            </div>
          </div>

          {error && <Alert type="error" message={error} onClose={() => setError('')} />}
          {warning && <Alert type="warning" message={warning} onClose={() => setWarning('')} />}

          {running ? (
            <div className="flex gap-2">
              <button className="btn-primary flex-1 justify-center py-2.5" disabled>
                <Spinner size={16} /> {t('execute.running', { done: progress.done, total: progress.total })}
              </button>
              <button className="btn-secondary py-2.5 px-4 flex-shrink-0" onClick={handleCancel} disabled={cancelling}
                title={t('execute.cancelTitle')}>
                {cancelling ? <Spinner size={16} /> : <><StopCircle size={16} /> {t('common.cancel')}</>}
              </button>
            </div>
          ) : (
            <button className="btn-primary w-full justify-center py-2.5" onClick={handleRun} disabled={!selected.size}>
              <Play size={16} /> {t('execute.runOn', { count: selected.size })}
            </button>
          )}
        </div>

        {/* Desno: odabir servera */}
        <div className="card space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-gray-300">{t('execute.chooseServers')}</p>
            <div className="flex gap-1.5">
              <button className="text-xs text-brand-400 hover:text-brand-300" onClick={selectAll}>{t('common.all')}</button>
              <span className="text-gray-700">·</span>
              <button className="text-xs text-gray-500 hover:text-gray-300" onClick={clearAll}>{t('common.none')}</button>
            </div>
          </div>

          <div className="flex gap-1.5">
            {['all','linux','windows'].map(f => (
              <button key={f}
                className={clsx('text-xs px-2.5 py-1 rounded transition-colors', osFilter === f ? 'bg-brand-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700')}
                onClick={() => setOsFilter(f)}>
                {f === 'all' ? t('common.all') : f === 'linux' ? '🐧 Linux' : '🪟 Windows'}
              </button>
            ))}
          </div>

          <div className="space-y-1.5 max-h-96 overflow-y-auto">
            {filteredServers.map(s => (
              <label key={s.id}
                className={clsx('flex items-center gap-3 px-3 py-2 rounded-lg cursor-pointer transition-colors',
                  selected.has(s.id) ? 'bg-brand-900/40 border border-brand-700' : 'bg-gray-800/50 border border-transparent hover:bg-gray-800')}>
                <input type="checkbox" className="accent-brand-500"
                  checked={selected.has(s.id)}
                  onChange={() => toggleServer(s.id)} />
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-gray-200">{s.name}</div>
                  <div className="text-xs text-gray-600">{s.ip_address}</div>
                </div>
                <span className={clsx('w-2 h-2 rounded-full flex-shrink-0',
                  s.status === 'online' ? 'bg-green-500' : s.status === 'offline' ? 'bg-red-500' : 'bg-yellow-500')} />
              </label>
            ))}
          </div>
        </div>
      </div>

      {/* Rezultati */}
      {resultList.length > 0 && (
        <div className="card space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-gray-300">{t('execute.results')}</h2>
            <div className="flex items-center gap-3 text-xs text-gray-500">
              {successCount > 0 && <span className="text-green-400">{t('execute.success', { count: successCount })}</span>}
              {errorCount   > 0 && <span className="text-red-400">{t('execute.errors', { count: errorCount })}</span>}
              {running && <span className="text-brand-400"><Spinner size={12} className="inline mr-1" />{t('common.running')}</span>}
            </div>
          </div>

          {running && (
            <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
              <div className="h-full bg-brand-500 rounded-full transition-all duration-300"
                   style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
            </div>
          )}

          <div className="space-y-2">
            {resultList.map(r => <ResultRow key={r.id} result={r} />)}
          </div>
        </div>
      )}
    </div>
  );
}
