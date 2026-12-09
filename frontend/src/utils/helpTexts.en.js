// src/utils/helpTexts.en.js -- I18N_V1 (9.12.2026)
// Engleski tekstovi pomoci (<HelpBox topic="..." />). Tema koje ovde jos nema prikazuje se iz
// helpTexts.js (srpski) -- prevodi se zajedno sa modulom kome pripada. **tekst** = podebljano.

export const HELP_EN = {
  webproxyCa: {
    title: 'How do I import the CA certificate?',
    items: [
      'Device web interfaces on **https** (ESXi, Proxmox, iLO…) open through an https port of Server Manager. Without the imported CA certificate the browser shows a warning, which you can skip via “Advanced”.',
      '**Windows (Chrome, Edge, and Firefox when it uses the Windows certificates):** double-click the downloaded file → Install Certificate → Current User → “Place all certificates in the following store” → **Trusted Root Certification Authorities** → Finish.',
      '**Firefox (its own list):** Settings → Privacy & Security → Certificates → View Certificates → Authorities → Import → check “Trust this CA to identify websites”.',
      'For all computers in a domain the CA can be deployed through GPO (Computer Configuration → Policies → Windows Settings → Security Settings → Public Key Policies → Trusted Root Certification Authorities).',
      'The CA is local to this Server Manager and is used only for its proxy ports. After importing it, open the web interface again.',
    ],
  },
};
