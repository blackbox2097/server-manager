# 7. Zakazivanje

Stranica **Operacije → Zakazivanje** objedinjuje sve poslove koji se izvršavaju po rasporedu.
Svaki raspored pripada jednoj kategoriji:

| Kategorija | Šta radi | Potrebna dozvola |
|---|---|---|
| **Skripte** | Pokreće skriptu iz biblioteke na izabranim serverima | Upravljanje skriptama (za „Pokreni odmah“: Pokretanje skripti) |
| **Patching** | Proverava ili primenjuje ažuriranja (politika patchinga) | Upravljanje serverima |

## Lista i kalendar

- **Lista:** Naziv, Kategorija, Raspored (rečima), Status (Aktivno / Pauzirano), Sledeće i
  Poslednje pokretanje, akcije. Filter po statusu i pretraga su gore desno.
- **Kalendar** (prekidač Lista / Kalendar), prikaz po mesecu ili nedelji:
  - tačkice u boji kategorije označavaju dane sa terminima
  - kada se pokazivač zadrži na danu, vide se termini tog dana
  - prošli termini imaju ishod (uspešno, greška, u toku, otkazano), budući su „zakazano“
  - klik na prošli termin otvara rezultat tog izvršavanja

Akcije u listi:
- **Pokreni odmah** — radi i kada je raspored pauziran
- **Pauziraj / Aktiviraj** — pauziran raspored se ne izvršava, ali ostaje sačuvan
- **Uredi**, **Obriši**
- **Kopiraj** — otvara formu za novo zakazivanje sa svim podešavanjima kopiranog (naziv dobija
  „(kopija)“); ništa se ne čuva dok se ne klikne „Sačuvaj“. Korisno za isto pravilo sa drugim
  rasporedom ili drugim serverima

## Novo zakazivanje

Zakazivanje → **Novo zakazivanje**:
- **Kategorija** i **Naziv** — naziv mora biti jedinstven u tenantu.
- **Raspored** (vidi dole).
- Polja kategorije (vidi „Skripte“ i „Patching“).
- **Aktivno** — raspored odmah počinje da se izvršava.
- **Email obaveštenja** za ovaj raspored.

### Raspored

Raspored se bira bez pisanja cron izraza:

| Način | Primer |
|---|---|
| **Jednom** | 15.12. u 22:00 — posle pokretanja raspored se sam pauzira |
| **Dnevno** | svaki dan, radnim danima ili vikendom, u 02:00 |
| **Nedeljno** | ponedeljkom i četvrtkom u 23:30 |
| **Mesečno** | 1. u mesecu, ili npr. „druga sreda“, „poslednja subota“ (meseci bez tog dana se preskaču) |
| **Na svakih…** | na svakih 15 minuta ili na svaka 2 sata |
| **Napredno (cron)** | standardni cron izraz, npr. `0 2 * * 6` (u cronu je 0 nedelja) |

Ispod izbora je rečenica sa opisom rasporeda i sledeća tri pokretanja, da odmah može da se proveri
da li je raspored dobar.

Propušten termin (npr. aplikacija nije radila u to vreme) se ne nadoknađuje naknadno.

## Skripte

- **Skripta** iz biblioteke i **serveri** na kojima se izvršava.
- Skripta se izvršava isto kao ručno pokrenuta (vidi poglavlje „Skripte i izvršavanje“), uključujući
  maksimalno vreme izvršavanja.
- Mejl: **Pošalji alarm ako izvršavanje ne uspe** i/ili **Uvek pošalji izveštaj**.

## Patching (politike)

- **Šta radi:**
  - **Samo provera** — ništa ne menja, samo beleži dostupna ažuriranja
  - **Primeni bezbednosna ažuriranja**
  - **Primeni sva ažuriranja**
- **Obuhvat:**
  - **Svi serveri tenanta** — politika tenanta; ne važi za servere koji imaju sopstvenu politiku
  - **Izabrani serveri** — politika servera; važi za servere štiklirane u listi i potpuno zamenjuje
    sve politike tenanta za te servere, dok je aktivna. Ista politika se tako ne pravi posebno za
    svaki server. Izabrani serveri su na vrhu liste, numerisani, a **redosled se menja prevlačenjem
    mišem**: to je red čekanja — prvih N (Paralelno servera) kreće odmah, sledeći čim se oslobodi
    mesto. Za strogo jedan po jedan (npr. prvo DC1, pa tek posle njegovog restarta DC2) postavi
    Paralelno servera = 1.
- **Trajanje** — najduže vreme za koje politika sme da radi (prozor održavanja).
- **Paralelno servera** — koliko servera se ažurira istovremeno (podrazumevano 2; kod izabranih
  servera dostupno kada su izabrana bar dva).
- **Restartuj server ako je potrebno** — samo u okviru trajanja.
- Mejl: **Pošalji alarm ako nešto ne uspe ili bude preskočeno** i/ili **Uvek pošalji izveštaj**.
  Posle svakog izvršavanja ide jedan zbirni mejl za sve servere.

### Pravila politika

- Ako za tenant važi više politika, sve se izvršavaju, jedna za drugom, redom kojim su zakazane.
  Izvršavanje koje je čekalo duže od svog trajanja se preskače.
- Kada se server obriše, uklanja se iz svih politika; politika kojoj je to bio jedini server briše
  se zajedno sa njim.
- Pauzirana politika servera vraća server pod politike tenanta. Server se potpuno izuzima iz
  automatskog patchinga prekidačem **Bez automatskog patchinga** (Patching → server → Politika).
- Nova primena ne počinje ako do kraja trajanja ostaje manje od 30 minuta, a restart se ne radi
  posle isteka trajanja.
- Na serverima gde primenu odobrava superadmin, politika koju nije sačuvao superadmin samo
  proverava ažuriranja.
- Rezultati su u **Patching → Izvršavanja** i u kalendaru.

## Skripte imaju prednost

Dok se na serveru izvršava skripta, patching tog servera čeka. Ako je za server skripta zakazana u
narednih 30 minuta, primena ažuriranja i restart čekaju da ona prođe.

## Mejlovi

Mejlovi rasporeda idu primaocima sa stranice **Alarmi**, svakom na jeziku izabranom za tog
primaoca, i samo ako su email alarmi tenanta uključeni (glavni prekidač).
