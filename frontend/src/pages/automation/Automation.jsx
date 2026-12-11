// src/pages/automation/Automation.jsx
// AUTO_EVENTS_V1 (10.12.2026): pravila nad katalogom dogadjaja (backend services/events.py).
// AUTO_EVENTS_V2: izabrani resursi, "traje duze od N min", vremenski prozor, najduze cekanje na
// patching/skriptu, grupe pravila (kartice sa prekidacem).
// AUTO_STEPS_V1: koraci pravila (skripta na listi servera, Sacekaj, webhook, mejl; pri neuspehu
// stani/nastavi), ogranicenje okidanja na sat, dugme "Test", ishod po koraku u tabu Dogadjaji;
// pravilo sa destruktivnom akcijom (restart/gasenje) menja samo superadmin.
// Dogadjaji, tipovi resursa i akcije dolaze sa API-ja (/automation/catalog) -- nov modul se
// pojavljuje ovde bez izmene forme; naziv: prevod automation.ev.<tip>, inace label iz kataloga.
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Plus, Edit, Copy, Trash2, Zap, History, Search, Activity, FolderPlus, ArrowUp, ArrowDown, X, FlaskConical, Lock } from 'lucide-react';
import clsx from 'clsx';
import { Table, Modal, Alert, Spinner, Empty, ConfirmDialog, Select, copyName, Switch, OrderedPicker } from '../../components/ui';   // SWITCH_V1, ORDER_PICK_V1
import useAuthStore from '../../store/authStore';
import api from '../../services/api';
import { useTranslation } from 'react-i18next';   // I18N_V1
import i18n, { dateLocale } from '../../i18n';
import msgT from '../../utils/msgText';   // I18N_V1

// katalog (popunjava se pri ucitavanju stranice)
let CAT = { events: [], resources: [], actions: [], defaultMaxWait: 30, defaultMaxPerHour: 10, maxSteps: 20 };
const evDef = (type) => CAT.events.find(e => e.type === type);
export const evLabel = (type) => i18n.t(`automation.ev.${type}`, { defaultValue: evDef(type)?.label || type || '—' });
const resLabel = (rt) => i18n.t(`automation.res.${rt}`, { defaultValue: CAT.resources.find(r => r.type === rt)?.label || rt });

// F mora biti VAN forme -- inace se re-kreira na svakom render-u
function F({ label, children }) {
  return <div><label className="label">{label}</label>{children}</div>;
}

// AUTO_EVENTS_FIX1: poziva se kao funkcija ({eventOptions()}) -- Select cita samo <option>/<optgroup> decu
function eventOptions() {
  return CAT.resources.map(r => {
    const evs = CAT.events.filter(e => e.resource === r.type);
    if (!evs.length) return null;
    return (
      <optgroup key={r.type} label={resLabel(r.type)}>
        {evs.map(e => <option key={e.type} value={e.type}>{evLabel(e.type)}</option>)}
      </optgroup>
    );
  });
}

function relTime(iso) {
  if (!iso) return null;
  const diff = (new Date(iso) - new Date()) / 60000;
  const mins = Math.abs(Math.round(diff));
  if (mins < 1) return i18n.t('automation.rel.now');
  const label =
    mins < 60 ? `${mins} min` :
    mins < 1440 ? `${Math.round(mins / 60)}h` :
    `${Math.round(mins / 1440)}d`;
  return i18n.t(diff >= 0 ? 'automation.rel.in' : 'automation.rel.ago', { v: label });
}

const DAYS = [1, 2, 3, 4, 5, 6, 7];
export const windowText = (w) => {
  if (!w) return '';
  const d = w.days || [];
  const names = i18n.t('automation.days', { returnObjects: true }) || [];
  const days = d.length === 7 ? i18n.t('automation.everyDay')
    : d.join(',') === '1,2,3,4,5' ? `${names[0]}–${names[4]}`
    : d.map(x => names[x - 1]).join(', ');
  return `${days} ${w.from}–${w.to}`;
};

// ── koraci pravila (AUTO_STEPS_V1) ──────────────────────────────────────────
const PLACEHOLDERS = '{{event}} {{resource}} {{value}} {{time}} {{tenant}} {{rule}} {{message}}';
const TEAMS_BODY = JSON.stringify({
  type: 'message',
  attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: {
    type: 'AdaptiveCard', version: '1.4', body: [
      { type: 'TextBlock', weight: 'Bolder', text: '{{event}}' },
      { type: 'TextBlock', wrap: true, text: '{{tenant}} · {{resource}} {{value}}' },
      { type: 'TextBlock', isSubtle: true, text: '{{time}} · {{rule}}' },
    ] } }],
}, null, 2);
// oblici webhook-a: predlog URL-a i telo (prazno telo = sva polja dogadjaja kao JSON)
const PRESETS = {
  json:     { url: 'https://…', body: '' },
  n8n:      { url: 'https://n8n.example.com/webhook/…', body: '' },
  slack:    { url: 'https://hooks.slack.com/services/…', body: '{\n  "text": "{{message}}"\n}' },
  teams:    { url: 'https://….logic.azure.com/workflows/…', body: TEAMS_BODY },
  telegram: { url: 'https://api.telegram.org/bot<TOKEN>/sendMessage', body: '{\n  "chat_id": "<CHAT_ID>",\n  "text": "{{message}}"\n}' },
};
let stepKey = 0;
const newStep = (type, onServer, scripts) => {
  const base = { _k: ++stepKey, type, onError: 'stop' };
  if (type === 'script') return { ...base, scriptId: scripts[0]?.id || '', targets: onServer ? 'event' : [] };
  if (type === 'wait') return { ...base, minutes: 5 };
  if (type === 'webhook') return { ...base, preset: 'json', url: '', headers: [], body: '', lang: i18n.language === 'sr' ? 'sr' : 'en', verifyTls: true };
  if (type === 'email') return { ...base, to: 'tenant', addresses: [], lang: i18n.language === 'sr' ? 'sr' : 'en', subject: '', body: '' };
  return base;
};
// sacuvan korak -> stanje forme
const stepFromAction = (a) => ({
  ...a, _k: ++stepKey,
  ...(a.type === 'webhook' ? { url: '', headers: (a.headers || []).map(h => ({ name: h.name, value: '', saved: h.hasValue })) } : {}),
  ...(a.type === 'email' ? { addresses: a.addresses || [] } : {}),
});
// stanje forme -> API (bez polja za prikaz)
const stepPayload = (st) => {
  const { _k, scriptName, targetNames, urlHint, addrText, ...a } = st;
  if (a.type === 'webhook') a.headers = (a.headers || []).map(h => ({ name: h.name, value: h.value }));
  if (a.type === 'wait') delete a.onError;
  return a;
};
const stepLabel = (type) => i18n.t(`automation.step.type.${type}`, { defaultValue: CAT.actions.find(x => x.type === type)?.label || type });
const targetsText = (a) => (a.targets === 'event' || a.targets == null ? i18n.t('automation.eventServer') : (a.targetNames || []).join(', '));
// jedan red opisa koraka (tabela pravila)
export const stepSummary = (a) => {
  if (a.type === 'wait') return i18n.t('automation.step.waitText', { min: a.minutes });
  if (a.type === 'script') return `${stepLabel('script')}: ${a.scriptName || '?'} → ${targetsText(a)}${a.sequential ? ` (${i18n.t('automation.step.seqShort')})` : ''}`;
  if (a.type === 'webhook') return `${i18n.t(`automation.step.presets.${a.preset || 'json'}`)}: ${a.urlHint || '?'}`;
  if (a.type === 'email') return `${stepLabel('email')}: ${a.to === 'custom' ? (a.addresses || []).join(', ') : i18n.t('automation.step.tenantRecipients')}`;
  return stepLabel(a.type) + (a.targets ? ` → ${targetsText(a)}` : '');
};

// ORDER_PICK_V1: izabrani serveri se prevlace misem; "redom" = jedan po jedan po tom redosledu
function TargetPicker({ value, onChange, servers, onServer, sequential, onSequential }) {
  const { t } = useTranslation();
  const sel = Array.isArray(value) ? value : null;
  const mode = sel ? 'selected' : (onServer ? 'event' : 'selected');
  return (
    <div>
      <label className="label">{t('automation.step.targets')}</label>
      <Select className="input" value={mode} onChange={e => onChange(e.target.value === 'event' ? 'event' : [])}>
        {onServer && <option value="event">{t('automation.step.targetEvent')}</option>}
        <option value="selected">{t('automation.step.targetSelected')}</option>
      </Select>
      {mode === 'selected' && (
        <div className="mt-2 space-y-2">
          <OrderedPicker items={servers.map(s => ({ id: s.id, name: s.name }))} value={sel || []} onChange={onChange} maxH="max-h-48" />
          {(sel || []).length > 1 && onSequential && (
            <>
              <Select className="input py-1.5 text-sm" value={sequential ? 'seq' : 'par'} onChange={e => onSequential(e.target.value === 'seq')}>
                <option value="par">{t('automation.step.parallel')}</option>
                <option value="seq">{t('automation.step.sequential')}</option>
              </Select>
              <p className="text-xs text-gray-600">{t(sequential ? 'automation.step.sequentialHint' : 'automation.step.orderHint')}</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function StepFields({ st, upd, scripts, servers, onServer }) {
  const { t } = useTranslation();
  const ph = <p className="text-xs text-gray-600 mt-1">{t('automation.step.placeholders', { list: PLACEHOLDERS })}</p>;
  if (st.type === 'script') return (
    <>
      <F label={t('automation.form.script')}>
        <Select className="input" value={st.scriptId || ''} onChange={e => upd({ scriptId: e.target.value })}>
          <option value="">{t('automation.form.chooseScript')}</option>
          {scripts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
      </F>
      <TargetPicker value={st.targets} onChange={v => upd({ targets: v })} servers={servers} onServer={onServer}
        sequential={!!st.sequential} onSequential={v => upd({ sequential: v })} />
      {st.targets === 'event' && <p className="text-xs text-gray-600">{t('automation.form.runOnHint')}</p>}
    </>
  );
  if (st.type === 'wait') return (
    <>
      <div className="flex items-center gap-2">
        <input className="input w-28" type="number" min="1" max="1440" value={st.minutes}
          onChange={e => upd({ minutes: parseInt(e.target.value) || 0 })} />
        <span className="text-sm text-gray-400">min</span>
      </div>
      <p className="text-xs text-gray-600">{t('automation.step.waitHint')}</p>
    </>
  );
  if (st.type === 'webhook') {
    const pr = PRESETS[st.preset] || PRESETS.json;
    const setPreset = (p) => {
      const known = Object.values(PRESETS).map(x => x.body.trim());
      upd({ preset: p, ...(!st.body?.trim() || known.includes(st.body.trim()) ? { body: PRESETS[p].body } : {}) });
    };
    const heads = st.headers || [];
    const setHead = (i, k, v) => upd({ headers: heads.map((h, j) => (j === i ? { ...h, [k]: v } : h)) });
    return (
      <>
        <div className="grid grid-cols-2 gap-2">
          <F label={t('automation.step.preset')}>
            <Select className="input" value={st.preset || 'json'} onChange={e => setPreset(e.target.value)}>
              {Object.keys(PRESETS).map(p => <option key={p} value={p}>{t(`automation.step.presets.${p}`)}</option>)}
            </Select>
          </F>
          <F label={t('automation.step.lang')}>
            <Select className="input" value={st.lang || 'sr'} onChange={e => upd({ lang: e.target.value })}>
              <option value="sr">Srpski</option>
              <option value="en">English</option>
            </Select>
          </F>
        </div>
        <F label="URL">
          <input className="input font-mono text-xs" value={st.url || ''} onChange={e => upd({ url: e.target.value })}
            placeholder={st.secretRef ? t('automation.step.urlSaved', { host: st.urlHint || '' }) : pr.url} />
        </F>
        <div>
          <label className="label">{t('automation.step.headers')}</label>
          {heads.map((h, i) => (
            <div key={i} className="flex gap-2 mb-1.5">
              <input className="input text-xs w-40" value={h.name} placeholder={t('automation.step.headerName')}
                onChange={e => setHead(i, 'name', e.target.value)} />
              <input className="input text-xs flex-1 font-mono" type="password" value={h.value}
                placeholder={h.saved ? t('automation.step.headerSaved') : t('automation.step.headerValue')}
                onChange={e => setHead(i, 'value', e.target.value)} />
              <button type="button" className="btn-ghost py-1 px-2 text-red-500" title={t('common.delete')}
                onClick={() => upd({ headers: heads.filter((_, j) => j !== i) })}><X size={13} /></button>
            </div>
          ))}
          {heads.length < 10 && (
            <button type="button" className="btn-ghost py-1 px-2 text-xs" onClick={() => upd({ headers: [...heads, { name: '', value: '' }] })}>
              <Plus size={12} /> {t('automation.step.addHeader')}
            </button>
          )}
        </div>
        <F label={t('automation.step.body')}>
          <textarea className="input font-mono text-xs" rows={st.body ? 6 : 2} value={st.body || ''}
            onChange={e => upd({ body: e.target.value })} placeholder={t('automation.step.bodyEmpty')} />
          {ph}
        </F>
        <label className="flex items-center gap-2 text-xs text-gray-400">
          <input type="checkbox" className="accent-brand-500" checked={st.verifyTls !== false} onChange={e => upd({ verifyTls: e.target.checked })} />
          {t('automation.step.verifyTls')}
        </label>
        <p className="text-xs text-gray-600">{t('automation.step.secretHint')}</p>
      </>
    );
  }
  if (st.type === 'email') return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <F label={t('automation.step.to')}>
          <Select className="input" value={st.to || 'tenant'} onChange={e => upd({ to: e.target.value })}>
            <option value="tenant">{t('automation.step.toTenant')}</option>
            <option value="custom">{t('automation.step.toCustom')}</option>
          </Select>
        </F>
        {st.to === 'custom' && (
          <F label={t('automation.step.lang')}>
            <Select className="input" value={st.lang || 'sr'} onChange={e => upd({ lang: e.target.value })}>
              <option value="sr">Srpski</option>
              <option value="en">English</option>
            </Select>
          </F>
        )}
      </div>
      {st.to === 'custom' && (
        <F label={t('automation.step.addresses')}>
          <input className="input" value={st.addrText ?? (st.addresses || []).join(', ')}
            onChange={e => upd({ addrText: e.target.value, addresses: e.target.value.split(/[,;\s]+/).filter(Boolean) })} />
        </F>
      )}
      <F label={t('automation.step.subject')}>
        <input className="input" value={st.subject || ''} onChange={e => upd({ subject: e.target.value })}
          placeholder="[Server Manager] [{{tenant}}] {{event}}: {{resource}}" />
      </F>
      <F label={t('automation.step.mailBody')}>
        <textarea className="input text-sm" rows={3} value={st.body || ''} onChange={e => upd({ body: e.target.value })}
          placeholder={t('automation.step.mailBodyDefault')} />
        {ph}
      </F>
      <p className="text-xs text-gray-600">{t('automation.step.mailHint')}</p>
    </>
  );
  return null;
}

// rezultat dugmeta "Test" -- plan bez izvrsavanja
function TestPlan({ plan, eventType }) {
  const { t } = useTranslation();
  const scope = plan.allResources
    ? t('automation.test.all', { what: resLabel(plan.resourceType), count: plan.scope.length })
    : plan.scope.join(', ');
  const c = plan.conditions || {};
  const line = (s) => {
    const tgt = s.targets === 'event' ? t('automation.step.targetEventShort') : (s.targets || []).join(', ');
    if (s.type === 'wait') return t('automation.step.waitText', { min: s.minutes });
    if (s.type === 'email') return `${stepLabel('email')} → ${s.to === 'tenant' ? t('automation.step.tenantRecipientsN', { count: s.count }) : s.detail}`;
    if (s.type === 'webhook') return `${t(`automation.step.presets.${s.preset || 'json'}`)} → ${s.detail}`;
    return `${stepLabel(s.type)}${s.detail ? ` „${s.detail}“` : ''}${s.targets ? ` → ${tgt}` : ''}${s.sequential ? ` (${t('automation.step.seqShort')})` : ''}`;
  };
  return (
    <div className="rounded-lg border border-brand-700/50 bg-brand-900/30 p-3 text-sm space-y-1.5">
      <div className="text-xs font-medium text-brand-300">{t('automation.test.title')}</div>
      <div className="text-gray-300">{t('automation.test.when', { event: evLabel(eventType), scope })}</div>
      <div className="text-xs text-gray-500">
        {[c.threshold != null && t('automation.threshold', { v: c.threshold }),
          c.forMinutes > 0 && t('automation.lasts', { min: c.forMinutes }),
          c.window && windowText(c.window),
          t('automation.test.perHour', { n: c.maxPerHour })].filter(Boolean).join(' · ')}
      </div>
      <ol className="space-y-0.5 pt-1">
        {plan.steps.map(s => (
          <li key={s.n} className="text-gray-300">
            <span className="text-gray-500 mr-1.5">{s.n}.</span>{line(s)}
            {s.type !== 'wait' && s.onError === 'continue' && <span className="text-xs text-gray-500"> · {t('automation.step.continueShort')}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

const RuleForm = React.memo(function RuleForm({ tenantId, rule, scripts, servers, groups, isSuper, onSave, onClose }) {
  const isEdit = !!rule?.id;
  const { t } = useTranslation();   // I18N_V1
  const c = rule?.conditions || {};
  const [form, setForm] = useState(() => ({
    name: rule?.name || '',
    eventType: rule?.event_type || 'server.status_offline',
    scope: rule?.resource_ids?.length ? 'selected' : 'all',
    threshold: c.threshold ?? 90,
    forMinutes: c.forMinutes ?? 0,
    useWindow: !!c.window,
    days: c.window?.days || [1, 2, 3, 4, 5],
    from: c.window?.from || '08:00',
    to: c.window?.to || '17:00',
    maxWait: c.maxWaitMinutes ?? CAT.defaultMaxWait ?? 30,
    maxPerHour: c.maxPerHour ?? CAT.defaultMaxPerHour ?? 10,
    cooldownMinutes: rule?.cooldown_minutes ?? 15,
    enabled: rule?.enabled ?? true,
    groupId: rule?.group_id || '',
  }));
  const startOnServer = (evDef(form.eventType)?.resource || 'server') === 'server';
  const [steps, setSteps] = useState(() => (rule?.actions?.length
    ? rule.actions.map(stepFromAction)
    : [newStep(scripts.length ? 'script' : 'email', startOnServer, scripts)]));
  const [selected, setSelected] = useState(() => new Set(rule?.resource_ids || []));
  const [resources, setResources] = useState([]);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState('');
  const errRef = useRef(null), planRef = useRef(null);
  // greska je na vrhu forme, plan "Test" na dnu -- forma sa vise koraka skroluje, pa se prikazu dovode u vidno polje
  useEffect(() => { if (error) errRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [error]);
  useEffect(() => { if (plan) planRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [plan]);
  const set = (k, v) => { setPlan(null); setForm(f => ({ ...f, [k]: v })); };
  const def = evDef(form.eventType);
  const rtype = def?.resource || 'server';
  const onServer = rtype === 'server';
  const stepTypes = CAT.actions.filter(a => isSuper || !a.destructive || steps.some(s => s.type === a.type));

  useEffect(() => {
    api.get(`/tenants/${tenantId}/automation/resources/${rtype}`).then(r => setResources(r.data)).catch(() => setResources([]));
  }, [tenantId, rtype]);

  const changeEvent = (type) => {
    const nt = evDef(type)?.resource || 'server';
    if (nt !== rtype) setSelected(new Set());
    if (nt !== 'server') setSteps(prev => prev.map(s => (s.targets === 'event' ? { ...s, targets: [] } : s)));
    set('eventType', type);
  };
  const toggle = (id) => { setPlan(null); setSelected(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; }); };
  const toggleDay = (d) => set('days', form.days.includes(d) ? form.days.filter(x => x !== d) : [...form.days, d].sort());
  const ids = [...selected].filter(id => resources.some(r => r.id === id));
  const updStep = (k, patch) => { setPlan(null); setSteps(prev => prev.map(s => (s._k === k ? { ...s, ...patch } : s))); };
  const changeType = (k, type) => { setPlan(null); setSteps(prev => prev.map(s => (s._k === k ? { ...newStep(type, onServer, scripts), _k: k } : s))); };
  const move = (i, d) => { setPlan(null); setSteps(prev => { const n = [...prev]; [n[i], n[i + d]] = [n[i + d], n[i]]; return n; }); };
  const removeStep = (k) => { setPlan(null); setSteps(prev => prev.filter(s => s._k !== k)); };
  const addStep = () => { setPlan(null); setSteps(prev => [...prev, newStep('webhook', onServer, scripts)]); };
  const destructive = steps.some(s => CAT.actions.find(a => a.type === s.type)?.destructive);

  const check = () => {
    if (!form.name) return t('automation.form.nameRequired');
    if (def?.value && (!form.threshold || form.threshold < 1 || form.threshold > 100)) return t('automation.form.thresholdRange');
    if (form.scope === 'selected' && !ids.length) return t('automation.form.chooseRes');
    if (form.useWindow && !form.days.length) return t('automation.form.chooseDays');
    if (!steps.length) return t('automation.step.none');
    for (const [i, s] of steps.entries()) {
      const n = i + 1;
      if (s.type === 'script' && !s.scriptId) return t('automation.step.err.script', { n });
      if (CAT.actions.find(a => a.type === s.type)?.targets && Array.isArray(s.targets) && !s.targets.length) return t('automation.step.err.targets', { n });
      if (s.type === 'webhook' && !s.url?.trim() && !s.secretRef) return t('automation.step.err.url', { n });
      if (s.type === 'email' && s.to === 'custom' && !(s.addresses || []).length) return t('automation.step.err.addresses', { n });
      if (s.type === 'wait' && (!s.minutes || s.minutes < 1 || s.minutes > 1440)) return t('automation.step.err.minutes', { n });
    }
    if (steps[steps.length - 1].type === 'wait') return t('automation.step.err.waitLast');
    return null;
  };
  const payload = () => {
    const conditions = { maxWaitMinutes: parseInt(form.maxWait, 10) || 30, maxPerHour: parseInt(form.maxPerHour, 10) || 10 };
    if (def?.value) conditions.threshold = form.threshold;
    if (def?.durable && form.forMinutes > 0) conditions.forMinutes = parseInt(form.forMinutes, 10);
    if (form.useWindow) conditions.window = { days: form.days, from: form.from, to: form.to };
    return {
      name: form.name, eventType: form.eventType,
      resourceIds: form.scope === 'selected' ? ids : [],
      conditions,
      actions: steps.map(stepPayload),
      cooldownMinutes: form.cooldownMinutes, enabled: form.enabled, groupId: form.groupId || null,
    };
  };

  const handleSave = async () => {
    const err = check();
    if (err) { setError(err); return; }
    setSaving(true); setError('');
    try {
      if (isEdit) await api.put(`/tenants/${tenantId}/automation-rules/${rule.id}`, payload());
      else        await api.post(`/tenants/${tenantId}/automation-rules`, payload());
      onSave();
    } catch (err) {
      setError(err.response?.data?.detail || t('automation.form.saveError'));
    } finally {
      setSaving(false);
    }
  };
  const handleTest = async () => {
    const err = check();
    if (err) { setError(err); return; }
    setTesting(true); setError(''); setPlan(null);
    try {
      const r = await api.post(`/tenants/${tenantId}/automation-rules/test`, payload());
      setPlan(r.data);
    } catch (err) {
      setError(err.response?.data?.detail || t('common.error'));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div ref={errRef}>{error && <Alert type="error" message={error} />}</div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* levo: kada */}
        <div className="space-y-3">
          <F label={t('automation.form.name')}>
            <input className="input" value={form.name} onChange={e => set('name', e.target.value)} />
          </F>
          <F label={t('automation.form.event')}>
            <Select className="input" value={form.eventType} onChange={e => changeEvent(e.target.value)}>
              {eventOptions()}
            </Select>
          </F>
          <F label={t('automation.form.eventOnRes', { what: resLabel(rtype) })}>
            <Select className="input" value={form.scope} onChange={e => set('scope', e.target.value)}>
              <option value="all">{t('automation.form.allRes')}</option>
              <option value="selected">{t('automation.form.selectedRes')}</option>
            </Select>
            {form.scope === 'selected' && (
              <div className="mt-2 max-h-48 overflow-y-auto space-y-1 border border-gray-800 rounded-lg p-2">
                {resources.length === 0 && <p className="text-xs text-gray-600 p-2">{t('automation.form.noRes')}</p>}
                {resources.map(r => (
                  <label key={r.id}
                    className={clsx('flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer transition-colors',
                      selected.has(r.id) ? 'bg-brand-900/40 border border-brand-700' : 'bg-gray-800/50 border border-transparent hover:bg-gray-800')}>
                    <input type="checkbox" className="accent-brand-500" checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                    <span className="text-sm text-gray-300">{r.name}</span>
                  </label>
                ))}
              </div>
            )}
          </F>
          <div className="grid grid-cols-2 gap-3">
            {def?.value && (
              <F label={t('automation.form.threshold')}>
                <input className="input" type="number" min="1" max="100" value={form.threshold}
                  onChange={e => set('threshold', parseInt(e.target.value) || 0)} />
              </F>
            )}
            {def?.durable && (
              <F label={t('automation.form.forMinutes')}>
                <input className="input" type="number" min="0" max="1440" value={form.forMinutes}
                  onChange={e => set('forMinutes', parseInt(e.target.value) || 0)} />
              </F>
            )}
          </div>
          {def?.durable && <p className="text-xs text-gray-600 -mt-1">{t('automation.form.forMinutesHint')}</p>}
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
              <input type="checkbox" className="accent-brand-500" checked={form.useWindow} onChange={e => set('useWindow', e.target.checked)} />
              {t('automation.form.window')}
            </label>
            {form.useWindow && (
              <div className="mt-2 space-y-2">
                <div className="flex gap-1 flex-wrap">
                  {DAYS.map(d => (
                    <button key={d} type="button" onClick={() => toggleDay(d)}
                      className={clsx('px-2 py-1 rounded text-xs', form.days.includes(d) ? 'bg-brand-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700')}>
                      {(t('automation.days', { returnObjects: true }) || [])[d - 1]}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <input type="time" className="input w-32" value={form.from} onChange={e => set('from', e.target.value || '00:00')} />
                  <span className="text-gray-500">–</span>
                  <input type="time" className="input w-32" value={form.to} onChange={e => set('to', e.target.value || '00:00')} />
                </div>
                <p className="text-xs text-gray-600">{t('automation.form.windowHint')}</p>
              </div>
            )}
          </div>
          <div className="grid grid-cols-3 gap-3">
            <F label={t('automation.form.maxWait')}>
              <input className="input" type="number" min="1" max="240" value={form.maxWait}
                onChange={e => set('maxWait', parseInt(e.target.value) || 0)} />
            </F>
            <F label={t('automation.form.cooldown')}>
              <input className="input" type="number" min="0" value={form.cooldownMinutes}
                onChange={e => set('cooldownMinutes', parseInt(e.target.value) || 0)} />
            </F>
            <F label={t('automation.form.maxPerHour')}>
              <input className="input" type="number" min="1" max="1000" value={form.maxPerHour}
                onChange={e => set('maxPerHour', parseInt(e.target.value) || 0)} />
            </F>
          </div>
          <p className="text-xs text-gray-600 -mt-1">{t('automation.form.maxWaitHint')} {t('automation.form.cooldownHint')} {t('automation.form.maxPerHourHint')}</p>
          <div className="grid grid-cols-2 gap-3 items-end">
            <F label={t('automation.form.group')}>
              <Select className="input" value={form.groupId} onChange={e => set('groupId', e.target.value)}>
                <option value="">{t('automation.noGroup')}</option>
                {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
              </Select>
            </F>
            <label className="flex items-center gap-2 text-sm text-gray-300 pb-2.5">
              <input type="checkbox" className="accent-brand-500" checked={form.enabled} onChange={e => set('enabled', e.target.checked)} />
              {t('automation.form.active')}
            </label>
          </div>
        </div>
        {/* desno: koraci */}
        <div className="space-y-3">
          <label className="label">{t('automation.form.steps')}</label>
          {steps.map((st, i) => (
            <div key={st._k} className="rounded-lg border border-gray-800 bg-gray-900/40 p-3 space-y-2">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 flex-shrink-0 rounded-full bg-gray-800 text-xs text-gray-300 flex items-center justify-center">{i + 1}</span>
                <div className="flex-1">
                  <Select className="input py-1.5 text-sm" value={st.type} onChange={e => changeType(st._k, e.target.value)}>
                    {stepTypes.map(a => <option key={a.type} value={a.type}>{stepLabel(a.type)}</option>)}
                  </Select>
                </div>
                <button type="button" className="btn-ghost py-1 px-1.5" disabled={i === 0} onClick={() => move(i, -1)} title={t('automation.step.up')}><ArrowUp size={13} /></button>
                <button type="button" className="btn-ghost py-1 px-1.5" disabled={i === steps.length - 1} onClick={() => move(i, 1)} title={t('automation.step.down')}><ArrowDown size={13} /></button>
                <button type="button" className="btn-ghost py-1 px-1.5 text-red-500 hover:text-red-400" disabled={steps.length === 1}
                  onClick={() => removeStep(st._k)} title={t('automation.step.remove')}><Trash2 size={13} /></button>
              </div>
              <StepFields st={st} upd={patch => updStep(st._k, patch)} scripts={scripts} servers={servers} onServer={onServer} />
              {st.type !== 'wait' && (
                <div className="flex items-center gap-2 pt-1">
                  <span className="text-xs text-gray-500">{t('automation.step.onError')}</span>
                  <div className="w-64">
                    <Select className="input py-1 text-xs" value={st.onError || 'stop'} onChange={e => updStep(st._k, { onError: e.target.value })}>
                      <option value="stop">{t('automation.step.stop')}</option>
                      <option value="continue">{t('automation.step.continue')}</option>
                    </Select>
                  </div>
                </div>
              )}
            </div>
          ))}
          {steps.length < (CAT.maxSteps || 20) && (
            <button type="button" className="btn-secondary w-full justify-center" onClick={addStep}>
              <Plus size={14} /> {t('automation.step.add')}
            </button>
          )}
          {destructive && <p className="text-xs text-amber-500/90">{t('automation.destructiveNote')}</p>}
        </div>
      </div>
      <div ref={planRef}>{plan && <TestPlan plan={plan} eventType={form.eventType} />}</div>
      <div className="flex justify-between gap-2 pt-2 border-t border-gray-800">
        <button className="btn-secondary" onClick={handleTest} disabled={testing} title={t('automation.test.hint')}>
          {testing ? <Spinner size={14} /> : <FlaskConical size={14} />} {t('automation.test.button')}
        </button>
        <div className="flex gap-2">
          <button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn-primary" onClick={handleSave} disabled={saving}>
            {saving ? <Spinner size={14} /> : (isEdit ? t('common.save') : t('automation.form.create'))}
          </button>
        </div>
      </div>
    </div>
  );
});

function GroupForm({ tenantId, group, onSave, onClose }) {
  const { t } = useTranslation();
  const [name, setName] = useState(group?.name || '');
  const [color, setColor] = useState(group?.color || '#6366f1');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (!name.trim()) { setError(t('automation.group.nameRequired')); return; }
    setSaving(true); setError('');
    try {
      const body = { name, color, enabled: group?.enabled ?? true };
      if (group?.id) await api.put(`/tenants/${tenantId}/automation-groups/${group.id}`, body);
      else           await api.post(`/tenants/${tenantId}/automation-groups`, body);
      onSave();
    } catch (err) { setError(err.response?.data?.detail || t('automation.form.saveError')); }
    setSaving(false);
  };
  return (
    <div className="space-y-3">
      {error && <Alert type="error" message={error} />}
      <div className="flex gap-3 items-end">
        <div className="flex-1"><F label={t('automation.group.name')}>
          <input className="input" value={name} onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && save()} />
        </F></div>
        <F label={t('automation.group.color')}>
          <input type="color" className="h-10 w-14 rounded-lg border border-gray-700 bg-gray-800 cursor-pointer px-1"
            value={color} onChange={e => setColor(e.target.value)} />
        </F>
      </div>
      <div className="flex justify-end gap-2 pt-2">
        <button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={save} disabled={saving}>{saving ? <Spinner size={14} /> : t('common.save')}</button>
      </div>
    </div>
  );
}

const RESULT_CLS = {
  fired: 'badge-green', error: 'badge-red', running: 'badge-yellow', cooldown: 'badge-gray', condition: 'badge-gray',
  pending: 'badge-blue', waiting: 'badge-yellow', cancelled: 'badge-gray', skipped: 'badge-red', window: 'badge-gray',
  already: 'badge-gray', stepwait: 'badge-blue',
};
// razlog uz ishod (AUTO_EVENTS_V2): dogadjaj iz kataloga, zauzetost ili kljuc
const reasonText = (r) => {
  const x = r.reason;
  if (!x) return '';
  if (evDef(x)) return evLabel(x);
  if (x.startsWith('script: ')) return i18n.t('automation.evt.reason.script', { name: msgT(x.slice(8)) });
  return i18n.t(`automation.evt.reason.${x}`, { defaultValue: msgT(x) });
};
const hm = (iso) => new Date(iso).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
// ishod jednog koraka (AUTO_STEPS_V1): "2. Skripta web1, web2 ✗"
const stepShort = (s) => {
  if (s.type === 'wait') return `${s.n}. ${i18n.t('automation.step.waitText', { min: s.minutes })}`;
  const where = s.type === 'webhook' ? (s.host || '').replace(/^https?:\/\//, '')
    : s.type === 'email' ? (s.sent != null ? `(${s.sent})` : '')
    : (s.targets || []).join(', ');
  return `${s.n}. ${stepLabel(s.type)}${where ? ` ${where}` : ''} ${s.ok ? '✓' : '✗'}`;
};
const stepError = (s) => {
  if (s.ok) return '';
  if (s.failed?.length) return `${s.n}. ${i18n.t('automation.step.failedOn', { names: s.failed.join(', ') })}`
    + (s.skipped?.length ? ` · ${i18n.t('automation.step.skippedOn', { names: s.skipped.join(', ') })}` : '');
  return `${s.n}. ${msgT(s.error || s.execStatus || '')}`;
};

function EventsTab({ tenantId, eventFilter, hasText }) {
  const { t } = useTranslation();
  const [rows, setRows] = useState(null);
  const load = useCallback(() => {
    api.get(`/tenants/${tenantId}/automation/events`, { params: { limit: 200 } })
      .then(r => setRows(r.data)).catch(() => setRows([]));
  }, [tenantId]);
  useEffect(() => { load(); const iv = setInterval(load, 15000); return () => clearInterval(iv); }, [load]);
  if (!rows) return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;
  if (rows.length === 0) return <Empty icon={Activity} title={t('automation.evt.emptyTitle')} subtitle={t('automation.evt.emptySubtitle')} />;
  const shown = rows.filter(e => (!eventFilter || e.event_type === eventFilter) &&
    hasText([evLabel(e.event_type), e.resource_name, ...(e.results || []).map(r => r.ruleName)]));
  if (shown.length === 0) return <div className="text-center text-sm text-gray-500 py-8">{t('automation.noMatch')}</div>;
  return (
    <div className="card p-0 overflow-hidden">
      <Table
        resizeKey="automation-events"
        columns={[
          { key: 'time', label: t('automation.evt.col.time'), sortValue: e => e.occurred_at, render: e => (
            <span className="text-xs text-gray-400 whitespace-nowrap">
              {new Date(e.occurred_at).toLocaleString(dateLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
          )},
          { key: 'event', label: t('automation.evt.col.event'), sortValue: e => evLabel(e.event_type), render: e => (
            <div>
              <div className="text-gray-200">{evLabel(e.event_type)}</div>
              {e.data?.value != null && <div className="text-xs text-gray-600">{t('automation.evt.value', { v: Math.round(e.data.value) })}</div>}
              {e.data?.container && <div className="text-xs text-gray-600">{e.data.container}</div>}
            </div>
          )},
          { key: 'resource', label: t('automation.evt.col.resource'), sortValue: e => e.resource_name || '', render: e => (
            <div className="text-xs">
              <div className="text-gray-300">{e.resource_name || '—'}</div>
              {e.resource_type && <div className="text-gray-600">{resLabel(e.resource_type)}</div>}
            </div>
          )},
          { key: 'rules', label: t('automation.evt.col.rules'), sortable: false, render: e => (
            (e.results || []).length === 0
              ? <span className="text-xs text-gray-600">{t('automation.evt.noRules')}</span>
              : <div className="flex flex-col items-start gap-1.5">
                  {e.results.map(r => {
                    const steps = r.steps || [];
                    const title = steps.map(stepError).filter(Boolean).join('\n') || reasonText(r);
                    const extra = ['pending', 'stepwait'].includes(r.result) && r.dueAt ? ` ${hm(r.dueAt)}`
                      : ['waiting', 'skipped', 'cancelled', 'error'].includes(r.result) && r.reason ? ` (${reasonText(r)})` : '';
                    return (
                      <div key={r.ruleId} title={title}>
                        <span className={RESULT_CLS[r.result] || 'badge-gray'}>
                          {r.ruleName}: {t(`automation.evt.result.${r.result}`, { defaultValue: r.result })}{extra}
                        </span>
                        {steps.length > 0 && (
                          <div className="text-xs text-gray-500 mt-0.5 pl-1">
                            {steps.map((s, i) => (
                              <span key={i} className={s.ok ? '' : 'text-red-400'}>{i > 0 && ' · '}{stepShort(s)}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
          )},
        ]}
        rows={shown}
      />
    </div>
  );
}

export default function Automation() {
  const { activeTenant, hasPerm, user } = useAuthStore();
  const tenantId  = activeTenant?.id;
  const canManage = hasPerm('perm_scripts_manage');
  const isSuper   = user?.role === 'superadmin';
  const canEdit   = (r) => canManage && (isSuper || !r.destructive);   // AUTO_STEPS_V1
  const { t } = useTranslation();   // I18N_V1

  const [tab,        setTab]        = useState('rules'); // 'rules' | 'events' | 'history'
  const [rules,       setRules]      = useState([]);
  const [scripts,     setScripts]    = useState([]);
  const [servers,     setServers]    = useState([]);
  const [history,     setHistory]    = useState([]);
  const [loading,     setLoading]    = useState(true);
  const [, setCatVer]                = useState(0);
  const [groups,      setGroups]     = useState([]);
  const [groupModal,  setGroupModal] = useState(null); // null | 'add' | group
  const [groupDel,    setGroupDel]   = useState(null);
  const [modal,       setModal]      = useState(null); // null | 'add' | rule
  const [delConfirm,  setDelConfirm] = useState(null);
  // sm_list_search
  const [searchQuery,   setSearchQuery]   = useState('');
  const [eventFilter,   setEventFilter]   = useState('');

  const fetchAll = useCallback(async () => {
    if (!tenantId) return;
    try {
      const [rulesRes, scriptRes, serverRes, catRes, grpRes] = await Promise.all([
        api.get(`/tenants/${tenantId}/automation-rules`),
        api.get(`/tenants/${tenantId}/scripts`),
        api.get(`/tenants/${tenantId}/servers`),
        api.get(`/tenants/${tenantId}/automation/catalog`),
        api.get(`/tenants/${tenantId}/automation-groups`),
      ]);
      setGroups(grpRes.data);
      CAT = catRes.data; setCatVer(v => v + 1);
      setRules(rulesRes.data);
      setScripts(scriptRes.data);
      setServers(serverRes.data);
    } catch {}
    setLoading(false);
  }, [tenantId]);

  const fetchHistory = useCallback(async () => {
    if (!tenantId) return;
    try {
      const res = await api.get(`/tenants/${tenantId}/automation-rules/history`);
      setHistory(res.data);
    } catch {}
  }, [tenantId]);

  useEffect(() => { fetchAll(); }, [fetchAll]);
  useEffect(() => { if (tab === 'history') fetchHistory(); }, [tab, fetchHistory]);

  const handleToggle = async (r) => {
    try {
      await api.put(`/tenants/${tenantId}/automation-rules/${r.id}/enabled`, { enabled: !r.enabled });
      fetchAll();
    } catch (err) {
      alert(err.response?.data?.detail || t('common.error'));
    }
  };

  const toggleGroup = async (g) => {
    try {
      await api.put(`/tenants/${tenantId}/automation-groups/${g.id}`, { name: g.name, color: g.color, enabled: !g.enabled });
      fetchAll();
    } catch (err) { alert(err.response?.data?.detail || t('common.error')); }
  };
  const deleteGroup = async (g) => {
    try { await api.delete(`/tenants/${tenantId}/automation-groups/${g.id}`); } catch (err) { alert(err.response?.data?.detail || t('common.deleteError')); }
    setGroupDel(null); fetchAll();
  };

  const handleDelete = async (r) => {
    try {
      await api.delete(`/tenants/${tenantId}/automation-rules/${r.id}`);
      setRules(prev => prev.filter(x => x.id !== r.id));
      setDelConfirm(null);
    } catch (err) {
      setDelConfirm(null);
      alert(err.response?.data?.detail || t('common.deleteError'));
    }
  };

  const scopeText = (r) => (r.resource_names?.length ? r.resource_names.join(', ') : t('automation.allOf', { what: resLabel(r.resource_type) }));
  const stepsText = (r) => (r.actions || []).map(stepSummary);

  const q = searchQuery.trim().toLowerCase();
  const hasText = (vals) => !q || vals.filter(Boolean).some(v => String(v).toLowerCase().includes(q));
  const filteredRules = rules.filter(r => (!eventFilter || r.event_type === eventFilter) &&
    hasText([r.name, ...stepsText(r), scopeText(r), evLabel(r.event_type)]));
  const filteredHistory = history.filter(h => (!eventFilter || h.event_type === eventFilter) &&
    hasText([h.rule_name, h.script_name, h.status, h.event_type && evLabel(h.event_type)]));

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">{t('common.selectTenant')}</div>;
  if (loading)   return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  const tabBtn = (k, label) => (
    <button
      className={`px-3 py-2 text-sm ${tab === k ? 'text-brand-400 border-b-2 border-brand-400' : 'text-gray-500'}`}
      onClick={() => setTab(k)}>{label}</button>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between sticky top-0 z-10 py-2 page-bar">
        <div>
          <h1 className="text-lg font-semibold text-gray-100">{t('automation.title')}</h1>
          <p className="text-sm text-gray-500">{(q || eventFilter) ? t('automation.countFiltered', { shown: filteredRules.length, count: rules.length, tenant: activeTenant?.name }) : t('automation.count', { count: rules.length, tenant: activeTenant?.name })}</p>
        </div>
        <div className="flex items-center gap-2">
          <Select className="input py-1.5 text-sm w-56 flex-shrink-0 glass" value={eventFilter} onChange={e => setEventFilter(e.target.value)}>
            <option value="">{t('automation.allTriggers')}</option>
            {eventOptions()}
          </Select>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
            <input className="input pl-8 py-1.5 text-sm w-48 glass" placeholder={t('common.search')}
              value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          {tab === 'rules' && canManage && (
            <button className="btn-secondary flex-shrink-0" onClick={() => setGroupModal('add')}>
              <FolderPlus size={16} /> {t('automation.group.new')}
            </button>
          )}
          {tab === 'rules' && canManage && (
            <button className="btn-primary flex-shrink-0" onClick={() => setModal('add')}>
              <Plus size={16} /> {t('automation.newRule')}
            </button>
          )}
        </div>
      </div>

      <div className="flex gap-1 border-b border-gray-800">
        {tabBtn('rules', t('automation.rules'))}
        {tabBtn('events', t('automation.events'))}
        {tabBtn('history', t('automation.history'))}
      </div>

      {tab === 'rules' && (
        <>
          {rules.length === 0 ? (
            <Empty icon={Zap} title={t('automation.emptyTitle')}
              subtitle={t('automation.emptySubtitle')}
              action={canManage && (
                <button className="btn-primary" onClick={() => setModal('add')}>
                  <Plus size={14} /> {t('automation.newRule')}
                </button>
              )} />
          ) : filteredRules.length === 0 ? (
            <div className="text-center text-sm text-gray-500 py-8">{t('automation.noMatch')}</div>
          ) : (
            <div className="space-y-4">
              {[...groups, null].map(g => {
                const list = filteredRules.filter(r => (r.group_id || null) === (g?.id || null));
                if (!list.length && !(g && !q && !eventFilter)) return null;
                return (
                  <div key={g?.id || 'none'} className={clsx('card p-0 overflow-hidden', g && !g.enabled && 'opacity-60')}>
                    <div className="flex items-center gap-2 px-4 py-2.5 border-b border-gray-800">
                      <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: g?.color || '#4b5563' }} />
                      <span className="font-medium text-gray-200">{g ? g.name : t('automation.noGroup')}</span>
                      <span className="text-xs text-gray-500">{t('automation.group.count', { count: list.length })}</span>
                      {g && !canManage && !g.enabled && <span className="badge-gray">{t('automation.group.off')}</span>}
                      {g && canManage && (
                        <div className="ml-auto flex items-center gap-1">
                          <span className="mr-2"><Switch checked={g.enabled} onChange={() => toggleGroup(g)}
                            title={g.enabled ? t('automation.group.disable') : t('automation.group.enable')}
                            label={g.enabled ? t('automation.group.on') : t('automation.group.off')} /></span>
                          <button className="btn-ghost py-1 px-2" onClick={() => setGroupModal(g)} title={t('common.edit')}><Edit size={13} /></button>
                          <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400" onClick={() => setGroupDel(g)} title={t('common.delete')}><Trash2 size={13} /></button>
                        </div>
                      )}
                    </div>
                    {list.length === 0 ? (
                      <div className="px-4 py-3 text-xs text-gray-600">{t('automation.group.empty')}</div>
                    ) : (
                    <Table
                      resizeKey="automation-rules"
                      columns={[
                  { key: 'name', label: t('automation.col.name'), render: r => (
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-gray-200">{r.name}</span>
                      {r.destructive && <span title={t('automation.destructive')}><Lock size={12} className="text-amber-500" /></span>}
                    </div>
                  )},
                  { key: 'trigger', label: t('automation.col.trigger'), sortValue: r => evLabel(r.event_type), render: r => (
                    <div className="text-xs">
                      <div className="text-gray-300">{evLabel(r.event_type)}</div>
                      {r.conditions?.threshold != null && <div className="text-gray-600">{t('automation.threshold', { v: r.conditions.threshold })}</div>}
                      {r.conditions?.forMinutes > 0 && <div className="text-gray-600">{t('automation.lasts', { min: r.conditions.forMinutes })}</div>}
                      {r.conditions?.window && <div className="text-gray-600">{windowText(r.conditions.window)}</div>}
                    </div>
                  )},
                  { key: 'server', label: t('automation.col.eventOn'), sortValue: r => scopeText(r), render: r => (
                    <span className="text-xs text-gray-400">{scopeText(r)}</span>
                  )},
                  { key: 'steps', label: t('automation.col.steps'), sortable: false, render: r => (
                    <div className="text-xs text-gray-400 space-y-0.5">
                      {stepsText(r).map((x, i) => <div key={i}><span className="text-gray-600 mr-1">{i + 1}.</span>{x}</div>)}
                    </div>
                  )},
                  { key: 'cooldown', label: t('automation.col.cooldown'), render: r => (
                    <span className="text-xs text-gray-500">{r.cooldown_minutes} min</span>
                  )},
                  { key: 'status', label: t('automation.col.status'), sortValue: r => (r.enabled ? 0 : 1), render: r => (
                    canManage
                      ? <Switch checked={r.enabled} onChange={() => handleToggle(r)}
                          title={r.enabled ? t('automation.disable') : t('automation.enable')}
                          label={r.enabled ? t('automation.active') : t('automation.disabled')} />
                      : <span className={r.enabled ? 'badge-green' : 'badge-gray'}>
                          {r.enabled ? t('automation.active') : t('automation.disabled')}
                        </span>
                  )},
                  { key: 'actions', label: '', render: r => (
                    <div className="flex items-center gap-1">
                      {canEdit(r) && (
                        <>
                          <button className="btn-ghost py-1 px-2" onClick={() => setModal(r)} title={t('common.edit')}>
                            <Edit size={13} />
                          </button>
                          <button className="btn-ghost py-1 px-2" title={t('common.copy')}
                            onClick={() => setModal({ ...r, id: undefined, _copyOf: r.name, name: copyName(r.name, rules.map(x => x.name)) })}>
                            <Copy size={13} />
                          </button>
                          <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400"
                            onClick={() => setDelConfirm(r)} title={t('common.delete')}>
                            <Trash2 size={13} />
                          </button>
                        </>
                      )}
                    </div>
                  )},
                ]}
                      rows={list}
                    />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {tab === 'events' && <EventsTab tenantId={tenantId} eventFilter={eventFilter} hasText={hasText} />}

      {tab === 'history' && (
        history.length === 0 ? (
          <Empty icon={History} title={t('automation.noRunsTitle')}
            subtitle={t('automation.noRunsSubtitle')} />
        ) : filteredHistory.length === 0 ? (
          <div className="text-center text-sm text-gray-500 py-8">{t('automation.noRunsMatch')}</div>
        ) : (
          <div className="card p-0 overflow-hidden">
            <Table
              resizeKey="automation-runs"
              columns={[
                { key: 'rule', label: t('automation.col.rule'), render: h => (
                  <div>
                    <div className="font-medium text-gray-200">{h.rule_name || t('automation.deletedRule')}</div>
                    <div className="text-xs text-gray-600">{h.event_type ? evLabel(h.event_type) : ''}</div>
                  </div>
                )},
                { key: 'script', label: t('automation.col.script'), render: h => (
                  <span className="text-xs text-gray-400">{msgT(h.script_name)}</span>
                )},
                { key: 'status', label: t('automation.col.status'), render: h => (
                  <span className={
                    h.status === 'done' ? 'text-green-500' :
                    h.status === 'failed' ? 'text-red-500' : 'text-yellow-500'
                  }>{['running', 'done', 'failed', 'cancelled'].includes(h.status) ? t(`dashboard.exec.${h.status}`) : h.status}</span>
                )},
                { key: 'when', label: t('automation.col.started'), render: h => (
                  <span className="text-xs text-gray-500">{relTime(h.started_at) || '—'}</span>
                )},
              ]}
              rows={filteredHistory}
            />
          </div>
        )
      )}

      <Modal open={!!modal} onClose={() => setModal(null)} size="xl"
        title={modal === 'add' ? t('automation.newTitle') : modal?._copyOf ? t('common.copyTitle', { name: modal._copyOf }) : t('common.editTitle', { name: modal?.name })}>
        {modal && (
          <RuleForm
            tenantId={tenantId}
            rule={modal === 'add' ? null : modal}
            scripts={scripts}
            servers={servers}
            groups={groups}
            isSuper={isSuper}
            onSave={() => { setModal(null); fetchAll(); }}
            onClose={() => setModal(null)}
          />
        )}
      </Modal>

      <Modal open={!!groupModal} onClose={() => setGroupModal(null)}
        title={groupModal === 'add' ? t('automation.group.new') : t('common.editTitle', { name: groupModal?.name })}>
        {groupModal && (
          <GroupForm tenantId={tenantId} group={groupModal === 'add' ? null : groupModal}
            onSave={() => { setGroupModal(null); fetchAll(); }} onClose={() => setGroupModal(null)} />
        )}
      </Modal>

      <ConfirmDialog
        open={!!groupDel}
        title={t('automation.group.deleteTitle')}
        message={t('automation.group.deleteMsg', { name: groupDel?.name })}
        onConfirm={() => deleteGroup(groupDel)}
        onCancel={() => setGroupDel(null)}
        danger
      />

      <ConfirmDialog
        open={!!delConfirm}
        title={t('automation.deleteTitle')}
        message={t('automation.deleteMsg', { name: delConfirm?.name })}
        onConfirm={() => handleDelete(delConfirm)}
        onCancel={() => setDelConfirm(null)}
        danger
      />
    </div>
  );
}
