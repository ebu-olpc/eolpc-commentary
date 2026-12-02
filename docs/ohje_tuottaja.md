<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Tuottajan ohje

Tämä ohje on tuottajalle: suunnittelet lähetyksen, lähetät selostajille heidän linkkinsä ja seuraat heitä lähetyksen aikana. Selostajilla on oma ohjeensa: [ohje_selostaja.md](ohje_selostaja.md).

Sovelluksen näkymät ovat englanniksi. Painikkeiden ja kenttien nimet on tässä ohjeessa kirjoitettu **lihavoituna** niin kuin ne näkyvät ruudulla.

## Mitä sovellus tekee

Selostussovellus yhdistää selostajat lähetykseen sieltä missä he ovat: he näkevät ja kuulevat ohjelman, puhuvat lähetykseen ja puhuvat tuotantotiimin kanssa intercomissa. Lähetys on sovelluksessa **tuotanto** (production). Jokainen tuotanto siirtää kuvan ja selostuksen yhdellä kolmesta tavasta:

| | Kuva selostajalle, selostus takaisin | Käytä kun |
|---|---|---|
| **EOLPC** | EOLPC:n, pilvessä toimivan kuvamikserin, kautta | Lähetys miksataan EOLPC:ssä |
| **Local SRT** | Suoraan tuotantosi (vMix, OB-auto, enkooderi) ja selostajan tietokoneen välillä SRT:llä | Lähetys miksataan jossain muualla |
| **WebRTC gateway** | WebRTC-yhdyskäytävän kautta (esim. SMPTE 2110 -tuotannosta) | Tekninen tiimisi on pystyttänyt sellaisen |

Intercom kulkee aina Open Intercomin kautta: jokaisella selostajalla on oma linjansa, ja liityt siihen Open Intercom -sovelluksesta puhuaksesi hänelle.

## Kirjautuminen

Avaa tuottajasivu (`https://<palvelin>/producer`) ja valitse **Sign in with Google** työtililläsi. Kirjautuminen on voimassa seuraavaan yöhön klo 04.00 asti. Jos kirjautumista ei ole otettu käyttöön tai Google ei toimi, valitse **Use the producer key instead** ja käytä ylläpitäjältä saamaasi avainta.

## Tuotannon suunnittelu

Napsauta *Productions*-otsikon vieressä olevaa **ratasta** → **New production**.

1. **Name** (ei välilyöntejä, esim. `jalkapallo_1101`) ja **Broadcast starts** (lähetyksen alku). **Broadcast ends** (loppu) on valinnainen: silloin tuotanto pysähtyy itsestään.
2. **Commentator positions**: montako selostajaa (1–4), heidän nimensä jos tiedät ne, ja **intercom line prefix** (linjojen nimet ovat `<etuliite>1`, `<etuliite>2`, …).
3. **Program and commentary**: valitse EOLPC, Local SRT tai WebRTC gateway ja täytä sen kentät:
   - **EOLPC:** **incoming stream** (lähde, jota selostajat katsovat ja kuuntelevat) ja halutessasi lisää lähteitä, klippejä ja grafiikkaa. Tai valitse **olemassa oleva EOLPC-tuotanto**, sisääntulo jota selostajat katsovat, ja vierasslotti kullekin selostajalle. Rastita **Start in EOLPC automatically**, jos EOLPC:n pitää käynnistyä itsestään (oletuksena 30 minuuttia ennen alkua; EOLPC maksaa niin kauan kuin se on käynnissä).
     **Send the incoming stream to the commentators undelayed** (oletuksena päällä): kuten Local SRT:ssä, selostajat näkevät ja kuulevat aina tämän yhden sisääntulon ilman Studiossa sille asetettua viivettä, ja PGM näkyy pienenä kuvana. Kuvia ei voi vaihtaa keskenään. Pois päältä: selostajat näkevät ja kuulevat PGM:n. EOLPC tekee tämän kuvan käynnistyessään; se toimii SRT-, EFP- ja klippilähteillä (vaatii EOLPC v0.8.0:n). Jos asetus kytketään päälle EOLPC:n ollessa käynnissä: **Stop** ja sitten **Save** uudelleen. Aiemmin tehdyt linkit toimivat edelleen; sivu löytää esikatselukuvan liittyessään.
   - **Local SRT:** SRT-asetukset kuten vMixissä: **incoming stream** (ja halutessasi **PGM** kuva kuvassa -näkymää varten), ja kullekin selostajalle, minne hänen **selostuksensa menee**. **Picture for the commentators** (720p sopii useimpiin) ja **Commentator video** (pelkkä ääni tai selostajan web-kamera).
   - **WebRTC gateway:** tekniseltä tiimiltä saamasi osoitteet ja tunnisteet (tokenit).
4. **Intercom:** uusi Open Intercom -tuotanto tätä lähetystä varten (oletus) tai olemassa oleva ja linja kullekin selostajalle.
5. **Save.**

Tuotanto näkyy ruutuna. **Duplicate** kopioi sen seuraavalle päivälle seuraavalla nimellä, otteluiden sarjaa varten.

### Mitä tapahtuu seuraavaksi itsestään

| Tila | Merkitys |
|---|---|
| **Planned** | Tallennettu; mitään ei ole vielä luotu. |
| **Ready (not started)** | 24 tuntia ennen alkua (tai **Prepare now** -painikkeella) sovellus luo EOLPC- ja intercom-tuotannot. Linkkejä voi nyt tehdä ja testata. |
| **Starting…, Running** | EOLPC on käynnissä (automaattisesti, **Start now** -painikkeella tai EOLPC Studiosta). Local SRT- ja WebRTC-tuotannot ovat *Running* heti kun yksikin selostaja on yhteydessä. |
| **Running · on air** | Selostaja puhuu lähetyksessä. |
| **Stopped** | **Stop**-painikkeen jälkeen tai päättymisaikana. Selostajat viedään pois selostuspöydästä. **Start now** käynnistää sen uudelleen. |

Seitsemän päivää lähetyksen jälkeen tuotanto poistetaan yhdessä sen kanssa, mitä sovellus loi EOLPC:hen ja Open Intercomiin. Valitsemiasi valmiiksi olemassa olleita tuotantoja ei kosketa.

## Linkkien lähettäminen

Avaa tuotanto (napsauta sen ruutua). Kullekin selostajalle:

1. Tarkista nimi ja kuinka kauan linkki on voimassa (**Links valid (hours)**: oletuksena muutama tunti lähetyksen jälkeen, tai 2 tuntia päättymisajan jälkeen, jos se on asetettu).
2. **Create link**, ja lähetä linkki selostajalle yksityisesti (sähköpostilla tai chatissa). Kuka tahansa, jolla on linkki, voi liittyä tämän selostajan paikalle.
3. **Open here** avaa selostajan sivun uuteen välilehteen omalla tietokoneellasi testausta varten.

**Kaksi selostajaa yhdellä tietokoneella** (selostusyksikkö tai kaksi kuulokemikrofonia yhdessä kannettavassa): käytä violettia **Desk for two** -riviä. Valitse kaksi paikkaa, **Create desk link**, ja lähetä tämä yksi linkki. Molemmat selostajat työskentelevät silloin samalta ruudulta ja samalla Stream Deckillä.

Jokaista lähetystä varten tarvitaan uusi linkki. Jos selostaja on hukannut omansa, tee uusi.

## Lähetyksen aikana

Pidä tuotanto auki tuottajasivulla. Kunkin selostajan rivillä näkyy:

- **not joined:** hän ei ole vielä avannut linkkiään;
- **joined:** hän on selostuspöydässä;
- **running:** hänen kuvansa ja äänensä kulkevat;
- **on air:** hän puhuu juuri nyt lähetyksessä.

Puhuaksesi selostajalle liity hänen intercom-linjalleen Open Intercom -sovelluksessa (`<etuliite>1`, …). Hän kuulee sinut kuulokkeissaan ja vastaa INTERCOM-painikkeellaan.

**Stop** lopettaa tuotannon kaikilta: EOLPC pysähtyy, ja jokainen selostaja viedään pois selostuspöydästä. Sovellus kysyy ensin vahvistuksen.

Local SRT -tuotannoissa, joissa on valittu *Also offer the commentary as WebRTC*, kunkin selostajan rivillä näkyy myös linkki, jolla hänen selostuksensa voi toistaa hänen omassa lähiverkossaan (esim. siellä OBS:n Browser Source -lähteessä).

## Kuvan viiveen mittaaminen

Näin saat selville, kuinka myöhässä selostajan kuva saapuu kuvamikseriin (kaikki matkan varrella olevat enkooderit, välityspalvelimet ja dekooderit mukaan lukien):

1. Selostaja (tai sinä **Open here** -painikkeella) rastittaa omalla sivullaan **Time** kohdassa *Connection details*. Hänen kamerakuvansa vaihtuu QR-koodiksi ja kellonajaksi `HH:MM:SS:ms` Suomen aikaa.
2. Avaa kuvamikserin luona puhelimella (Android tai iPhone) **`https://<palvelin>/latency`**.
3. Kerran kullakin puhelimella: avaa **Show time** puhelimen viereiselle näytölle, osoita puhelimella sitä ja paina **Calibrate**. Tämä vähentää puhelimen oman kameran viiveen.
4. **Measure**, ja osoita puhelimella sitä paikkaa, jossa selostajan kuva näkyy (vMixin multiview, monitori). Iso luku on viive.

Molemmat päät ottavat aikansa palvelimelta, joka käyttää suomalaisia NTP-aikapalvelimia. Jos kuvassa lukee (punaisella), ettei aika ole suomalaista NTP-aikaa (*not Finnish NTP time*), mittaus on epätarkempi.

## Kun jokin ei toimi

| Mitä näet | Mitä kokeilla |
|---|---|
| Selostaja ei pääse sisään | Tee uusi linkki. Vanha linkki vanhenee, ja se lakkaa toimimasta, kun tuotanto poistetaan tai pysäytetään. |
| Selostaja on *joined* mutta ei *running* (Local SRT) | Hänen Local commentary -ohjelmansa ei vastaanota SRT:täsi. Tarkista SRT-lähtösi ja tuotannon osoitteet. |
| Selostajasta ei kuulu ääntä | Onko hän *on air*? Hänet kuullaan vain, kun ON AIR / TALK on päällä. Onko hänen faderinsa ylhäällä mikserissäsi? |
| Tuotanto jää tilaan *Planned* | **Prepare now** avatussa tuotannossa. |
| EOLPC ei käynnistynyt | **Start now**, tai käynnistä se EOLPC Studiosta. |

Tekninen dokumentaatio on [README](../README.md)-tiedostossa.
