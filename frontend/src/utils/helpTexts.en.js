// src/utils/helpTexts.en.js -- I18N_V1 (9.12.2026)
// Engleski tekstovi pomoci (<HelpBox topic="..." />). Tema koje ovde jos nema prikazuje se iz
// helpTexts.js (srpski) -- prevodi se zajedno sa modulom kome pripada. **tekst** = podebljano.

export const HELP_EN = {
  schedules: {
    title: 'How does scheduling work?',
    items: [
      'Every schedule belongs to one category: **Scripts** (runs a script on the selected servers) or **Patching** (checks for or applies updates).',
      'A schedule can repeat (daily, weekly, monthly, every N minutes or hours) or run **once** — a one-time schedule pauses itself after it runs.',
      'A paused schedule does not run, but stays saved. “Run now” works even while it is paused.',
      '**Scripts take precedence:** while a script is running on a server, patching waits; if a script is scheduled within the next 30 minutes, applying updates and restarting wait for it to finish.',
      'Emails are sent according to each schedule’s setting (an alert on failure or always a report), to the recipients from the “Alerts” page.',
    ],
  },
  patchScope: {
    title: 'Patching policies — which servers do they apply to?',
    items: [
      'A **tenant policy** (“All servers of the tenant”) applies to all servers of the tenant that support patching.',
      'A **server policy** (“Selected servers”) applies to the servers checked in it and completely replaces the tenant policies for those servers — while it is active. If you pause it, the servers go back under the tenant policies.',   // PATCH_MULTI_V1
      'If several policies apply, all of them run, in the order they are scheduled.',
      'To exclude a server from automatic patching completely, turn on “No automatic patching” in the server window (Patching → server → Policy).',
      'On servers where a superadmin approves applying, a policy not saved by a superadmin only checks for updates.',
      'Applying does not start if less than 30 minutes remain until the end of the duration, and there is no restart after the duration expires.',
    ],
  },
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
