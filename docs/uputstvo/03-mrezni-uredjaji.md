# 3. Mrežni uređaji

Stranica **Mrežni uređaji** služi za nadzor rutera, svičeva, access pointova i druge mrežne opreme
preko SNMP-a. Za dodavanje, izmenu i web interfejs potrebna je dozvola „Upravljanje mrežnim
uređajima“.

## Priprema uređaja

Na uređaju treba uključiti SNMP i dozvoliti pristup sa adrese Server Manager servera:
- **SNMP v2c** — community string (samo čitanje je dovoljno)
- **SNMP v3** — korisnik, sa autentifikacijom i šifrovanjem po potrebi

Server Manager samo čita podatke sa uređaja. Konfiguraciju uređaja ne menja.

## Dodavanje uređaja

Mrežni uređaji → **Dodaj uređaj**.

**Osnovno**
- **Naziv**, **IP adresa**, Opis.
- **Tip uređaja:** Router, Switch, Access Point, Ostalo.
- **Proizvođač**, **Model** (opciono) — za pregled; model se koristi i u rack modulu.
- **Lokacija** (opciono) — uređaji u listi su grupisani po lokaciji.

**Web interfejs**
- Šema: **Automatski** (prvo HTTPS, pa HTTP), HTTPS ili HTTP.
- **Web port** (opciono) — kada uređaj nema web interfejs na standardnom portu (443 / 80).

**SNMP konfiguracija**
- **Port** (podrazumevano 161) i **Verzija** (v2c ili v3).
- v2c: **Community string**.
- v3: **Korisnik**, **Security level** (noAuthNoPriv, authNoPriv, authPriv), **Auth protokol**
  (SHA, MD5, SHA256, SHA384, SHA512) i lozinka, **Priv protokol** (AES128, AES192, AES256, DES,
  3DES) i lozinka. Kad uređaj podržava, birati SHA256+ i AES.

**Nadzor**
- **Interval osvežavanja** — koliko često se proverava dostupnost (podrazumevano 60 s). Čitanje
  interfejsa ide ređe, na 5 minuta.
- **Čuvanje istorije:** detaljni podaci se čuvaju 72 sata (Raw retention), a zatim se sažimaju u
  jednočasovne proseke (Rollup bucket) koji se čuvaju 90 dana (Rollup retention). Podrazumevane
  vrednosti odgovaraju većini slučajeva.
- **Mejl za upozorenja (greške na portovima)** — kada je isključen, upozorenja se i dalje vide u
  aplikaciji, ali ne idu mejlom. Mejlovi za offline i oporavak idu po podešavanjima tenanta.

Posle čuvanja dugme **Testiraj** odmah proverava SNMP pristup.

## Lista uređaja

Kolone: Uređaj (naziv, IP adresa, tip, proizvođač), Status, Uptime, broj Interfejsa, Interval,
akcije (testiraj, web interfejs, izmeni, obriši).

Klik na uređaj otvara njegove detalje:
- opis uređaja (`sysDescr`)
- interfejse sa stanjem (Up / Down), brzinom linka (samo za aktivne portove), MAC adresom, greškama i
  odbačenim paketima (discards)

Pretraga, filter po statusu i izvoz u CSV su gore desno.

## Upozorenja po portu

Mrežni uređaj prelazi u **Upozorenje** kada neki port ima problem:

| Oznaka na portu | Kada se javlja | Kada nestaje |
|---|---|---|
| **greške** (crveno) | Greške na portu u bar 2 od poslednja 3 merenja (15 min) | Posle 3 uzastopna merenja bez grešaka |
| **discards** (žuto) | Prosečno 100 ili više odbačenih paketa u minuti u poslednjih 15 min | Kada prosek padne ispod 50 u minuti |

- Uz port se vide brojevi iz poslednjeg merenja i zbir za 15 minuta.
- Greške su najčešće znak lošeg kabla, konektora ili nepodudarnog duplex-a.
- Prate se samo fizički Ethernet portovi. Wireless, bridge i virtuelni interfejsi i portovi koje
  je administrator isključio se ne prate.
- **Mejlom ide samo upozorenje za greške**, i to samo ako je za uređaj uključen „Mejl za
  upozorenja“. Discards samo menjaju status u aplikaciji.

## Web interfejs

Dugme sa globusom otvara web interfejs uređaja u novom tabu, **preko Server Managera**. Računar
korisnika ne mora imati pristup mreži uređaja (npr. kada je uređaj na udaljenoj lokaciji dostupnoj
samo Server Manageru). Isto važi za web interfejs servera.

- Server Manager dodeljuje poseban port (iz opsega 20000–20100), pa adresa u tabu izgleda kao
  `http://<server-manager>:20017/`.
- Pristup važi samo za korisnika koji ga je otvorio i samo sa njegovog računara (IP adrese).
- Pristup ističe posle 15 minuta neaktivnosti, a najkasnije posle 8 sati. Tada se prikazuje
  stranica „Web interfejs nije dostupan“; treba ga ponovo otvoriti iz Server Managera.
- Uređaji sa https interfejsom otvaraju se preko https porta Server Managera. Da browser ne bi
  prikazivao upozorenje za sertifikat, jednom se uveze CA sertifikat Server Managera: korisnički
  meni → „CA sertifikat za web interfejse“ (uputstvo je u istom prozoru). Bez toga upozorenje može
  da se preskoči preko „Advanced“.
- Ako se tab ne otvori, browser je blokirao popup: dozvoli popup prozore za adresu Server Managera.
- Na uređaj se prijavljuje njegovim korisničkim imenom i lozinkom, kao i inače.
- Otvaranje web interfejsa se upisuje u logove.

## Česte situacije

**Uređaj je offline, a radi.** Najčešće: pogrešan community string ili v3 podaci, SNMP nije uključen
ili ne dozvoljava adresu Server Managera, ili firewall blokira UDP port 161. Dugme **Testiraj**
pokazuje grešku.

**„Nema interfejsa — uređaj još nije uspešno poll-ovan“.** Uređaj tek dodat ili SNMP ne odgovara.
Interfejsi se čitaju na 5 minuta, pa se posle dodavanja pojavljuju sa malim zakašnjenjem.

**Port stalno ima oznaku „greške“.** Proveri ili zameni kabl i proveri da obe strane imaju istu
brzinu i duplex. Ako je problem poznat i ne može odmah da se reši, isključi mejl za upozorenja tog
uređaja.

**Web interfejs se otvara, ali neka stranica uređaja ne radi.** Javi administratoru Server
Managera, uz naziv uređaja i stranicu. Neki uređaji imaju posebnosti koje treba podesiti na strani
Server Managera.
