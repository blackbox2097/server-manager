# 6. Patching

Stranica **Operacije → Patching** služi za proveru i instalaciju ažuriranja operativnog sistema na
serverima. Potrebna je dozvola „Upravljanje serverima“.

Podržano:
- **Linux:** Debian i Ubuntu (provereno u radu); RHEL i Alpine su pripremljeni, ali još nisu
  testirani
- **Windows** i **Hyper-V** serveri (Windows Update)

Stranica ima dva taba: **Serveri** (stanje i ručni patching) i **Izvršavanja** (rezultati zakazanog
patchinga).

## Lista servera

Kolone: Server, Stanje, Automatika (koja politika važi za server), Poslednja provera, Poslednje
ažuriranje. Katanac označava server na kome primenu odobrava superadmin.

| Stanje | Značenje |
|---|---|
| Nije provereno | Provera još nije rađena |
| Proverava… | Provera u toku |
| Pronađena ažuriranja | Ima ažuriranja koja mogu da se primene |
| Ažurno | Nema dostupnih ažuriranja |
| Čeka odobrenje | Operater je zatražio primenu, čeka se superadmin |
| Ažurira se… | Primena u toku |
| Ažurirano | Primena je završena |
| Ažuriranje neuspešno / Provera neuspešna | Vidi dijagnozu u detaljima servera |

Oznaka **restart** znači da server treba restartovati da bi ažuriranja počela da važe.

## Ručni patching

1. Klik na server → **Proveri ažuriranja**. Provera samo čita listu ažuriranja i ništa ne
   instalira.
2. Pojavljuje se lista paketa (Linux: paket, trenutna i nova verzija) ili ažuriranja (Windows: naziv,
   KB, veličina). Svi su izabrani; po potrebi se odčekiraju oni koji ne treba da se instaliraju.
   Pretraga pomaže kod dugih lista.
3. Opcije:
   - **Restartuj automatski ako je potrebno** — ako server posle ažuriranja javi da treba restart,
     restartuje se odmah, a aplikacija čeka da se vrati
   - **Pauziraj automatske updatere tokom ažuriranja** (Debian/Ubuntu) — unattended-upgrades,
     PackageKit i apt-daily se pauziraju i posle se uvek ponovo pokreću
4. **Primeni sve** ili **Primeni izabrano**. Izlaz instalacije se vidi uživo.

Drugo:
- **Odbaci proveru** briše rezultat provere bez instalacije.
- Ako je pri proveri neki drugi program koristio package manager (npr. automatsko ažuriranje),
  aplikacija to prikazuje, a primena čeka da on završi.
- Paketi koje `apt` sam zadržava („held back“) se prikazuju, ali se ne instaliraju.

**Instalacija ne zavisi od veze sa aplikacijom.** Pokreće se na samom serveru (Windows: kao zadatak
pod SYSTEM nalogom). Pad veze ili restart Server Managera ne prekida ažuriranje, a praćenje se
nastavlja kada se veza vrati.

Za vreme ažuriranja server je „utišan“: promene njegovog statusa (npr. offline zbog restarta) se
upisuju u logove, ali ne šalju mejl, a pravila automatizacije za taj server (uključujući CPU, RAM i
disk) se ne pokreću.

## Restart

Kada server posle ažuriranja treba restart, u detaljima servera postoji dugme **Restart servera**.
Ono postoji i kada „treba restart“ pokaže sama provera. Posle restarta aplikacija čeka da se server
vrati (preko SSH-a) i to beleži.

## Odobrenje superadmina

Ako je u formi servera uključeno „Patching: primenu ažuriranja odobrava superadmin“:
- operater može da pokrene proveru, ali umesto „Primeni“ vidi **Zatraži odobrenje**
- superadmin vidi zahtev (ko je tražio, koje pakete, da li sa automatskim restartom) i bira
  **Odobri i pokreni** ili **Odbij**
- operater može da povuče zahtev (**Otkaži zahtev**)
- isto važi i za restart: **Odobri restart**

## Automatski (zakazani) patching

Politike patchinga se prave u **Operacije → Zakazivanje**, kategorija Patching (vidi poglavlje
„Zakazivanje“). Politika određuje kada se radi, šta se radi (**Samo provera**, **Primeni
bezbednosna** ili **Primeni sva**), da li se server restartuje i koliko servera se radi
istovremeno.

U detaljima servera, deo **Politika**, vidi se šta važi za taj server:
- server prati politike tenanta, ili
- server ima sopstvene politike (politike tenanta se na njega ne primenjuju), ili
- automatski patching je isključen — prekidač **Bez automatskog patchinga za ovaj server**

Tab **Izvršavanja** prikazuje rezultat svakog zakazanog patchinga: po serveru da li je ažuriran,
restartovan, ažuran, preskočen ili je došlo do greške.

## Istorija i logovi

U detaljima servera je istorija patchinga (vreme, status, broj paketa, restart). Sve akcije
(provera, zahtev, odobrenje, primena, restart) se upisuju u Logove, filter „Patching“.

## Česte situacije

**Provera ili primena nije uspela.** U detaljima servera je dijagnoza sa najverovatnijim uzrokom i
predlogom šta uraditi (npr. serveru je ponestalo prostora na disku, radio je drugi package manager,
`dpkg` je ostao u prekinutom stanju, servis nije hteo da se podigne posle ažuriranja), uz izlaz
komande.

**Za Linux treba sudo.** Ako korisnik iz forme servera nije root, u formi mora biti upisana sudo
lozinka.

**Windows ažuriranje traje dugo.** Kumulativna ažuriranja mogu da traju i desetinama minuta, a
restart Windows servera posle njih takođe. Status se ažurira sam.
