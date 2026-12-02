<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Selostajan ohje

Selostat sieltä missä olet: tuottaja lähettää sinulle linkin, avaat sen, ja näet ja kuulet ohjelman, puhut lähetykseen ja puhut tuotantotiimin kanssa. Tämä ohje kertoo, miten se tehdään.

Sovelluksen näkymät ovat englanniksi. Painikkeiden ja kenttien nimet on tässä ohjeessa kirjoitettu **lihavoituna** niin kuin ne näkyvät ruudulla.

## Mitä tarvitset

- **Linkin** tuottajalta. Se on henkilökohtainen ja toimii yhden lähetyksen ajan: älä anna sitä eteenpäin.
- **Tietokoneen, jossa on Chrome tai Edge** (ei Brave: se voi lähettää hiljaisuutta äänesi sijaan). Tai **selostusyksikön**, joka on valmiiksi käyttökunnossa (katso tämän ohjeen loppu).
- **Suljetut kuulokkeet ja mikrofonin**: USB-kuulokemikrofonin tai äänikortin tai mikserin, kuten RØDECasterin. Kuulokkeet ovat välttämättömät: sovellus ei poista kaikua, joten kaiuttimista tuleva ääni kuuluisi lähetyksessä.
- **Web-kameran**, jos tuottaja haluaa kuvasi.
- **Stream Deckin**, jos sinulla on sellainen. Kaikki toimii myös hiirellä ja näppäimistöllä.

## Liittyminen

1. **Avaa linkki.** Salli mikrofoni (ja kamera), kun selain kysyy.
2. **Valitse mikrofoni ja kuulokkeet** listoista. Rastita **Send camera**, jos tuottaja haluaa kuvasi, ja valitse kamera sen alla olevasta listasta.
3. **Osa lähetyksistä tarvitsee Local commentary -ohjelman**, pienen ohjelman omalla tietokoneellasi. Sivu kertoo, jos sitä tarvitaan:
   - Ensimmäisellä kerralla käytä kohtaa **Install Local commentary**: lataa ohjelma, avaa se ja jätä sen ikkuna auki. (Jos Windows varoittaa tuntemattomasta ohjelmasta: *Lisätietoja → Suorita silti*.)
   - Sen jälkeen sivun **Start Local commentary** -painike käynnistää sen. Rastita *Salli aina*, kun selain kysyy.
4. **Join commentary.**

Aloitat **pois lähetyksestä**: kukaan ei kuule sinua ennen kuin kytkeydyt lähetykseen.

## Selostuspöydässä

Ohjelma näkyy keskellä, ja sen ääni kuuluu kuulokkeissasi.

### Lähetys, intercom, yskäisy

| Painike | Mitä se tekee | Näppäimistö (yksi selostaja) |
|---|---|---|
| **TALK** (yksi selostaja) / **ON AIR** (kahden selostajan pöytä) | Olet lähetyksessä: äänesi menee ohjelmaan. Punainen, kun päällä. Paina uudelleen, niin poistut lähetyksestä. Himmeä, kun pidät INTERCOM- tai COUGH-painiketta pohjassa: olet sen hetken pois lähetyksestä. | F1 |
| **INTERCOM** | Puhut tuotantotiimille lähetyksen sijaan, vain niin kauan kuin pidät painiketta pohjassa. Kun päästät irti, palaat siihen tilaan, jossa olit (lähetyksessä tai pois). | pidä F2 tai F3 |
| **COUGH** | Mykistää mikrofonisi kaikkialta, vain niin kauan kuin pidät painiketta pohjassa. | pidä välilyöntiä tai F4 |

Kahden selostajan pöydässä näppäimistöllä ei ole pikanäppäimiä (se ei erottaisi teitä toisistanne): käytä painikkeita tai Stream Deckiä.

Mittarit näyttävät mikrofonisi tason ja sen, mitä kuulet. Iso merkki kertoo, mitä olet tekemässä: **OFF AIR** (pois lähetyksestä), **ON AIR** (lähetyksessä), **INTERCOM →** *linja* tai **COUGH — MIC CUT** (mikrofoni mykistetty).

### Intercom-linjat

Tuotantotiimi puhuu sinulle intercomin **linjoilla**. Oma linjasi on mukana heti alussa. Jokaisella linjalla on kaksi painiketta:

- **TALK** (oranssi): puhut tälle linjalle, kun painat INTERCOMia. Paina uudelleen, niin poistut linjalta.
- **LISTEN** (vihreä): kuulet tämän linjan. Kun kytket LISTENin pois, myös puhuminen linjalle loppuu: et koskaan puhu ihmisille, joita et kuule.

Yhden selostajan näkymässä näppäimet **1–9** kytkevät TALKin linjoille järjestyksessä, **Shift + 1–9** kytkee LISTENin.

### Äänitasot

Kohdassa **Levels** (yksi selostaja) tai omassa sarakkeessasi (kahden selostajan pöytä):
- **Microphone**: mikrofonisi taso äänikorteille, joissa ei ole äänenvoimakkuuden säädintä.
- **Program**, **Intercom**: kuinka kovaa kuulet ohjelman ja intercomin.
- **Sidetone (own mic)**: oman äänesi kuuleminen kuulokkeissa. Aluksi pois päältä.
- Kahden selostajan pöydässä **Hear** *parisi*: toisen selostajan kuuleminen. Aluksi pois päältä.

RØDECaster tai vastaava mikseri hoitaa itse sivuäänen ja parin kuulemisen; jätä silloin nämä nollaan.

### Kuva

- **PiP** (tai **P**-näppäin) näyttää pienen toisen kuvan nurkassa; napsauta sitä siirtääksesi sen toiseen nurkkaan.
- Iso kuva on **incoming stream**: tuottajan valitsema sisääntulo, ja sen äänen kuulet. EOLPC:ssä se tulee viiveettä, ennen tuotannon sille asettamaa viivettä. Pieni kuva on **PGM** (lähtevä kuva). Liittyessäsi saat ilmoituksen, jossa incoming stream mainitaan. Jos sitä ei ole, iso kuva on PGM.
- **Fullscreen** (tai **F**-näppäin) täyttää ruudun kuvalla; **Esc** palauttaa.

### Lopettaminen

**Leave** (oikealla ylhäällä) lopettaa istuntosi. Jos tuottaja pysäyttää lähetyksen, sinut viedään pois selostuspöydästä ja näet siitä viestin. Local commentary sulkeutuu itsestään puolen minuutin kuluttua.

## Kaksi selostajaa yhdellä tietokoneella (kahden selostajan pöytä)

**Pöytälinkillä** (desk link) työskentelette molemmat samalta ruudulta: selostaja 1 vasemmalla, selostaja 2 oikealla ja kuva keskellä.

- Asetusnäkymässä kumpikin valitsee oman mikrofoninsa ja kuulokkeensa (RØDECasterilla varustetussa selostusyksikössä ne valitaan automaattisesti). Ette voi käyttää samaa mikrofonia.
- Kamera on selostaja 1:n.
- Kummallakin on oma ON AIR, INTERCOM, COUGH, äänitasot ja intercom-linjat omassa sarakkeessaan.

## Stream Deck

Jos pöydässäsi on Stream Deck ja Companion, se toimii heti kun liityt: sivu yhdistää siihen itse. Valitse kohdassa **Stream Deck (Companion)** laitettasi vastaava **Stream Deck layout** (ja onko laite ylösalaisin); Stream Deck vaihtaa siihen.

Stream Deck + XL:ssä:
- **Ylin rivi:** ON AIR, COUGH, INTERCOM sekä nimesi ja mitä olet tekemässä.
- **Alla:** yksi rivi jokaista kuuntelemaasi intercom-linjaa kohti: TALK, LISTEN, hiljemmalle, kovemmalle. Keskellä olevat **▲ / ▼** näyttävät lisää linjoja.
- **Säätimet:** mikrofoni, ohjelma, intercom. Ohjelman tai intercomin säätimen painaminen mykistää sen.
- Kahden selostajan pöydässä vasen puolisko on selostaja 1:n (sininen sävy), oikea puolisko selostaja 2:n (meripihkan sävy).

## Selostusyksiköllä

Selostusyksikkö on pieni tietokone, joka käynnistyy suoraan selostussovellukseen.

1. **Kytke** RØDECaster tai kuulokemikrofonit ja Stream Deck, ja käynnistä RØDECaster, **ennen kuin** käynnistät yksikön.
2. Yksikkö näyttää tekstiä *Waiting for the network…*, kunnes se on verkossa, ja sitten aloitussivun.
3. Liitä kohtaan **Commentator?** tuottajan lähettämä linkki (tai paina **Open the last link**).
4. Jatka kuten yllä kohdassa *Liittyminen*.

Aloitussivun ja asetusnäkymän alareunassa: **Restart unit** (käynnistä uudelleen) ja **Shut down unit** (sammuta). Vahvista painamalla kahdesti. Sammuta yksikkö tällä tavalla ennen kuin katkaiset siitä virran. Näitä painikkeita ei näytetä, kun olet selostuspöydässä.

## Kun jokin ei toimi

| Mitä näet | Mitä kokeilla |
|---|---|
| Mikrofonisi tai kuulokkeesi eivät ole listassa | Kytke ne ja lataa sivu uudelleen (tai käynnistä selostusyksikkö uudelleen). |
| Kukaan ei kuule sinua | Oletko ON AIR? Onko COUGH päällä? Liikkuvatko mittarit, kun puhut? Etkö käytä Bravea? |
| Et kuule ohjelmaa | Tarkista *Program* kohdassa Levels ja ettei ohjelma ole mykistetty Stream Deckissä. |
| *Local commentary is not running* | Paina **Start Local commentary**. Jos mitään ei tapahdu, asenna ohjelma (*Liittyminen*, kohta 3). |
| Kuva jähmettyy tai siinä lukee *reconnecting* | Se palaa itsestään; kerro tuottajalle, jos se ei palaa minuutin kuluessa. |
| Linkki ei toimi | Se on ehkä vanhentunut: pyydä tuottajalta uusi. |

Kun tarvitset apua, kerro tuottajalle, mitä sivulla lukee, ja kellonaika.
