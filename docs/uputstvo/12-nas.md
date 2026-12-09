# 12. NAS

Stranica **NAS** prikazuje stanje mrežnih skladišta: zdravlje pool-ova, popunjenost, diskove (stanje,
greške, temperaturu) i alarme koje javlja sam NAS. Za dodavanje i izmenu potrebna je dozvola
„Upravljanje NAS uređajima“.

## Izvori podataka

| Izvor | Kako se čita |
|---|---|
| **TrueNAS Core (REST API)** | REST API (`/api/v2.0`) sa API ključem; SSH na NAS-u ne mora biti uključen |
| **Synology (SNMP)** | SNMP v2c ili v3 (Synology MIB); nalog na NAS-u nije potreban |
| **QNAP (SNMP)** | SNMP v2c ili v3 (QNAP MIB, QTS 5); nalog na NAS-u nije potreban |

TrueNAS SCALE od verzije 25.04 gasi REST API, pa za njega dolazi poseban izvor.

## Dodavanje NAS-a

Prvo na TrueNAS-u napravi API ključ: ikonica podešavanja gore desno → **API Keys → Add**. Ključ
kopiraj odmah, jer se prikazuje samo jednom.

Zatim NAS → **Dodaj NAS**:
- **Naziv**, Lokacija, Opis.
- **Šema, adresa i port** NAS-a (podrazumevano https, port 443).
- **API ključ.** Pri izmeni, prazno polje znači da ostaje postojeći ključ.
- **Proveravaj TLS sertifikat** — isključeno po podrazumevanju, jer TrueNAS najčešće ima
  self-signed sertifikat.
- **Interval osvežavanja** — podrazumevano 60 s.
- **Pragovi:** popunjenost pool-a (%) i temperatura diska (°C). Prazno polje znači globalni prag
  (80 % i 50 °C), a 0 znači da se ta vrednost ne prati.
- **Mejl za upozorenja** — gasi samo mejlove za upozorenja tog NAS-a (vidi „Obaveštenja“).
- **Čuvanje istorije:** detaljni podaci 72 sata, zatim proseci po satu 365 dana.

Dugme **Testiraj konekciju** proverava adresu i ključ pre čuvanja i prikazuje verziju, pool-ove i
broj diskova.

### Synology

Na Synology-ju uključi SNMP: Control Panel → **Terminal & SNMP** → kartica **SNMP** → SNMP service,
SNMPv1/v2c sa community-jem (ili SNMPv3). Ako je uključen firewall na DSM-u, dozvoli UDP 161 sa
adrese Server Managera. U formi izaberi **Synology (SNMP)**, unesi adresu (port 161) i community,
odnosno v3 korisnika i lozinke.

Razlike u prikazu u odnosu na TrueNAS:
- umesto pool-ova se vide **volumeni i storage pool-ovi** iz DSM-a;
- popunjenost se proverava samo za **volumene** — storage pool je uvek skoro pun jer je ceo
  dodeljen volumenu, i to je normalno;
- SNMP ne kaže koji disk je u kom pool-u, pa se umesto pool-a prikazuje **uloga** diska (data,
  hotspare); hot spare disk je ispravan iako ga DSM vodi kao „Not Initialized“;
- umesto grešaka R/W/C prikazuju se **loši sektori** i broj ponovnih pokušaja;
- uz sistem se vide model, serijski broj, temperatura sistema i oznaka **Dostupno ažuriranje**
  kada DSM ima novu verziju (samo prikaz, ne upozorenje).

### QNAP

Na QNAP-u uključi SNMP: Control Panel → **Network & File Services → SNMP** → Enable SNMP service,
verzija v1/v2 sa community-jem (ili SNMPv3). U formi izaberi **QNAP (SNMP)**, unesi adresu (port 161)
i community, odnosno v3 korisnika i lozinke.

Razlike u prikazu:
- vide se **volumeni i RAID grupe**; popunjenost se proverava samo za volumene (RAID grupa je cela
  dodeljena volumenima);
- uz disk se vide SMART stanje, temperatura, serijski broj i uloga **global spare**; diskovi u
  ekstenziji (QNAP TR/TL) imaju ispred naziva model kućišta;
- uz sistem se vide model, serijski broj, verzija firmvera, temperature CPU-a i sistema i oznaka
  **Dostupno ažuriranje** kada QTS ima novi firmver (samo prikaz);
- QNAP preko SNMP-a ne daje load, pa ta kolona ostaje prazna.

Stariji QTS (4.2 i slični) ima manji skup podataka: vide se volumeni (koji su tu ujedno i RAID,
npr. „Mirror Disk Volume“), diskovi sa SMART stanjem i temperaturom, temperature CPU-a i sistema,
verzija i uptime. Nema serijskih brojeva, stanja napajanja ni oznake ažuriranja. Degradiran volumen
je i ovde hitan problem.

## Lista

Kolone: Naziv, Izvor (adresa i verzija), Status (uz razlog i oznaku **Pool** kad postoji problem sa
pool-om), Pool-ovi (stanje i popunjenost), Diskovi (broj, najviša temperatura, broj diskova sa
problemom), Load / uptime.

Klik na NAS otvara detalje, isti za sve izvore. Podatak koji izvor ne daje prikazuje se kao „—“:
- **sistem:** Verzija, Model, Hostname, Serijski, CPU, RAM, Uptime, Temp. CPU, Temp. sistema,
  Ažuriranje (dostupno / nema);
- **Skladište:** Naziv, Vrsta (pool, volumen, RAID grupa), Stanje, Raspored, Veličina, Zauzeto,
  Popunjenost, Poslednji scrub — za pool ili RAID grupu koja je cela dodeljena volumenima piše
  „dodeljen volumenima“;
- **Diskovi:** Disk, Model, Serijski, Veličina, Pripadnost (pool ili uloga, npr. hot spare),
  Stanje, Greške (onako kako ih izvor daje: R/W/C, loši sektori…), Temperatura;
- aktivni alarmi sa NAS-a.

<!-- TN_USABLE_V1 -->
Kod TrueNAS-a veličina, zauzeće i popunjenost pool-a su **upotrebljiv prostor**, isti kao u
TrueNAS GUI-ju (Storage → Pools: Used / Available) — prostor za paritet nije uračunat. Na isti
procenat se primenjuje i prag popunjenosti.

Veličine na NAS stranici su u binarnim jedinicama (GiB, TiB — 1 TiB = 1024⁴ bajtova), kao u
GUI-ju NAS-a. Zato disk koji proizvođač prodaje kao 8 TB stoji kao 7.28 TiB (NAS_IEC_V1).

## Statusi

| Status | Značenje |
|---|---|
| **Online** | NAS odgovara i sve je u redu |
| **Upozorenje** | Problem sa pool-om, greške na disku ili pri scrub-u, popunjenost ili temperatura preko praga, ili aktivan alarm sa NAS-a nivoa WARNING ili višeg. Kod Synology-ja i: volumen u popravci/sinhronizaciji, disk sa health Warning/Critical, loši sektori, sistem/napajanje/ventilator u kvaru. Kod QNAP-a i: RAID u obnovi/sinhronizaciji, disk sa SMART Warning, ventilator ili napajanje u kvaru, CPU 80 °C ili više. Razlog se vidi uz status |
| **Offline** | API ne odgovara (NAS ugašen, pogrešna adresa ili ključ) |

**Problem sa pool-om** je pool koji nije ONLINE (npr. DEGRADED) ili disk u pool-u koji nije ONLINE
(FAULTED, REMOVED…). Kod Synology-ja: volumen ili storage pool Degraded/Crashed, i disk Crashed,
„System Partition Failed“ ili health **Failing**. Kod QNAP-a: RAID Degraded/Failed/Not active,
volumen u grešci (Error, Unmounted, Read only) i disk sa SMART **Abnormal** ili **Error**. Označen je
i posebnim crvenim bedžom **Pool**.

Temperatura ima histerezu od 2 °C, a popunjenost od 1 %: upozorenje se skida tek kada vrednost
padne malo ispod praga, da mejlovi ne bi stizali naizmenično.

Greške diska (R/W/C) se broje dok se na NAS-u ne obrišu (`zpool clear`), pa upozorenje traje do tada.

## Obaveštenja

- **Problem sa pool-om** šalje mejl **odmah**, mimo zbirnog mejla, i to **jednom** za svaki nov
  problem: ako je volumen već degradiran pa još jedan disk počne da otkazuje, stiže još jedan mejl,
  samo za taj disk. Dok isti problemi traju, novi mejlovi ne stižu. Kada se svi otklone, stiže jedan
  mejl o oporavku.
- **Novi alarm sa NAS-a** nivoa WARNING ili višeg (npr. neuspela replikacija, neplaniran restart)
  upisuje se u Logove i ide u zbirni mejl. Alarmi koji su na NAS-u već postojali kad je dodat ne
  šalju se. INFO alarmi (uspešne replikacije i slično) se ignorišu.
- Upozorenje, offline i oporavak idu u zbirni mejl tenanta, kao kod servera.

Koja se obaveštenja šalju, podešava se po tenantu na stranici **Alarmi** (grupa „NAS“).

## Istorija

U otvorenom redu NAS-a, ispod tabela, nalazi se sekcija **Istorija** sa izborom perioda
(**24 h / 7 d / 30 d / 90 d**):
- **Popunjenost** — po jedna linija za svaki volumen ili pool koji ima popunjenost;
- **Temperatura** — najtopliji disk, a gde izvor daje i CPU i sistem (Synology, QNAP);
- **Load** — samo kad ga izvor daje (TrueNAS, Synology).

Za duže periode prikazuje se vrh u svakom vremenskom odsečku (najveća popunjenost, najviša
temperatura), da se kratki skokovi ne izgube. Vremenska osa uvek pokriva ceo izabrani period —
ako NAS nema toliko istorije, kriva počinje od prvog merenja, a levo ostaje prazno. Koliko unazad
istorija ide zavisi od podešavanja čuvanja podataka za taj NAS (podrazumevano 72 h detaljno, pa
zbirno 365 dana).

## NAS u racku

NAS iz nadzora može da se postavi u rack (**Infrastruktura → Lokacije i rackovi → Dodaj u rack →
Iz monitoringa**, grupa „NAS“) ili da se postojeća stavka u racku poveže sa njim (**Izmeni →
Povezan sa monitoringom**). Status lampica na ploči tada prati stanje NAS-a. Ekstenzija diskova
(npr. Synology RX) dodaje se kao zasebna stavka sa modelom ekstenzije i povezuje se sa NAS-om
preko polja **Povezano sa**; njena lampica prati stanje NAS-a.

## Česte situacije

**Synology je Offline sa „No SNMP response“.** SNMP nije uključen na DSM-u, community nije tačan
ili DSM firewall ne propušta UDP 161.

**NAS je Offline sa „API ključ odbijen (401)“.** Ključ je obrisan ili pogrešno unet; napravi novi
na TrueNAS-u i unesi ga u izmeni NAS-a.

**Alarm se i dalje prikazuje iako je rešen.** Aktivni alarmi dolaze sa samog NAS-a. Kada ga
TrueNAS ukloni ili ga ti ukloniš (dismiss) u TrueNAS-u, nestaje i ovde.

**Prazna kolona temperature.** Neki diskovi (ili diskovi u standby-ju) ne javljaju temperaturu.
