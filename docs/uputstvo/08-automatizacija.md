# 8. Automatizacija

Stranica **Operacije → Automatizacija** sadrži pravila koja sama izvršavaju korake kada se nešto
desi u aplikaciji. Korak je skripta, pauza, webhook ili mejl. Primeri: kada disk pređe 90 %, pokreni
čišćenje; kada server ode offline, javi u Teams i pošalji mejl; kada je UPS na bateriji duže od 10
min, pokreni skriptu na serverima, sačekaj 2 min, pa pokreni drugu.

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
- **Koraci** — šta pravilo radi, redom (vidi „Koraci“ ispod).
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
  pravilo čeka (podrazumevano najduže 30 min), pa se preskače.
- **Najviše na sat** — pravilo okida najviše toliko puta na sat (podrazumevano 10); preko toga se
  preskače. Štiti od lavine, npr. kad padne ceo tenant i svaki server okine pravilo.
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

## Koraci

Pravilo ima jedan ili više koraka koji se izvršavaju redom (**Dodaj korak**, strelice za
pomeranje, kanta za uklanjanje). Za svaki korak se bira šta se radi **pri neuspehu**: **stani**
(podrazumevano — ostali koraci se ne izvršavaju) ili **nastavi sa sledećim korakom**.

| Korak | Šta radi |
|---|---|
| **Skripta** | Skripta iz biblioteke. **Izvrši na:** serveru na kome se desio događaj (podrazumevano, npr. čišćenje diska na serveru čiji je disk pun) ili **izabranim serverima** (jedan ili više, npr. kada server ode offline, skripta na drugom serveru proverava mrežu ili pokreće rezervni servis). Izabrani serveri su na vrhu liste, numerisani, a redosled se menja prevlačenjem mišem. Kod dva ili više servera bira se **Istovremeno na svim serverima** ili **Redom, jedan po jedan** (sledeći server tek kad se skripta završi na prethodnom; ako ne uspe na nekom, važi „Pri neuspehu“ — stani ili nastavi sa sledećim serverom). Sledeći korak počinje tek kada se skripta završi; korak je neuspešan ako skripta nije uspela na bar jednom serveru. |
| **Sačekaj** | Pauza od 1 do 1440 min pre sledećeg koraka. Čekanje preživljava restart Server Managera. Ne može biti poslednji korak. |
| **Webhook** | Poziv drugog sistema (HTTP POST sa JSON telom). **Oblik:** Opšti JSON, n8n, Slack, Microsoft Teams ili Telegram — oblik popunjava predlog URL-a i tela, koji se mogu menjati. Prazno telo = sva polja događaja kao JSON (zgodno za n8n). Opciona zaglavlja (npr. `Authorization: Bearer …`). URL i vrednosti zaglavlja se čuvaju šifrovano i posle čuvanja se ne prikazuju (prazno polje pri izmeni = zadrži sačuvano). Poziv traje najduže 10 s, uz jedan ponovni pokušaj ako server ne odgovori ili vrati grešku 5xx. **Proveri TLS sertifikat** se isključuje za sistem sa sopstvenim sertifikatom. |
| **Mejl** | Mejl **primaocima alarma tenanta** (svako dobija tekst događaja na svom jeziku) ili **posebnim adresama** (uz izbor jezika). Šalje se odmah, mimo sažetka. Prazan naslov ili tekst = podrazumevani (pravilo, događaj, resurs, vrednost, vreme). |

U tekstu webhook-a i mejla mogu se koristiti zamene: `{{event}}` (naziv događaja), `{{resource}}`
(server, uređaj…), `{{value}}` (npr. 95% ili ime kontejnera), `{{time}}`, `{{tenant}}`, `{{rule}}`
i `{{message}}` (sve u jednom redu, npr. „[Firma] Server otišao offline: web-01“).

Primer — Telegram: oblik **Telegram**, u URL upiši token bota
(`https://api.telegram.org/bot<TOKEN>/sendMessage`), a u telu `<CHAT_ID>` zameni ID-jem grupe.
Za Microsoft Teams URL se dobija u Teams-u preko Workflows („Post to a channel when a webhook request
is received“).

Za trigger **„Server otišao offline“** treba izabrati druge servere u koraku skripte: server koji je
pao obično nije dostupan ni za skriptu.

Kada skripta ide na izabrane servere, naziv izvršavanja u istoriji i logovima sadrži i server na
kome se desio događaj, npr. „[Automatizacija] Provera mreže (događaj: web-01)“.

**Test** (dugme levo dole u formi) prikazuje šta bi pravilo izvršilo — kojim redom i na kojim
serverima — bez izvršavanja i bez čuvanja.

Ako se obriše skripta pravila, pravilo se briše. Ako se obriše server koji je cilj koraka, uklanja
se iz koraka; pravilo čiji korak ostane bez ijednog servera se briše. Ako se obriše resurs koji
pravilo prati, uklanja se iz pravila; pravilo kome je to bio jedini resurs se briše.

**Restart i gašenje servera** (u pripremi): pravilo sa takvim korakom može da sačuva, menja i briše
samo superadmin; operater ga vidi sa katancem i može samo da ga uključi ili isključi.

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

U listi pravila kolona **Događaj na** pokazuje šta se prati, a kolona **Koraci** šta pravilo radi
i gde.

Tab **Događaji** prikazuje svaki događaj iz aplikacije (poslednjih 30 dana) i ishod po pravilu:
**okinuto**, **greška**, **cooldown**, **uslov nije ispunjen** (npr. vrednost ispod praga),
**čeka do HH:MM** (traje duže od), **čeka (patching u toku)**, **pauza do HH:MM** (korak
„Sačekaj“), **otkazano** (npr. oporavak), **preskočeno** (i **ograničenje na sat**) ili **van
vremenskog prozora**. Ispod ishoda je red sa koracima, npr. „1. Skripta web1, web2 ✓ · 2. Webhook
hooks.slack.com ✗“; prelaz mišem pokazuje grešku. Pravilo koje je bilo usred koraka kada je Server
Manager restartovan dobija „greška (prekinuto restartom aplikacije)“.
Tako se vidi zašto pravilo jeste ili nije reagovalo. Merenja CPU, RAM i diska se ne upisuju, osim
kada zbog njih neko pravilo okine.

Tab **Istorija** prikazuje izvršavanja pokrenuta pravilima: pravilo, skripta, vreme i ishod. Ova izvršavanja se vide i u Logovima, sa oznakom „[Automatizacija]“ u nazivu skripte.
