// src/components/HelpBox.jsx -- HELP_V1 (3.12.2026)
// Sklopivi blok pomoci "ⓘ Kako ovo radi?" -- podrazumevano zatvoren. Tekstovi: utils/helpTexts.js
import React, { useState } from 'react';
import { Info, ChevronDown } from 'lucide-react';
import clsx from 'clsx';
import { HELP } from '../utils/helpTexts';
import { HELP_EN } from '../utils/helpTexts.en';   // I18N_V1
import { useTranslation } from 'react-i18next';

function rich(text) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((p, i) =>
    p.startsWith('**') ? <strong key={i} className="text-gray-200 font-medium">{p.slice(2, -2)}</strong> : p);
}

export default function HelpBox({ topic, className }) {
  const [open, setOpen] = useState(false);
  const { i18n } = useTranslation();
  // I18N_V1: engleski tekst ako postoji, inace srpski (dok se modul ne prevede)
  const h = (i18n.language === 'en' && HELP_EN[topic]) || HELP[topic];
  if (!h) return null;
  return (
    <div className={clsx('text-xs', className)}>
      <button type="button" onClick={() => setOpen(o => !o)}
        className="inline-flex items-center gap-1.5 text-brand-400 hover:text-brand-300">
        <Info size={13} /> {h.title}
        <ChevronDown size={12} className={clsx('transition-transform', !open && '-rotate-90')} />
      </button>
      {open && (
        <ul className="mt-2 space-y-1.5 rounded-lg border border-gray-800 bg-gray-800/30 px-4 py-3 text-gray-400 list-disc list-outside pl-7">
          {h.items.map((t, i) => <li key={i}>{rich(t)}</li>)}
        </ul>
      )}
    </div>
  );
}
