# 10. Lokacije i rackovi

Meni **Infrastruktura → Lokacije i rackovi** služi za dokumentovanje fizičke opreme: gde se
nalazi, u kom racku i na kojoj poziciji, i kako su portovi povezani kablovima. Uređaji iz nadzora
mogu da se postave u rack i tada se uz njih vidi i njihovo stanje.

Za izmene je potrebna dozvola „Upravljanje mrežnim uređajima“; ostali korisnici tenanta mogu da
pregledaju.

## Hijerarhija

```
Lokacija (objekat, zgrada)
 └─ Prostorija (server sala, rack orman u hodniku, ormarić u kancelariji)
     └─ Rack
         └─ Uređaji po U pozicijama
```

- **Lokacija:** naziv, adresa, napomena.
- **Prostorija:** naziv, sprat, napomena. Može da se premesti u drugu lokaciju, zajedno sa svim
  rackovima i uređajima.
- **Rack:** naziv, visina (U), napomena. Može da se premesti u drugu prostoriju, zajedno sa
  uređajima i kablovima.

Na početnoj stranici modula pretraga traži po lokacijama i prostorijama.

## Uređaji u racku

U prikazu prostorije, **Dodaj u rack** nudi tri izvora:

| Izvor | Šta je |
|---|---|
| **Iz monitoringa** | Server, mrežni uređaj, UPS ili NAS koji se već nadzire; lista je grupisana po vrsti, sa pretragom po nazivu i IP adresi |
| **Pasivna oprema** | Patch paneli, optički paneli, police, slepe ploče, organizatori, napajanje |
| **Drugi model** | Bilo koji model iz biblioteke (serveri i storage, računari, video nadzor…) koji se ne nadzire |

Polja uređaja: model, naziv, serijski broj, napomena, i opcije:
- **Povezan sa monitoringom** — veza sa uređajem iz nadzora; port u racku tada pokazuje stanje sa
  SNMP-a (aktivan/neaktivan, brzina)
- **Povezano sa** — logička veza, npr. ekstenzija diskova → NAS. Nije kabl i ne ulazi u pečovanje.
  Stavka koja nije sama povezana sa monitoringom preuzima status lampicu glavne stavke (ekstenzija
  svetli istom bojom kao NAS).
- **Mrežni portovi (ručno)** — za servere, NAS i ostalo bez portova u modelu (npr. `eno1`,
  `iLO`). Za servere iz nadzora portovi se dodaju i automatski, iz mrežnih kartica servera.

Uređaji se **prevlače mišem** na drugu U poziciju, i između rackova. Klik na uređaj prikazuje
detalje i akcije: **Izmeni**, **Skini iz racka**, **Obriši**.

Izgled prednje ploče (raspored portova) dolazi iz biblioteke modela uređaja. Nove modele dodaje
superadmin (poglavlje 11).

## Pečovanje (kablovi)

**Logički prikaz** (dugme u prikazu prostorije) prikazuje sve uređaje prostorije kao trake
portova. Tu se povezuju kablovi. Dugme „Nazad na rackove“ vraća na običan prikaz.

Klik na port otvara **Izabrani port**:
- podaci sa SNMP-a (tip porta, brzina, SNMP ime, opis), ako je uređaj povezan sa monitoringom
- **Modul** i **Oznaka** porta
- kabl na prednjoj strani (patch kabl) i, kod patch panela, na zadnjoj strani (instalacija)
- **Trace** — cela putanja signala kroz patch panele, do krajnjeg uređaja

**Novi kabl:**
1. Izaberi stranu porta (prednja ili zadnja).
2. Izaberi drugi kraj: prostoriju (kablovi mogu da idu i između prostorija iste lokacije), uređaj
   i port.
3. Upiši tip kabla (Cat5e, Cat6, Cat6a, Cat7, OM3, OM4, OS2, DAC, AOC, Konzolni, Drugo), boju,
   dužinu, oznaku kabla (npr. `P-014`) i napomenu.

Kabl se otkačinje iz detalja porta („Otkačiti kabl?“). Ikonica uz kabl vodi na drugi kraj.

Kablovi se povezuju jedan po jedan. Masovno povezivanje namerno ne postoji, da bi se izbegle
greške.

U pečovanju učestvuju samo uređaji koji imaju model sa portovima ili ručno dodate portove.
