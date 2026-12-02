<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Useita selostajia yhdessä pöydässä RØDECaster Pro II:lla

Tämä ohje koskee tilannetta, jossa kaksi tai useampi selostaja istuu vierekkäin ja jakaa yhden RØDECaster Pro II:n ja yhden tietokoneen, jossa selostussovellus on käynnissä.

## Ajatus

RØDECaster miksaa selostajien mikrofonit paikallisesti, joten he kuulevat toisensa kuulokkeissaan **ilman viivettä**. Tietokone lähettää tämän miksauksen EOLPC:hen **yhtenä selostajapaikkana**. Se toistaa ohjelmapaluun ja tuottajan intercomin takaisin RØDECasterin kuulokemiksaukseen.

```
 mic 1 ─┐                         ┌──────────── RØDECaster Pro II ─────────────┐
 mic 2 ─┼─► kanavat 1–4 ─► miks. ─┼─► "Chat" USB-laite ─► sovelluksen mikki ─► EOLPC (WHIP)
 mic 3 ─┘ (mykistys = yskäisy)    │                                             │
                                  │   sovelluksen kuulokkeet ─► "Chat" USB-laite ─► USB-faderi
 kuulokkeet 1–4 ◄─────────────────┤   (ohjelma miinus + intercom)               │
                                  └─────────────────────────────────────────────┘
```

Miksi **Chat**-laite:
- RØDECasterin Chat-USB-laite on tehty puhelusovelluksia varten. Se lähettää tietokoneelle kaiken **paitsi** sen, mitä tietokone toistaa Chatiin.
- Ohjelmapaluu ei siis koskaan kierrä takaisin EOLPC:hen: RØDECaster tekee itse mix-minus-miksauksen.
- Windowsissa se näkyy suunnilleen nimellä *RØDECaster Pro II Chat*. Laitteiden nimet voivat vaihdella laiteohjelmiston mukaan.

## Asetukset

**RØDECasterissa:**
1. Kytke jokainen mikrofoni omaan kanavaansa (sisääntulot 1–4) ja säädä vahvistus selostajan puhuessa ottelun aikaisella äänenvoimakkuudella.
2. Käytä kanavakohtaista sisäänrakennettua käsittelyä (ylipäästö, kompressori, kohinaportti) kuten podcastissa. Sovellus ei lisää käsittelyä.
3. Mykistä tai laske kaikki, mikä ei saa mennä lähetykseen: äänipadit, Bluetooth, USB 2.
   - Kaikki päämiksauksessa Chat-paluuta lukuun ottamatta menee EOLPC:hen.
4. Kytke USB 1 tietokoneeseen.

**Selostussovelluksessa** (yksi linkki koko pöydälle, esim. paikka `commentator1`):

| Asetus | Arvo |
|---|---|
| Mikrofoni | RØDECaster **Chat** |
| Kuulokkeet | RØDECaster **Chat** |
| Sivuääni (Sidetone) | **0**. RØDECaster kuuntelee jo mikrofoneja ilman viivettä. |
| Kuulen (I hear) | **Program minus me** |
| Send camera | pois, ellei paikka tarvitse kuvaa |

Säädä ohjelmapaluun taso RØDECasterin Chat-USB-faderista tai sovelluksen *Program return* -säätimellä.

**Älä** käytä RØDECasterin *Main*-laitetta sovelluksen mikrofonina. RØDECasteriin toistettu ohjelmapaluu menisi takaisin EOLPC:hen: kuulisit ohjelman kaikuna, ja operaattori kuulisi ohjelman ohjelman sisällä.

## Kuka ohjaa mitäkin

| Toiminto | Missä | Vaikuttaa |
|---|---|---|
| Yskäisy / yhden selostajan mykistys | kyseisen selostajan **kanavan mykistys** RØDECasterissa (tai mykistykseen asetettu SmartPad) | vain tähän selostajaan |
| Lähetykseen / pois lähetyksestä (TALK) | sovelluksen TALK-painike, F1 tai Companion-painike | koko pöytään |
| Puhu tuottajalle (INTERCOM / talkback pohjassa) | sovellus, F2 / F3 tai Companion | koko pöytä puhuu intercom-linjalle |
| Tuottaja puhuu pöydälle | tuottaja liittyy pöydän intercom-linjalle | kaikki selostajat kuulevat |
| Ohjelmapaluun taso | RØDECasterin Chat-USB-faderi | kaikki kuulokkeet |
| Yksittäisen kuulokkeen äänenvoimakkuus | RØDECasterin kuulokesäätimet | yksi selostaja |

Pöytä aloittaa **pois lähetyksestä**, kun sovellus liittyy. Yksi TALK-painallus vie koko pöydän lähetykseen.

Yksi Stream Deck toimii pöydälle hyvin Companionin kanssa:
- TALK päälle/pois (`/api/<paikka>/talk/toggle`)
- INTERCOM pohjassa (`talkback/down` painettaessa, `talkback/up` vapautettaessa)
- tally `state/onAir`-tilasta

Jätä yksittäiset yskäisyt RØDECasterille.

## Äänitasot

- Seuraa sovelluksen **Mic**-mittaria: se näyttää pöydän miksauksen sellaisena kuin se menee EOLPC:hen. Tavoittele normaalille puheelle noin kolmannesta tai puolikasta mittarista, ja pidä kovimmat hetket punaisen alueen ulkopuolella.
- Useamman selostajan summa on kovempi kuin yksi ääni; säädä RØDECasterin päälähdöstä, ei kustakin mikrofonista.
- EOLPC vastaanottaa pöydän yhtenä kanavana, joten tuotanto miksaa koko pöydän yhdellä faderilla.

## Mitä tämä kokoonpano ei tee

- **Ei erillistä EOLPC-faderia kullekin selostajalle.** Jos tuotanto tarvitsee sellaisen, jokainen selostaja tarvitsee oman paikkansa: oman tietokoneen (tai tabletin) ja äänikortin sekä oman linkin.
  - Selaimet ottavat äänilaitteesta vain kaksi ensimmäistä kanavaa. Siksi RØDECasterin moniraitatilaa ei voi jakaa erillisiksi paikoiksi yhdellä tietokoneella.
- **Ei yksittäistä talkbackia tuottajalle.** Koko pöytä siirtyy intercomiin yhdessä.

## Pöytä ja etäselostaja samassa lähetyksessä

Anna etäselostajalle oma paikkansa (linkki) ja pöydälle oma paikkansa.
- Pöytä kuulee etäselostajan ohjelmapaluun kautta, noin puoli sekuntia myöhässä.
- Etäselostaja kuulee pöydän samalla tavalla.
- Kumpikin puhuu tuottajalle omalla intercom-linjallaan.

Pöydän selostajat kuulevat edelleen toisensa ilman viivettä.
