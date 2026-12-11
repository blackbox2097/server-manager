# Server Manager — obrasci korisničkog interfejsa

Ovaj dokument opisuje kako je napravljen interfejs i koja pravila važe za nove stranice i
funkcije. Aplikacija je dovoljno porasla da svaka nova funkcija mora da izgleda i radi kao
postojeće: iste komponente, isti raspored, isti mehanizmi (dozvole, audit, pomoć, zakazivanje).
Arhitektura je opisana u `docs/arhitektura.md`.

Kod frontenda je u `frontend/src/`. Stanje: verzija 1.0.0, decembar 2026.

---

## 1. Osnovna pravila

- **Jezik interfejsa:** engleski (podrazumevani) i srpski (latinica sa dijakriticima, ekavica),
  po izboru korisnika — vidi poglavlje 14. Komentari u kodu su na srpskom, bez dijakritika.
- **Tema:** tamna. Pozadina stranice je `bg-gray-950`, kartice `bg-gray-900`, ivice
  `border-gray-800`, akcentna boja `brand-*` (Tailwind konfiguracija).
- **Font:** Outfit (`@fontsource-variable/outfit`, učitava se u `main.jsx`, ide uz aplikaciju —
  bez CDN-a); podešen u `index.css` (body) i kao `font-sans` u `tailwind.config.js`. Monospace
  (`font-mono`) ostaje sistemski.
- **Ikonice:** `lucide-react`. Akcije u tabelama su samo ikonice, uz `title` sa opisom.
- **Datumi i vreme:** `toLocaleString('sr')` / `toLocaleDateString('sr')`.
- **Postojeća komponenta ima prednost.** Pre pravljenja nove komponente proveriti
  `components/ui/index.jsx` i `utils/`. Ako nešto nedostaje, dodaje se tamo da bi bilo dostupno
  svima, a ne lokalno u jednoj stranici.

## 2. CSS klase (`index.css`)

| Klasa | Namena |
|---|---|
| `card` | Okvir sekcije (stapa se ka dnu sa pozadinom i izranja pri otvaranju, vidi `card-solid`). Za tabelu: `card p-0 overflow-hidden` |
| `btn-primary` | Glavna akcija stranice ili forme (Sačuvaj, Novi …) — jedna po kontekstu |
| `btn-secondary` | Sporedna akcija (Otkaži, Test, Osveži) |
| `btn-danger` | Brisanje i druge nepovratne akcije |
| `btn-ghost` | Ikonice u tabelama (`btn-ghost py-1 px-2`); brisanje dodatno `text-red-500` |
| `input` | Polje, `select`, `textarea`. U zaglavlju stranice: `input py-1.5 text-sm` |
| `label` | Natpis iznad polja |
| `badge-{green,red,yellow,gray,blue,purple,orange}` | Bedževi (najčešće kroz `<Badge color=…>`) |
| `meter-bar`, `meter-fill` | Trake za procente (kroz `<MeterBar>`) |
| `card-solid` | Uz `card`, za panel koji pluta preko drugog sadržaja (npr. panel uređaja u racku): puna pozadina i okvir, bez stapanja i animacije. Svaka obična `card` se ka dnu stapa sa pozadinom (okvir bledi ka dnu) i blago izranja pri otvaranju stranice, jedna za drugom po redosledu na stranici — i kad su u različitim omotačima, npr. sekcije sa naslovom (bez animacije uz „smanji pokrete“). Redosled postavlja `useCardStagger` na `<main>` u Layout-u, ne CSS; pri promeni tenanta kartice se sakriju dok ne stignu novi podaci (API zahtevi završeni, DOM miran), pa sve ponovo izranjaju redom (CARD_STAGGER_V1). Stranica zato ne treba ništa posebno da radi — dovoljna je klasa `card`. Izuzetak: podatke od kojih zavisi da li se kartica uopšte prikazuje (npr. semafori na Dashboard-u) učitati u istom talasu (`Promise.all`) — kartica koja stigne kasnije izranja posle ostalih (DASH_NAS_SYNC_V1). Kartica unutar druge kartice ne izranja sama, nego zajedno sa roditeljem (CARD_NESTED_V1) |
| `nav-active` | Aktivna stavka sidebara: indigo sleva nadesno do providnog, tanka svetla traka levo |
| `row-active` | Izabrani red u listi (npr. server na Monitoring-u): indigo **zdesna nalevo**, traka desno, prigušenije od `nav-active` jer je površina veća |
| `glass` | Kontrole u traci iznad liste (pretraga, filteri, izvoz): providne sa zamućenjem, kao padajući meniji. Dodaje se uz `input`/`btn-secondary` |
| `ExpandPanel` + `useClosing()` | Otvoreni red tabele se glatko razmotava i smotava: `<td className="px-3"><ExpandPanel closing={closing.has(id)} className="py-3">…</ExpandPanel></td>` (vertikalni padding ide u `className`, ne u `td`). Panel meri stvarnu visinu sadržaja (`ResizeObserver`) i prelazi na nju, pa kad podaci stignu naknadno (interfejsi, grafikoni), sadržaj se prvo iscrta, a tek onda visina glatko poraste. Pri zatvaranju se sadržaj zamrzne (ne crta se ponovo) dok se ne smota; `contain: layout paint` drži promene unutra van rasporeda ostatka stranice. Komponenta detalja treba da bude `memo` (da je osvežavanje liste ne crta ponovo). Zatvaranje: `close(id, done)` iz `useClosing()` drži red dok traje animacija, pa poziva `done()` (mrežni uređaji, UPS, NAS). Ranije klase `.expand-in`/`.expand-out` su uklonjene |
| `page-bar` | Zalepljena traka na vrhu stranice (`sticky top-0 z-10 py-2 page-bar`): providna sa zamućenjem, sadržaj ispod se vidi zamućen |
| `useColumnWidths` + `ColumnResizer` | **Ručno podešavanje širine kolona** (sve liste): ručka na desnoj ivici zaglavlja (`th` je `relative`), dupli klik = najmanja širina u koju sadržaj staje. Donja granica je najširi sadržaj kolone — sadržaj ćelije i naslov su u `<div/span data-cw="ključ" className="w-max">` (ne prelama se, meri se); u ćeliji sa više redova meri se samo glavni red (npr. naziv), a opis ispod i dalje se skraćuje. Ostatak širine uzima **prazna kolona** `COL_SPACER` (`filler: COL_SPACER`) koja stoji ispred završnih kolona bez naziva (akcije) — tako svaka ivica pomera tačno svoju kolonu (da je ostatak uzimala kolona sa podacima, npr. Naziv levo, prevlačenje bi pomeralo susednu kolonu). `withSpacer(cols)` je ubacuje u niz kolona; u posebnim tabelama se doda `<col>`, prazan `<th />` i prazan `<td />` (i `colSpan` reda sa detaljima +1). `fixed` kolone nemaju ručku (bez podrazumevane širine — po sadržaju). Širine se pamte u pregledaču (`localStorage` `sm-colw:<ključ>`). **Generička `<Table>`:** samo dodati `resizeKey="ključ"` (prazna kolona se dodaje sama; kolone bez naziva su fiksne; `col.width` je podrazumevana širina, `name` podrazumevano 260px; `col.resizable: false` isključuje ručku; `col.stretch: true` = sadržaj se širi sa kolonom (trake CPU/RAM/Disk; ćelija je u `data-cw-fill`, za merenje najmanje širine se privremeno postavi na `max-content`, podrazumevano 200px; u posebnim tabelama ručno: `<div data-cw-fill="ključ" className="min-w-[96px]">` oko trake — trake se u listama uvek šire sa kolonom, nikad fiksna širina); `resizeWrap={['opis']}` = kolone čiji se dugačak sadržaj prelama — granica je samo naslov, podrazumevano 280px) — dugme za vraćanje je ikonica u zaglavlju poslednje kolone. **Posebne tabele** (mrežni uređaji, UPS, NAS, Patching): `<colgroup>` sa `colw.width(k)`, zaglavlja `<ResizeTh colw={colw} k="…">`, u traci `<ColumnsResetButton colw={colw} />` (ikona `Columns3`, vidi se samo kad postoje sačuvane širine). Hook se poziva pre ranog `return`-a (pravila hook-ova) |
| `badge-green/red/yellow/orange/blue/purple` | Bedževi (stanja i tipa: Proxmox, Hyper-V, ESXi, Docker…) u **neon** stilu (providna pozadina, svetao obod, sjaj). Tačka u statusnom bedžu ima `badge-dot`, a kod offline (UPS: i prazna baterija) i `badge-dot-blink` (sporo trepće) |
| `section-title`, `chip`, `chip-red`, `chip-yellow` | Naslov sekcije/grupe iznad kartice sa listom (veći i svetliji od zaglavlja kolona) i mali čipovi uz njega (broj stavki, broj problema) |
| `dropdown-down`, `dropdown-up` | Padajući meni (otvara se nadole / nagore): deo uz dugme se stapa sa sadržajem ispod, daleki kraj je pun, zamućenje ispod, stavke izranjaju jedna za drugom. Stavke idu u unutrašnji `<div>` (tu je i skrol), da okvir ne skroluje sa sadržajem |

## 3. Komponente (`components/ui/index.jsx`)

| Komponenta | Upotreba |
|---|---|
| `Spinner` | Učitavanje. Za celu stranicu: centriran, `size={28}`, `text-brand-500` |
| `StatusBadge` | Status `online` / `warning` / `offline` / `unknown` sa tačkom (Online, Upozorenje, Offline, Nepoznato). Opcioni `label` menja samo tekst — interfejsi mrežnih uređaja: `Up` / `Down` (IFACE_UPDOWN_V1) |
| `Badge` | Svaki drugi bedž: tip uređaja, način veze, stanje opcije |
| `MeterBar`, `MetricCell`, `DiskCell` | CPU/RAM/disk. Boje: < 75 % zeleno, 75–89 % žuto, ≥ 90 % crveno (gradijent u boji stanja sa blagim sjajem; iste nijanse kao `green-400`/`yellow-400`/`red-400` u ostatku aplikacije). `status="ok|warn|bad"` za drugačije pragove (baterija UPS-a: < 50 % žuto, < 20 % crveno). `DiskCell` prikazuje sistemski disk i upozorava kad je neki drugi disk kritičan |
| `Alert` | Poruka u stranici ili formi: `info`, `success`, `warning`, `error` |
| `Modal` | Forme i detalji. `size="lg"` (podrazumevano, uzak) ili `size="xl"` (širok, dve kolone) |
| `ConfirmDialog` | Potvrda akcije; `danger` za brisanje |
| `Empty` | Prazna lista: ikonica, naslov, podnaslov, opciono dugme |
| `Table` | Sve liste (poglavlje 5) |
| `formatUptime`, `formatUptimeFull`, `formatNetSpeed` | Formatiranje vrednosti |
| `exportToXlsx` | Izvoz liste u Excel (ExcelJS se učitava tek pri izvozu) |

Ostale deljene komponente:

| Komponenta | Upotreba |
|---|---|
| `HelpBox` | Sklopivi blok „ⓘ Kako ovo radi?“ (poglavlje 9) |
| `ScheduleBuilder` | Izbor rasporeda bez pisanja crona (poglavlje 10) |
| `ProcessListModal` | Lista procesa servera |
| `RestoreGate` | Zaključava ceo UI dok traje restore baze |
| `rack/Faceplate`, `rack/PortStrip` | Crtanje prednje ploče uređaja iz JSON modela |
| `charts/AreaHistory` | **Svaki grafikon istorije** (recharts): površina sa gradijentom, linija sa blagim sjajem, isprekidana horizontalna mreža, tooltip sa svim serijama. `series: [{ key, label, color, fill, fillOpacity }]`, boje iz `CHART_COLORS` (indigo, cijan, fuksija, zelena, plava — dekorativne; stanje nose trake). `fill: false` = samo linija. **Vremenska osa:** `range={[od, do]}` (ms, podaci sa `t` u ms) — osa uvek pokriva ceo izabrani period, oznake su ravnomerne po vremenu (pune minute/sate/dane), pa kad podataka ima manje, kriva zauzima samo desni deo (bez `range` osa ide samo preko postojećih tačaka i svi periodi izgledaju isto). **`RangePicker`** (`value`, `options: [[vrednost, 'oznaka']]`, `onChange`, `busy`) je izbor perioda u gornjem desnom uglu kartice grafikona (NAS, Monitoring); dok stižu novi podaci, stari grafikon ostaje (providniji). `yWidth` (podrazumevano 48) za šire oznake ose (npr. „0.25 KB/s“). Rupa u podacima = `null` (ne 0) — linija se spaja preko nje. Nov grafikon ide kroz ovu komponentu, ne direktno kroz recharts |
| `charts/RingGauge` | Prsten za jednu „glavnu“ vrednost u % (detalji servera na Monitoring-u): boja serije iz grafikona kad je u redu (`colors`, npr. `CHART_COLOR_PAIRS[i]`), žuto/crveno na istim pragovima kao `MeterBar`, broj u sredini. `inverse` za vrednosti gde je nisko loše (baterija: ≤ 40 žuto, ≤ 20 crveno). U redovima tabela ostaje `MeterBar` |
| `Select` | **Umesto `<select>` svuda** (forme i filteri): isti API (`className`, `value`, `onChange` sa `e.target.value`, `disabled`, deca `<option>`/`<optgroup>`), ali lista je u stilu `dropdown-down`/`dropdown-up` — nativnu listu crta OS i ne može se stilizovati. Lista je u portalu (ne seče je modal), okreće se nagore kad dole nema mesta; tastatura: strelice, Enter, Esc. Vrednosti su stringovi, kao kod nativnog |
| `layout/Layout` | Sidebar, izbor tenanta, korisnički meni |
| `OrderedPicker` | **Izbor više stavki kad je redosled bitan** (ciljevi koraka automatizacije, serveri patching politike): izabrane stavke su na vrhu, numerisane, i **prevlače se mišem** (ručica `GripVertical`), neizabrane ispod sa checkbox-om. `value` = niz id-jeva u redosledu (ORDER_PICK_V1). Gde redosled nije bitan ostaje obična lista sa štikliranjem |
| `Switch` | **Uključeno/isključeno jednim klikom** u listama (pravilo aktivno, raspored pauziran, grupa uključena) umesto tekstualnih dugmadi ili ikonica pauze; `label` = stanje desno od prekidača. Kad korisnik nema dozvolu, umesto prekidača ide bedž stanja (SWITCH_V1). U formama za „aktivno“ i dalje može checkbox |
| `useDismiss(open, onClose, ...refs)` | **Svaki sopstveni padajući meni/popover** (`dropdown-down`/`dropdown-up`): zatvara ga klik van datih elemenata i taster Esc. Ref se kači na zajednički omotač dugmeta i menija (`<div className="relative" ref=…>`), pa klik na samo dugme i dalje radi kao prekidač. `Select` ovo ima ugrađeno |

## 4. Raspored stranice

Svaka lista ima isti raspored:

```
┌─────────────────────────────────────────────────────────────────────┐
│ Naslov                               [filter] [pretraga] [+ Novi]   │  ← sticky zaglavlje
│ 12 od 40 skripti                                                    │
├─────────────────────────────────────────────────────────────────────┤
│ (HelpBox, ako stranica ima pravila koja nisu očigledna)             │
│ ┌ card p-0 ───────────────────────────────────────────────────────┐ │
│ │ Table                                                           │ │
│ └─────────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────┘
```

- **Zaglavlje** je lepljivo (`sticky top-0 z-10 bg-gray-950 py-2 border-b border-gray-800/50`):
  - levo: naslov `text-lg font-semibold text-gray-100` i brojač `text-sm text-gray-500`; kad je
    filter aktivan, brojač glasi „X od Y“
  - desno: filteri, pretraga (ikonica `Search` u polju, `title` kaže po čemu se traži), pa glavno
    dugme
- **Stanja**, ovim redom:
  1. nije izabran tenant → „Odaberi tenant.“
  2. učitavanje → centriran `Spinner`
  3. nema podataka → `Empty`, sa dugmetom za dodavanje ako korisnik ima dozvolu
  4. filter ne vraća ništa → kratka poruka („Nijedna … ne odgovara pretrazi.“)
  5. podaci → tabela
- **Pretraga i filteri** postoje na listama Serveri, Mrežni uređaji, Skripte, Zakazivanje i
  Automatizacija, i rade na isti način. Izvršavanje namerno nema pretragu.
- Lepljivo zaglavlje je primenjeno na liste. Alarmi, Backup i Izvršavanje su svesno izostavljeni
  jer nemaju klasičnu listu.

## 5. Tabele

```jsx
<div className="card p-0 overflow-hidden">
  <Table rows={rows} defaultSort={{ key: 'name', dir: 'asc' }} columns={[
    { key: 'name', label: 'Naziv', render: r => …, sortValue: r => r.name },
    { key: 'actions', label: '', sortable: false, render: r => … },
  ]} />
</div>
```

- Kolona: `key`, `label`, opciono `render`, `width`, `sortable` (podrazumevano `true`), `sortKey` ili
  `sortValue` za sortiranje po izvedenoj vrednosti. Sortiranje je prirodno (brojevi u nazivima,
  bez obzira na velika i mala slova); prazne vrednosti idu na kraj.
- **Kolone servera i mrežnih uređaja su na jednom mestu:** `utils/serverColumns.jsx`
  (`getServerColumns`) i `utils/networkDeviceColumns.jsx` (`getNetworkDeviceColumns`). Sve
  stranice koje prikazuju te liste (Serveri, Monitoring, pregled statusa sa Dashboard-a) koriste
  njih. Nova kolona se dodaje tamo, ne u pojedinačnu stranicu.
- **Kolona naziva:** naziv `font-medium text-gray-200`, ispod opis `text-xs text-gray-600`, a pored
  naziva bedževi tipa (npr. Proxmox, Hyper-V, Docker, virtualizacija, veza ka hipervizoru).
- **Kolona akcija** je poslednja, bez naslova: ikonice `btn-ghost py-1 px-2`. Akcije koje korisnik
  nema pravo da izvrši se ne prikazuju.
- Mrežni uređaji koriste definicije kolona, ali ne i generički `Table`, jer imaju red koji se
  otvara sa grupisanim interfejsima.
- **Svaka lista uređaja je u kartici** (`card p-0 overflow-hidden`, unutra `overflow-x-auto`) —
  serveri, mrežni uređaji, UPS, NAS — i kad koristi sopstvenu `<table>`.
- **Grupe u listi** (Serveri: Hipervizori / Docker / Serveri; Mrežni uređaji: lokacije; pregled
  statusa: tenanti): svaka grupa je **sopstvena kartica**, a iznad nje naslov `section-title` sa
  `chip`-om za broj stavki i `chip-red`/`chip-yellow` samo kad u grupi ima offline/upozorenja.
  Kolone imaju fiksne širine (`table-fixed` + `<colgroup>`), da budu poravnate kroz sve grupe.
- **Više izvora podataka, isti prikaz** (npr. NAS: TrueNAS, Synology, QNAP): kolone i polja se ne
  menjaju po izvoru. Izvor koji nema podatak ostavlja polje prazno (`—`, `text-gray-600`); razlike u
  značenju idu u podatke (npr. kolona „Vrsta“, „Pripadnost“), ne u naslove kolona. Backend za to
  ima ugovor polja (`NAS_CONTRACT_V1` u `nas_poller.py`).

## 6. Forme

- Forma je u `Modal`-u. Naslov: „Novi …“ ili „Uredi: <naziv>“.
- **Široke forme** (`size="xl"`, dve kolone `grid grid-cols-1 lg:grid-cols-2 gap-5`) koriste se za
  entitete sa mnogo polja: server, mrežni uređaj, UPS, NAS. Ostalo ostaje na uskom modalu.
- Polja: `label` iznad `input`. Srodna kratka polja idu dva u redu (`grid grid-cols-2 gap-3`).
- Dugmad u podnožju modala, desno: `btn-secondary` „Otkaži“, pa `btn-primary` „Sačuvaj“. Za vreme
  čuvanja dugme je onemogućeno i prikazuje `Spinner`.
- **Greška sa servera** se prikazuje u formi kao `<Alert type="error">` sa
  `err.response?.data?.detail`. Backend zato vraća poruke na srpskom, razumljive korisniku.
- Lozinke i tajne se nikad ne vraćaju u formu. Prazno polje pri izmeni znači „ne menjaj“, i to
  piše u placeholder-u („ostavi prazno da zadržiš staru“).
- Polja koja mogu da nasleđuju globalnu vrednost (npr. pragovi servera): prazno = globalna
  vrednost (placeholder „globalni“), `0` = isključeno.
- **Tajna unutar liste u JSON-u** (npr. URL i zaglavlja webhook-a u koraku pravila): API vraća samo
  nagoveštaj (`urlHint`, `hasValue`) i `secretRef` („pravilo:korak“); forma ga vraća uz prazno polje,
  pa backend uzima sačuvanu (šifrovanu) vrednost. Tako radi i **Kopiraj** (AUTO_STEPS_V1).
- **Lista koraka** (pravilo automatizacije): svaki korak je kartica `rounded-lg border
  border-gray-800 bg-gray-900/40 p-3` — redni broj u krugu, `Select` vrste i dugmad gore/dole/ukloni
  (`btn-ghost`), ispod polja te vrste; „Dodaj korak“ je `btn-secondary` preko cele širine.
- **Dugme „Test“** (levo u podnožju, `btn-secondary` sa `FlaskConical`): prikazuje šta bi se
  izvršilo, bez izvršavanja, u okviru `border-brand-700/50 bg-brand-900/30` iznad podnožja. Greška i
  rezultat testa se sami dovode u vidno polje (forma sa više koraka skroluje).

## 7. Dozvole u interfejsu

- `useAuthStore().hasPerm('perm_…')` vraća `true` za superadmina i za operatera koji ima tu
  dozvolu u aktivnom tenantu.
- **Šta korisnik ne sme da radi, ne vidi:** dugme se ne prikazuje (ne prikazuje se onemogućeno).
- Stavka koju sme da menja samo superadmin (pravilo automatizacije sa restartom/gašenjem) u listi
  dobija ikonicu katanca (`Lock`, amber) sa objašnjenjem u `title`; operater vidi samo prekidač.
- Stranice samo za superadmina imaju `superadminOnly` u ruti (`App.jsx`) i u stavci sidebar-a.
- Provera u UI-ju je samo za prikaz. Svaki endpoint mora sam da proveri dozvolu
  (`check_tenant_perm`, `require_superadmin`).
- Nova vrsta resursa sa sopstvenim upravljanjem dobija novu dozvolu (kao `perm_network_manage`,
  `perm_ups_manage`, `perm_nas_manage`). Dozvola se dodaje u `operator_tenants` (`schema.sql`), u
  `check_tenant_perm`, u formu dodele dozvola (`pages/admin/Users.jsx`) i u `hasPerm`.

## 8. Tenant i podaci uživo

- Skoro sve stranice rade u kontekstu **aktivnog tenanta** (`useAuthStore().activeTenant`, birač u
  vrhu stranice). Promena tenanta ponovo učitava podatke stranice.
- **Podaci uživo:** stranica se pretplaćuje sa `ws.on('<događaj>', cb)` i odjavljuje u čišćenju
  `useEffect`-a. **Nikad `ws.connect()` u stranici** — konekciju otvara samo `App.jsx`. Spisak
  događaja je u `arhitektura.md`, poglavlje 8.
- Posle akcije koja menja podatke (čuvanje, brisanje) lista se ponovo učitava sa servera, umesto da
  se menja lokalno.

## 9. Pomoć u interfejsu

- `<HelpBox topic="…" />` prikazuje sklopivi blok „ⓘ <naslov>“, podrazumevano zatvoren.
- Svi tekstovi su u `utils/helpTexts.js` (srpski, `HELP[topic] = { title, items }`) i
  `utils/helpTexts.en.js` (engleski, `HELP_EN`); `**tekst**` je podebljano. Tekst se ne piše
  direktno u stranicu. Tema bez engleskog teksta prikazuje se na srpskom.
- Pomoć dobija svaka funkcija čija pravila nisu očigledna iz same forme (zakazivanje, obuhvat
  patching politika, uvoz CA sertifikata). Ti tekstovi su osnova korisničke dokumentacije i
  menjaju se zajedno sa ponašanjem funkcije.

## 10. Zakazivanje

- Svaki raspored u aplikaciji koristi `ScheduleBuilder`: Jednom / Dnevno / Nedeljno / Mesečno / Na
  svakih N / Napredno (cron). Ispod izbora se vidi rečenica sa opisom i sledeća tri pokretanja
  (računa ih backend, istim parserom i vremenskom zonom kao zakazivanje).
- Tekstualni opis rasporeda (`describeSchedule`) i pretvaranje forma ↔ cron su u
  `utils/scheduleText.js`. Cron je standardni (0/7 = nedelja).
- Nova vrsta zakazanog posla se **ne pravi kao posebna stranica**, nego kao nova kategorija
  objedinjenog zakazivanja: red u `schedules`, izvršilac u backendu, boja kategorije u listi i
  kalendaru.

## 11. Ostali zajednički mehanizmi

- **Web interfejs uređaja/servera:** dugme sa ikonicom globusa poziva `openWebProxy(endpoint,
  label)`. Funkcija otvara tab odmah u istom kliku (inače ga browser blokira kao popup) i upisuje
  adresu kad backend dodeli port.
- **Panel detalja koji se otvara klikom** (npr. izabran uređaj u racku): pluta preko sadržaja
  (`fixed`, desno, `z-30`, senka, sopstveni skrol), ne kao flex kolona koja sužava stranicu.
- **Izvoz u Excel:** `exportToXlsx(filename, columns, rows)` sa istim kolonama koje vidi korisnik.
- **Brisanje:** uvek kroz `ConfirmDialog danger`, sa nazivom stavke u poruci.
- **Audit (Logovi):** svaka nova akcija koja se upisuje u audit dobija:
  - čitljiv naziv u mapi `actionLabel` (`pages/servers/Logs.jsx`; `AdminLogs.jsx` je preuzima)
  - prikaz detalja u `LogRow`, ako ima posebne detalje
  - filter dugme u `CATEGORIES` na obe stranice, ako je u pitanju nova grupa akcija (prefiks, npr.
    `ups.`)
- **Dashboard:** svaka kategorija (Serveri, Mrežni uređaji, UPS, NAS) je jedan `StatRow`: naslov levo,
  kompaktne kartice po statusu desno, sopstvena boja akcenta, prigušene nule. Klik na karticu vodi
  na pregled statusa.

## 12. Sidebar

| Grupa | Stavke |
|---|---|
| — | Dashboard |
| Serveri | Spisak servera, Monitoring, SSH ključevi |
| — | Mrežni uređaji, UPS, NAS |
| Operacije | Skripte, Izvršavanje, Patching, Zakazivanje, Automatizacija |
| — | Alarmi, Logovi |
| Infrastruktura | Lokacije i rackovi, Modeli uređaja (superadmin) |
| Admin (superadmin) | Tenanti, Operateri, SMTP, Logovi (svi tenanti), Backup |

Nova stranica ide u postojeću grupu kojoj po smislu pripada. Nova grupa se otvara samo za novu
celinu (kao što je bila Infrastruktura).

Grupe se otvaraju/zatvaraju animirano (`.nav-collapse`, NAV_ANIM_V1): stavke su uvek u DOM-u, a
visina prelazi 0fr ↔ 1fr; zatvorena grupa je `inert`. Stanje se pamti u pregledaču
(`sm-nav-groups`), a grupa sa aktivnom stranicom je uvek otvorena.

## 13. Provera pre puštanja nove funkcije

- [ ] Koristi postojeće komponente i klase; raspored je kao na ostalim stranicama
- [ ] Liste: lepljivo zaglavlje, brojač, pretraga/filter (ako lista može da bude dugačka), sva
      stanja (tenant, učitavanje, prazno, filter)
- [ ] Dugmad su sakrivena prema dozvolama, a backend proverava iste dozvole
- [ ] Svi tekstovi idu kroz `t()` i postoje u `en.json` i `sr.json` (poglavlje 14)
- [ ] Greške sa servera su prikazane u formi
- [ ] Akcije se upisuju u audit, imaju naziv u Logovima i, ako treba, filter dugme
- [ ] Događaji koji treba da obaveste korisnika idu kroz postojeći digest i tenant prekidače
- [ ] Zakazani poslovi su kategorija objedinjenog zakazivanja
- [ ] Ako pravila nisu očigledna, postoji `HelpBox` sa tekstom u `helpTexts.js`
- [ ] Ažurirani su `docs/arhitektura.md`, ovaj dokument i, ako se menja instalacija, `README.md`

## 14. Prevod (i18n)

Interfejs je na engleskom (podrazumevano) i srpskom (I18N_V1, `i18next` + `react-i18next`).

- Tekstovi su u `src/i18n/locales/en.json` i `sr.json`, sa **ključevima po značenju**, grupisanim
  po modulu (`nav.*`, `dashboard.*`, `status.*`, `common.*` …). Novi tekst se dodaje u oba fajla.
- U komponenti: `const { t } = useTranslation();` pa `t('dashboard.total')`. Van komponente
  (pomoćne funkcije): `i18n.t(...)` iz `src/i18n`. Svaka stranica i komponenta koja prikazuje tekst
  koristi `useTranslation()`, da bi se ponovo iscrtala pri promeni jezika.
- Promenljivi deo: `t('dashboard.by', { name })` sa `{{name}}` u tekstu.
- Množina: `t('dashboard.serverCount', { count })` i ključevi `_one` / `_few` / `_other` (srpski
  ima tri oblika: 1 server, 2 servera, 5 servera; engleski `_one` / `_other`).
- Datumi: format je **isti na oba jezika** — `toLocaleString(dateLocale())` (uvek `sr-Latn-RS`).
  Kad se ispisuju nazivi dana ili meseca (`weekday` / `month: 'long'|'short'`), koristi se
  `nameLocale()` (`sr-Latn-RS` ili `en-GB`).
- Nazivi koji su isti na oba jezika (Online, Offline, Dashboard, UPS, NAS, Switch/Router) ipak
  idu kroz ključ, da bi se mogli promeniti na jednom mestu.
- Jezik korisnika je u bazi (`users.language`, menja se u korisničkom meniju — `PUT
  /api/auth/language`) i važi na svakom računaru; pre prijave važi poslednji izabrani u
  pregledaču (`localStorage` `sm-lang`). Svaki API zahtev nosi `Accept-Language`.
- Vrednosti koje se čuvaju u bazi kao tekst (tip kabla `Konzolni`/`Drugo`, boja kabla `plava`…,
  modul `none`/`other`) ostaju iste u bazi; prevode se samo pri prikazu (`cableTypeLabel`,
  `colorLabel`, `moduleLabel` u `Cabling.jsx`). Mape naziva (`TYPE_BADGE`, `STATE_LABEL`…) koje
  koristi više mesta mogu biti `Proxy` ka `i18n.t`, pa postojeći kod `MAPA[k]` radi bez izmene.
- Tekst stanja koji dolazi sa backenda (`last_error`, `reason`, `error_message` u logu) se
  prikazuje kroz `msgT(...)` iz `utils/msgText.js`; nov takav tekst u backendu = nov red u
  `backend/app/status_messages.json`.
- Stavke sidebar-a imaju ključ prevoda kao `label`; grupe imaju i stalan `id` (pamćenje
  otvoreno/zatvoreno ne zavisi od jezika).
