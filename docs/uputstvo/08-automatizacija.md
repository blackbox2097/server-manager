# 8. Automatizacija

Stranica **Operacije → Automatizacija** sadrži pravila koja sama pokreću skriptu kada se nešto
desi na serveru. Primeri: kada disk pređe 90 %, pokreni čišćenje; kada se server oporavi, pokreni
proveru servisa.

Za pravljenje i izmenu pravila potrebna je dozvola „Upravljanje skriptama“.

Dugme **Kopiraj** u listi otvara formu za novo pravilo sa podešavanjima postojećeg (naziv dobija
„(kopija)“); pravilo se pravi tek klikom na „Sačuvaj“.

## Pravilo

Automatizacija → **Novo pravilo**:
- **Naziv pravila**.
- **Događaj** — iz spiska svih događaja aplikacije, grupisanih po vrsti (serveri, mrežni uređaji,
  UPS, NAS).
- **Događaj na** — jedan resurs te vrste ili svi u tenantu.
- **Prag (%)** — za CPU, RAM i disk (podrazumevano 90).
- **Skripta** iz biblioteke.
- **Izvrši skriptu na** — na kom serveru se skripta izvršava:
  - **serveru na kome se desio događaj** (podrazumevano), npr. čišćenje diska na serveru čiji je
    disk pun
  - **izabranom serveru**, npr. kada server ode offline, skripta na drugom serveru proverava
    mrežu, šalje obaveštenje u drugi sistem ili pokreće rezervni servis
- **Cooldown (minuta)** — najmanje vreme između dva pokretanja istog pravila na istom serveru
  (podrazumevano 15).
- **Događaj na: Svi / Izabrani** — kod „Izabrani“ štikliraju se resursi na koje pravilo važi.
- **Traje duže od (min)** — akcija se izvršava tek ako stanje traje toliko minuta (0 = odmah).
  Ako se stanje vrati pre isteka (npr. server se oporavi, struja se vrati, CPU padne ispod
  praga), akcija se ne izvršava. Primer: „UPS na bateriji“ duže od 10 min → ugasi servere.
  Čekanje preživljava restart Server Managera.
- **Samo u vremenskom prozoru** — dani u nedelji i vreme od–do (npr. noću 22:00–06:00, preko
  ponoći). Van prozora pravilo ne reaguje.
- **Najduže čekanje (min)** — dok na serveru izvršavanja traje patching ili druga skripta,
  skripta automatizacije čeka (podrazumevano najduže 30 min), pa se preskače.
- **Grupa** — pravila se mogu grupisati (dugme **Nova grupa**). Grupe su prikazane kao kartice;
  **Isključi grupu** isključuje sva pravila u njoj. Kad se grupa obriše, njena pravila prelaze u
  „Bez grupe“.

| Trigger | Kada se pokreće |
|---|---|
| Server otišao offline | Potvrđen prelazak servera u offline |
| Server se oporavio | Server se vratio iz upozorenja ili offline |
| CPU visok / RAM visok / Disk visok | Vrednost u merenju je na pragu ili iznad njega |
| Ad-hoc izvršavanje neuspešno | Ručno pokrenuta skripta nije uspela na serveru |
| Zakazano izvršavanje neuspešno | Zakazana skripta nije uspela na serveru |

Pored ovih, u spisku su i događaji ostalih delova aplikacije: Docker kontejner stao / ponovo radi,
patching završen ili neuspešan, mrežni uređaj offline / upozorenje / oporavak, UPS na bateriji /
prazna baterija / kratak prekid napajanja, NAS nedostupan / problem sa pool-om. Za događaje koji
nisu na serveru, server na kome se skripta izvršava se uvek bira.

Za trigger **„Server otišao offline“** treba izabrati drugi server u polju „Izvrši skriptu na“:
server koji je pao obično nije dostupan ni za skriptu.

Kada je izabran drugi server, naziv izvršavanja u istoriji i logovima sadrži i server na kome se
desio događaj, npr. „[Automatizacija] Provera mreže (događaj: web-01)“.

Ako se obriše skripta pravila ili server na kome se ona izvršava, pravilo se briše. Ako se obriše
resurs koji pravilo prati, uklanja se iz pravila; pravilo kome je to bio jedini resurs se briše.

## Pravila ponašanja

- Pravila za CPU, RAM i disk proveravaju se pri svakom merenju, nezavisno od statusa servera.
  Dok je vrednost iznad praga, pravilo se ponavlja najviše jednom u toku cooldown-a.
- Cooldown se računa po serveru na kome se desio događaj: pravilo za „Svi serveri“ može da se
  pokrene za više servera zaredom, i kada se skripta izvršava na istom izabranom serveru.
- Izvršavanje koje je pokrenula automatizacija ne može da pokrene drugo pravilo (nema petlji).
- Za vreme patchinga servera pravila za taj server se ne pokreću: ni „offline“ i „oporavio se“
  (restart posle ažuriranja), ni CPU, RAM i disk (povišena potrošnja tokom ažuriranja je
  očekivana).
- Pravilo može da se privremeno **isključi** i ponovo **uključi** bez brisanja.

## Istorija

U listi pravila kolone **Događaj na** i **Izvršava se na** pokazuju koji server se prati i gde se
skripta izvršava.

Tab **Događaji** prikazuje svaki događaj iz aplikacije (poslednjih 30 dana) i ishod po pravilu:
**okinuto**, **greška**, **cooldown**, **uslov nije ispunjen** (npr. vrednost ispod praga),
**čeka do HH:MM** (traje duže od), **čeka (patching u toku)**, **otkazano** (npr. oporavak),
**preskočeno** ili **van vremenskog prozora**.
Tako se vidi zašto pravilo jeste ili nije reagovalo. Merenja CPU, RAM i diska se ne upisuju, osim
kada zbog njih neko pravilo okine.

Tab **Istorija** prikazuje izvršavanja pokrenuta pravilima: pravilo, skripta, vreme i ishod. Ova izvršavanja se vide i u Logovima, sa oznakom „[Automatizacija]“ u nazivu skripte.
