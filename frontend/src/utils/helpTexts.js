// src/utils/helpTexts.js -- HELP_V1 (3.12.2026)
// Tekstovi pomoci u interfejsu (komponenta <HelpBox topic="..." />), na jednom mestu da se lako menjaju.
// **tekst** = podebljano. Osnova i za korisnicku dokumentaciju.

export const HELP = {
  schedules: {
    title: 'Kako radi zakazivanje?',
    items: [
      'Svaki raspored pripada jednoj kategoriji: **Skripte** (pokreće skriptu na izabranim serverima) ili **Patching** (proverava ili primenjuje ažuriranja).',
      'Raspored može biti ponavljajući (dnevno, nedeljno, mesečno, na svakih N minuta ili sati) ili **jednom** — jednokratni raspored se posle pokretanja sam pauzira.',
      'Pauziran raspored se ne izvršava, ali ostaje sačuvan. „Pokreni odmah“ radi i dok je pauziran.',
      '**Skripte imaju prednost:** dok se na serveru izvršava skripta, patching čeka; ako je skripta zakazana u narednih 30 minuta, primena ažuriranja i restart čekaju da ona prođe.',
      'Mejl se šalje po podešavanju svakog rasporeda (alarm na grešku ili uvek izveštaj), primaocima sa stranice „Alarmi“.',
    ],
  },
  patchScope: {
    title: 'Politike patchinga — za koje servere važe?',
    items: [
      '**Politika tenanta** („Svi serveri tenanta“) važi za sve servere tenanta koji podržavaju patching.',
      '**Politika servera** („Samo: server“) potpuno zamenjuje politike tenanta za taj server — dok je aktivna. Ako je pauziraš, server se vraća pod politike tenanta.',
      'Ako važi više politika, sve se izvršavaju, redom kojim su zakazane.',
      'Da server potpuno izuzmeš iz automatskog patchinga, uključi „Bez automatskog patchinga“ u prozoru servera (Patching → server → Politika).',
      'Na serverima gde primenu odobrava superadmin, politika koju nije sačuvao superadmin samo proverava ažuriranja.',
      'Primena ne počinje ako do kraja trajanja ostaje manje od 30 minuta, a restart se ne radi posle isteka trajanja.',
    ],
  },
};
