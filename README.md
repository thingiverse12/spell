# Plugghörnan ♠ Golden Spade

En studeapp för **matte, engelska och svenska** – med en dold spelhall bakom kulisserna.
Allt spel sker med **spelmynt**: inga riktiga pengar, inga insättningar, inga uttag.

**Publicerad:** https://plugghornan.vercel.app

---

## Publicering (Vercel)

Appen ligger som projektet `plugghornan` på Vercel och byggs från grenen
`arena/79083637-spell` i det här repot.

| Del | Hur det körs |
| --- | --- |
| Frontend | Statiska filer ur `public/` (output directory: `public`, ingen build) |
| API | Serverless-funktion `api/[...path].js` |
| Lagring | Supabase-projekt `spell-casino`, tabellen `public.casino_state` (en JSON-rad med versionslåsning) |

Miljövariabler som måste finnas i Vercel-projektet:

```
SUPABASE_URL=https://<projektref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service role-nyckel>
ADMIN_CODE=Vincent12
```

Saknas eller fallerar lagringen svarar API:t `503` och appen fortsätter i
**lokalt läge**: spel, saldo och adminpanel fungerar då per enhet via localStorage.

> Adressen är publik (Deployment Protection avstängt i projektet).

### Självtest av driften

`GET /api/selftest?key=<ADMIN_CODE>` kör igenom hela kedjan i skarp miljö –
skapa konto, insats, vinst, bonus, admininloggning, saldoändring, avstängning
och radering – och städar bort testdatan efteråt. Svarar `{"ok": true, "steps": [...]}`.

Svaret innehåller också `maintenance` och `storage`. Är underhållsläget på
hoppar testet över sportsteget och skriver `hoppas över – underhållsläge på`
i stället för att fela – sportspelen är då stängda med flit.

Om ett sportspel inte kan läggas visas serverns eget svar i steget:
`{status, error, odds, balance}`. Det gör att man ser skillnad på
underhållsläge (403), stängt sportspel (403) och en match som redan hunnit
bli klar (404).

---

## Kom igång

```bash
npm start          # startar på http://localhost:3000
PORT=4000 npm start
ADMIN_CODE=MittEgenKod npm start
```

Inga beroenden behövs – servern är ren Node (>= 18).

---

## Vad finns i appen?

### 🎓 Täckmanteln – studieläget
- **Matematik** – räknesätt, procent, bråk, ekvationer och taljämförelser (slumpas fram).
- **Engelska** – glosor, grammatik, plural och ordförståelse.
- **Svenska** – ordklasser, stavning, synonymer, meningsbyggnad.
- **Geografi** – välj världsdel (Asien, Europa, Amerika, Afrika eller Blandat) och träna på
  länderna som hör dit, deras huvudstäder och kända städer. Fyra frågetyper: vilken världsdel
  landet ligger i, vilken huvudstad landet har, vilket land en huvudstad tillhör och i vilket
  land en stad ligger. Statistik sparas per världsdel (106 länder och 33 städer i databasen,
  se `public/js/geo-data.js`).
- **Dagens utmaning** – blandade frågor från alla ämnen, inklusive geografi.
- Framstegssida med träffsäkerhet, streaks och sparad statistik.
- Varje rätt svar ger spelmynt (`quizReward`, standard 25 kr).

### 📖 Läsaren – böcker, bildspel och frågor med sidhänvisning

Läsaren (`#/lasaren`) gör inlämnat skolmaterial läsbart och frågbart. Just nu två ämnen:

| Ämne | Material | Sidor | Kapitel | Begrepp | Quiz |
| --- | --- | --- | --- | --- | --- |
| **Idrott och hälsa** – vitaminer och mineraler | boken s. 24–27 + bildspelet *Mineraler* | 12 | 4 | 41 | 14 |
| **Kolets kemi** | scannade boksidor s. 100–139 | 31 | 5 | 48 | 12 |

- **Läs** – sidan till vänster, anteckningarna till höger. Kapitel och avsnitt i rad
  ovanför, bläddra med ← → eller knapparna, zoomläge Anpassa/100 %/150 %.
  Bildspelets slides har egna etiketter (`Järn (bild)`, `Jod (bild)` …).
- **Fråga texten** – svaret hämtas ur materialet och visas **med källsida**; under svaret
  listas de stycken som matchade bäst. Frågan ligger i adressen, så svaret går att länka.
- **Begrepp** – alla begrepp med definition och länk till sidan de står på.
- **Quiz** – frågor med facit, förklaring och "Läs s. X".
- Allt sker i webbläsaren: `public/js/lasaren-sok.js` bygger ett BM25-index över
  anteckningar, begrepp och sidtext, plus ett frågeindex (`alias` i `notes.json`) som pekar
  vanliga frågor rakt på rätt avsnitt. Ingen fråga och inget material lämnar sidan.

Materialet ligger i `public/lasaren/`:

```
data/subjects.json          ämneslistan (titel, källa, antal sidor/begrepp/quiz)
data/<ämne>/pages.json      sidorna: dokument, sidnummer, etikett, bild, stycken
data/<ämne>/notes.json      kapitel + avsnitt, begrepp, quiz, frågeindex, meta
pages/<ämne>/*.jpg          sidbilderna
```

Adresser: `#/lasaren/idrott/las/idrott/3` (s. 26), `#/lasaren/kemi/fraga/…`,
`#/lasaren/idrott/begrepp`, `#/lasaren/kemi/quiz`.

> Idrottssidorna hade ingen textlayer i PDF:en, så texten är avskriven för hand – den visas
> utan OCR-varning. Kemins text är maskinläst och visas under "Sidans text" med en varning;
> de städade anteckningarna är det man läser och frågar på. `npm run audit` kontrollerar att
> varje avsnitt, begrepp och quizfråga pekar på en sida som finns och att sökningen svarar rätt.

### 🎰 Spelhallen
- **Blackjack** – sex kortlekar, hit/stanna/dubbel/splitta, blackjack 3:2 och en snäll dealer som aldrig får 21 på given (se nedan).
- **Star Fortune (slots)** – 5 hjul, 3 rader och tre raka vinstlinjer. Du vinner när minst **två lika symboler står i rad** från vänster på samma rad (jokern ★ ersätter alla): två i rad ger pengarna tillbaka med liten marginal, tre, fyra och fem i rad ger de stora vinsterna (upp till 1000×). Ungefär **varannan snurr ger vinst** och utbetalningen ligger på cirka 112 % av insatserna. En ruta under hjulen förklarar direkt hur man vinner. Autospel ingår.
- **Pokémon-kort** – öppna ett pack för **500 kr** och få ett slumpat kort: **vanligt**
  (95,5 %, värt 10 kr), **ovanligt** (4 %, värt 10 000 kr) eller **legendariskt** (0,5 %, värt
  50 000 kr). Korten kan säljas direkt till banken eller läggas ut på **marknaden**, där andra
  spelare köper dem för det pris du sätter – pengarna går rakt till säljaren. 48 kort i
  katalogen, inga bilder (bara emoji och namn) och en ruta i vyn förklarar oddsen.
- **Videopoker** – Jacks or Better med håll-kort.
- **Skraplotter** – köp ett lott (10–500 kr), skrapa de nio rutorna med musen eller
  fingret och få vinst på tre lika belopp. Vinsttrappan går från 1,5× till 50× lottpriset
  (RTP ≈ 90 %), och ett lott visar alltid "Netto +X kr" när det ger vinst.
- **Rysk roulette** – en revolver med sex kammare och en kula. Varje tomt klick höjer vinsten
  (1,15× → 5,6×), kulan tar insatsen och efter fem klick tar du vinsten automatiskt (RTP ≈ 93 %).
- **Rysk roulette – bord** – spela mot varandra: 2–6 spelare lägger samma insats i en gemensam
  kassa och den som står kvar ensam tar allt (se nedan).
- **Finns i sjön** – det klassiska kortspellet mot klasskamrater: 2–6 spelare, en sjö på
  bordet och en gemensam kassa. Samla fyrtal och ta kassan (se nedan).
- **Inpostern** – ett ord och en bluff: alla sitter vid **varsin skärm**, skriver sin egen
  ledtråd i tur och ordning och gissar vem som bluffar (`#/kasino/imposter`). Se nedan.
- **Roulette** – europeiskt hjul med 37 fickor (0–36). Lägg marker på ett enkelnummer (36×),
  grön nolla (36×), dussin eller kolumn (3×), jämn/udda eller låg/hög (2×) och
  tryck **SNURRA**. Det är **de riktiga europeiska oddsen**: enkelnummer och nolla betalar 35:1,
  dussin och kolumn 2:1 och utsidorna 1:1, så varje vad ger 36/37 = **97,3 %** tillbaka i snitt.
  Rött och svart går inte att satsa på (man kunde lägga hälften på varje och
  få tillbaka pengarna gratis), och man kan högst ha fyra olika vad per snurr. Hjulet stannar exakt på det dragna numret och historiken visar de senaste
  snurren. Nollan vinner åt huset på alla utsidor, och insatsen dras innan hjulet snurrar.
  **Turen gäller bara enkelnummer och grön nolla** – utsidorna betalar alltid sin fasta multipel,
  så en satsning på udda är 2× på 18 av 37 nummer (97,3 % tillbaka) hur hög turen än är. Förut fick
  utsidorna turen på köpet, och med turen på ×3 gav udda 4× pengarna på varannan snurr – då var det
  i praktiken garanterat att man gick plus. **Netto**-pillret vid bordet är summan av alla snurr sedan
  bordet öppnades (antalet snurr står bredvid), så tio förlorade 100-kronorssnurr visar −1 000 kr –
  det är inget enskilt snurr. En vinst som ändå ger minusnetto, när man satsat på flera vad i samma
  snurr, skriver ut insatsen i vinstmeddelandet.
- **Roulette – bord** – spela mot varandra: 2–8 spelare satsar på **samma hjul**, ser varandras
  marker och får samma nummer. Samma odds som ensamspelet, inget mer husövertag (se nedan).
- **Kortleken** – alla 52 kort + 2 jokrar med svenska och engelska namn.
- **Hästarna** – travbana med åtta hästar och fasta odds (`#/kasino/hast`). Välj häst,
  lägg en insats och tryck på start: servern drar loppet, ritar ordningen och betalar ut
  vinsten direkt. Oddsen ger **133,7 %** tillbaka i snitt. Se nedan.
- **Ballistik** – gratis plinko: släpp en boll högst upp, se den studsa genom pinnarna och
  landa i ett av nio fack (`#/kasino/ballistik`). Ytterfacken ger **100 p**, mitten **5 p**.
  Spelet kostar inga mynt, betalar inte ut något och rör aldrig saldot – poäng, antal bollar och
  bästa boll sparas bara på enheten. Se nedan.
- **Anti-fusk** – varje insats får ett kvitto av servern och vinsten betalas bara ut mot det
  (och aldrig mer än oddsen kan ge). Rouletten dras av servern, så hjulet går inte att styra
  (se nedan). Ärliga vinster betalas ut precis som förut.
- Daglig bonus, saldo och insatsgränser.

### 🎨 Ateljén – figuren och rummet

Spelmynten behöver något att gå till som inte är spel. I **Ateljén** (egen flik i studiemenyn)
bygger varje elev sin egen figur och möblerar sin hörna:

- **Figur** – nio olika saker att vara (räven, pandan, enhörningen, drakägget …).
- **Färg** – sju ringar, från mint till guld.
- **Accessoar** – rosett, blomma, hörlurar, krona och några till.
- **Rummet** – tretton saker att ställa i sin hörna (monstera, gitarren, katten, discokulan …),
  åtta platser. Hörnan syns på startsidan och i toppraden.

Allt köps för **spelmynt** som man tjänar genom att plugga, och allt utom startsakerna kostar
mellan 100 och 2 500 kr (≈ 4–100 rätt svar). Fyra saker går inte att köpa alls – de **låses upp
av antal rätt svar** (50, 100, 150 och 200), så ateljén belönar plugg och inte bara tur i spelen.

Priser, ägande och upplåsningar ligger på servern (`GET /api/atelje`, `POST /api/atelje/buy`,
`POST /api/atelje/look`): klienten skickar bara *vilken* sak som ska köpas eller sättas på, och
servern ritar alltid bara det spelaren äger. Katalogen finns i två kopior – `public/js/look.js`
för ritningen och `lib/api.js` för kontrollen – och `npm run audit` jämför dem varje gång, så att
de inte kan glida isär. Köp hamnar i myntloggen som **Ateljén – köp**.

### 🂡 Snäll dealer – blackjack utan direkt 21

Blackjack har två specialregler som bara gäller dealern, så att en giv aldrig är förlorad redan
innan man hunnit spela:

- **Ingen blackjack på given.** Blir dealerns två första kort 21 byts det andra kortet ut mot ett
  nytt (det gamla läggs tillbaka underst i given). Dealern kan alltså aldrig vinna direkt på
  given – bara spelaren kan få blackjack där.
- **Dealern stannar aldrig på 21.** Kommer dealern upp i 21 måste den dra ett kort till, och då
  spricker den. Den som själv har 21 vinner därför alltid handen.

Reglerna styrs av reglaget **Snäll dealer** i adminpanelen (på som standard). Slås det av spelas
blackjack som ett vanligt kasino, med 21 på given och dealer som stannar på 21. Bordet visar
vilket läge som gäller – både i listen ovanför bordet och i reglerna.

Med reglerna på ligger RTP på cirka **115 %** vid neutral tur (cirka 98 % utan), så en spelare
förlorar sällan i början av en giv. Siffrorna finns i [docs/simulering.md](docs/simulering.md).

### 🔫 Rysk roulette – en kula i sex kammare

Spelet går ut på att våga trycka av en gång mer än man borde:

- Lägg en insats och **ladda trumman**. Trumman snurrar och kulan hamnar i en slumpad kammare
  (lika sannolikt över alla sex, via `crypto.getRandomValues` när webbläsaren har det).
- **Tryck av**: är kammaren tom får du en högre vinst, och du väljer själv om du vill **ta vinsten**
  eller trycka av igen. Kulan tar hela insatsen för rundan.
- Efter **fem** klick tar du vinsten automatiskt – den sjätte kammaren är ju alltid laddad.

Vinsttrappan räknas med insatsen inbakad, och gummibandet multipliceras in i vinsten precis som i
de andra spelen:

| Klick | Chans att klara sig | Utbetalning | RTP |
| --- | --- | --- | --- |
| 1 | 83,3 % | ×1,15 | 95,8 % |
| 2 | 66,7 % | ×1,40 | 93,3 % |
| 3 | 50,0 % | ×1,85 | 92,5 % |
| 4 | 33,3 % | ×2,80 | 93,3 % |
| 5 | 16,7 % | ×5,60 | 93,3 % |

Revolvern är en låtsasrevolver: bara spelmynt, ingen ammunition och ingenting händer på riktigt.
Utfallet räknas i webbläsaren, och insats och vinst går genom serverns `/api/bet` och `/api/credit`
så att allt hamnar i loggen och i statistiken (som **Rysk roulette**).

### 👥 Rysk roulette mot varandra – ett bord, en kassa

Samma revolver, men nu mot riktiga klasskamrater i stället för mot huset. Vyn ligger på
`#/kasino/revolver/bord` och nås med knappen **👥 Mot varandra** inne i Rysk roulette (den finns
också som egen ruta i spelhallen).

- **Alla som är med lägger samma insats.** Insatsen bestäms när bordet öppnas och dras direkt när
  man går med, så kassan (`insats × antal spelare`) är låst innan matchen börjar.
- **2–6 spelare per bord.** Värden trycker *Starta matchen* när minst två sitter vid bordet – fler
  kan inte hoppa in mitt i en pågående match. Lämnar man väntrummet får man **tillbaka sin insats**.
- **En revolver som vandrar runt bordet.** Servern laddar trumman med en kula i en av sex kammare
  (hemlig för alla) och utser en slumpad startspelare. Sedan turas alla om att trycka av:
  tom kammare = du lever och turen går vidare, kulan = du är ute. Efter varje pang laddas trumman
  om och nästa levande spelare efter den som sköts börjar.
- **Sista spelaren kvar tar hela kassan.** Huset tar **ingenting** – alla mynt som läggs i kassan
  betalas ut igen, så ett bord är helt och hållet en överföring mellan spelarna (RTP 100 % för
  bordet som helhet, 1/antal spelare chans för var och en).
- **Tiden är din fiende.** Varje spelare har **45 sekunder** på sig att trycka av; annars trycker
  bordet av åt hen och matchen går vidare. Överger alla bordet, eller står det still i en kvart,
  avbryts matchen och alla får tillbaka sin insats.
- Kulan dras **bara på servern** och skickas aldrig till klienten – alla ser samma trumma, och
  ingen webbläsare kan räkna ut var kulan ligger. Insats och vinst går genom samma bokföring som
  resten av spelhallen och hamnar i loggen som **Rysk roulette – bord**.

Alla bordsanrop kräver ett eget konto (namn + PIN): `GET /api/revolver/tables` (listan över öppna
bord), `POST /api/revolver/table` (öppna ett bord), `GET /api/revolver/table?id=` (bordets läge),
`POST /api/revolver/join`, `POST /api/revolver/start`, `POST /api/revolver/pull` och
`POST /api/revolver/leave`.

### 🐟 Finns i sjön – fråga, samla fyrtal, ta kassan

Kortspel för 2–6 spelare, med samma bordstanke som rysk roulette: alla lägger **samma insats**
i en gemensam kassa och den som har **flest fyrtal** när korten är slut tar allt. Vyn ligger på
`#/kasino/finns` och nås från rutan **Finns i sjön** i spelhallen.

- **Korten delas ut på servern.** Sju kort var vid 2–3 spelare, fem var vid 4–6 – resten bildar
  **sjön** i mitten av bordet. Klienten får bara se sin egen hand och *hur många* kort de andra
  har, så ingen kan läsa av motståndarnas kort i webbläsaren.
- **Du får bara fråga efter en valör du har själv.** Fråga en motspelare: har hen korten får du
  dem och får fråga igen. Har hen inte korten säger hen **"Finns i sjön!"** och du drar ett kort
  ur sjön – drar du rätt valör får du fråga en gång till.
- **Fyra lika blir ett fyrtal** som läggs ner framför dig. När alla 13 fyrtal är nere, eller när
  sjön och händerna är tomma, räknas fyrtalen: flest vinner kassan, lika många **delar lika**.
  Huset tar ingenting – RTP är 100 % och mynten byter bara ägare.
- **Tiden är din fiende.** Varje spelare har **45 sekunder** på sig att fråga; annars frågar
  bordet åt hen (en slumpad valör till en slumpad motspelare) så matchen aldrig stannar.
  Lämnar man **väntrummet** får man tillbaka insatsen; lämnar man mitt i matchen ligger
  insatsen kvar i kassan.
- Insats och vinst går genom samma bokföring som resten av spelhallen och hamnar i loggen som
  **Finns i sjön**. Spelarnas figurer från ateljén syns vid bordet.

Alla kortbordsanrop kräver ett eget konto (namn + PIN): `GET /api/finns/tables`,
`POST /api/finns/table`, `GET /api/finns/table?id=`, `POST /api/finns/join`,
`POST /api/finns/start`, `POST /api/finns/ask` och `POST /api/finns/leave`.

### 🎭 Inpostern – ett ord, en bluff, en ledtråd i taget

Sällskapsspel för 3–12 spelare som spelas på **egna skärmar**. Vyn ligger på `#/kasino/imposter`
och nås från rutan **Inpostern** i spelhallen. Alla lägger samma insats i en gemensam kassa.

- **En eller två inposter.** Alla andra får samma **ord**, inposterna får bara en **svår ledtråd**
  – en bred kategori som *Mat*, *Djur* eller *Plats*. Ordet får de aldrig se.
- **Egen skärm, egen ledtråd.** Var och en går med i bordet med en fyrsiffrig kod och skriver sin
  ledtråd **själv**, direkt i appen. Servern delar ut rollerna, så ingen enhet får se någon annans
  roll – och ingen kan skriva två ledtrådar.
- **En i taget, i bordets ordning.** Den som är på tur får inmatningsfältet; alla andra ser
  *"Det är Elsas tur att ge en ledtråd"* och ledtrådarna radas upp allt eftersom de kommer in.
  När du har skickat din ledtråd går turen automatiskt vidare till nästa person. Varje ledtråd har
  **60 sekunder** på sig innan bordet går vidare till röstningen.
- **Så avgörs omgången:** alla röstar på en misstänkt (90 s) → åker en inposter ut vinner **laget**,
  annars får inposterna **gissa ordet** (75 s).
- **Utbetalning:** vinner **laget** får varje lagmedlem **dubbelt så mycket som sin insats**
  (2 × insatsen). Vinner **inposterna** delar de **hela kassan** lika mellan sig. Avbryts spelet
  (för få kvar, tyst bord) får alla tillbaka sin insats.
- **Roller:** 3–6 spelare ger **en inposter**, 7–12 ger **två**. Spelledaren startar omgångarna och
  kan trycka **Ny omgång** med samma insats och samma kod.
- **Kod:** spelledaren öppnar bordet och får en fyrsiffrig kod (t.ex. `K7Q2`). Kompisarna skriver
  koden på sin egen iPad eller mobil och betalar in sin insats. Man kan också öppna
  `#/kasino/imposter/KOD` direkt.
- **Ordlistan** har 112 ord i 15 kategorier och ligger på servern, så klienten aldrig kan läsa
  facit i förväg.
- Gäster utan konto nekas bordet, och alla insatser och vinster loggas som vanliga transaktioner
  i spelhallen (spelet heter **Inpostern** i loggen och i adminpanelen).

### 🎡 Roulette mot varandra – ett hjul, flera spelare

Samma europeiska hjul som vanliga rouletten, men alla sitter vid **samma bord**. Vyn ligger på
`#/kasino/roulette/bord` och nås från rutan **Roulette – bord** i spelhallen.

- **Ett hjul för hela bordet.** Servern drar **ett** nummer per runda (0–36) och skickar samma
  nummer till alla, så ingen kan få ett eget snurr. Klienten kan aldrig påverka eller läsa av
  nästa nummer.
- **Samma odds som ensamspelet.** Enkelnummer och grön nolla 36× (35:1), dussin och kolumn
  3× (2:1), jämn/udda och låg/hög 2× (1:1) – utbetalningen är alltid insatsen **plus** vinsten,
  så 25 kr på udda ger 50 kr. Rött och svart går fortfarande inte att satsa på, och man har högst
  **fyra olika vad** per runda. Markerna kostar 10–500 kr styck, precis som förut.
- **Rundan:** 30 sekunder att lägga sina marker. Så fort **alla** vid bordet har lagt marker
  snurrar hjulet direkt – annars snurrar det när tiden är ute. Numret visas i **7 sekunder**,
  sedan börjar nästa runda och alla marker är borta.
- **Du betalar bara för dina egna marker.** Insatsen dras när du lägger markerna (bara
  mellanskillnaden om du ändrar dig) och vinsten betalas ut direkt när numret är draget.
  Lämnar du bordet i en runda som inte snurrat får du tillbaka markerna; sitter du ensam kvar
  stängs bordet och allt betalas tillbaka.
- **Bjud in med en länk.** Värden öppnar bordet och delar länken `#/kasino/roulette/bord/<id>`
  (knappen **Bjud in**). Den som öppnar länken ser bordet men kan inte lägga marker förrän hen
  tryckt **Gå med**. Upp till **8 spelare** per bord, och alla ser varandra och varandras marker.
- Insatser och vinster går genom samma bokföring som resten av spelhallen och hamnar i loggen
  som **Roulette – bord**.

Alla bordsanrop kräver ett eget konto (namn + PIN): `GET /api/roulette/tables`,
`POST /api/roulette/table`, `GET /api/roulette/table?id=`, `POST /api/roulette/join`,
`POST /api/roulette/bet` och `POST /api/roulette/leave`.

### 🐎 Hästarna – travbanan

Åtta hästar, fasta odds och ett lopp som avgörs på servern.

- **Så spelas det.** Klicka på en häst i banan (eller i listan), lägg insatsen och tryck
  **Starta loppet**. Hästarna ritar ett lopp på några sekunder, målgången visas och vinsten
  ligger på saldot direkt. **Nytt lopp** kör samma häst och insats igen.
- **Oddsen.** `Åskan 4,5× · Nordanvind 6× · Silverpil 9× · Krut 12× · Månsken 15× ·
  Tummeliten 22× · Vildvittra 33× · Yrväder 45×`. Vinstchansen för varje häst är
  **(1/odds) delat med summan av alla (1/odds)** – alltså precis den chans oddsen utlovar –
  och summan `1/4,5 + 1/6 + … + 1/45 = 0,748` ger **133,7 % tillbaka per satsad krona**.
  Spelaren går alltså plus över tid, precis som i slotsen. Turen (gummibandet) rör inte
  hästarna: det som står på hästen är det som betalas ut.
- **Servern håller i tömmarna.** `POST /api/hast/race` kontrollerar konto, paus, insatsgränser
  och saldo, drar insatsen, drar vinnaren (krypto-slump med oddsen som vikter), räknar
  `insats × odds` och betalar ut. Klienten får bara en färdig ordning att rita, så det går
  inte att välja häst efter målgång – och eftersom vinsten aldrig går genom `/api/credit`
  behövs inget kvitto (anti-fusket gäller ändå: en efterhandscreditering utan kvitto ger 409).
- **Logg och statistik.** Insats och vinst hamnar som vanligt i spelarens logg och i
  adminpanelens statistik per spel (`hast`).

### ⚪ Ballistik – gratis plinko

Ett spel utan insats: saldot rör sig aldrig, ingen vinst betalas ut och inget sparas på servern.
Det finns bara för att det är kul (och för att se fysiken jobba).

- **Så spelas det.** Skjutaren högst upp glider fram och tillbaka. Tryck **Släpp boll** (eller
  mellanslag) så trillar bollen ned genom 54 pinnar i nio rader och landar i ett av nio fack:
  **100 – 60 – 30 – 15 – 5 – 15 – 30 – 60 – 100** närmast mitten ger minst, ytterfacken mest.
  Var du släpper bollen spelar roll, men pinnarna avgör resten.
- **Fysiken.** Tyngd, studs mot pinnar (returfaktor 0,42) och mot väggarna, plus en liten
  slumpknuff i sidled vid varje träff – två likadana släpp ger aldrig exakt samma väg. Allt räknas
  i **fasta steg på 1/180 sekund** så bollen aldrig kan hoppa igenom en pinne, och en boll som
  ligger och vippar på en pinne landar ändå efter tolv sekunder.
- **Poängen.** Poäng, antal bollar, bästa boll och en fördelning per fack sparas i
  `localStorage` under `ph.ballistik` – alltså per enhet, inte per konto. **Nollställ** tömmer
  allt. Spelet går att spela även när en spelare är pausad, eftersom det inte är spel om mynt.
- **Ritat med div-element**, inte canvas: pinnar, bollar och fack är vanliga element som flyttas
  med `transform`, så spelet fungerar i alla miljöer och går att testa utan canvas. Koden ligger i
  `public/js/ballistik.js`.

### 🛡 Anti-fusk – kvitton, tak och ett hjul som servern drar

Klienten får aldrig bestämma vad en vinst är värd. Allt som betalas ut går genom samma
bokföring som förut, men med en kontroll före:

- **Varje insats får ett kvitto.** `POST /api/bet` svarar med ett kvitto som hör till spelaren,
  spelet och insatsen. Vinsten betalas bara ut mot det kvittot (`POST /api/credit`), och ett
  kvitto kan bara användas en gång per utbetalning. Utan kvitto blir det ingen vinst – försöket
  loggas i stället.
- **Taket räknas från insatsen.** Kvittot har en budget: insatsen gånger spelets högsta
  multiplikator med turen på max (t.ex. 1200× i slots, 60× på ett skraplott, 160× i roulette).
  En vinst som ligger över taket klipps till taket och flaggas. **Ärliga vinster – även
  miljonvinster – betalas ut i sin helhet**, så oddsen och vinsterna är precis som förut.
- **Roulette dras av servern.** Klienten skickar bara sina marker till `POST /api/roulette/spin`;
  servern drar numret, kontrollerar insatsen (högst fyra vad, kända vad, saldo och insatsgränser),
  räknar vinsten med samma odds och samma tur som vyn visar och betalar ut direkt. Det finns
  alltså inget nummer att välja och ingen vinst att hitta på i webbläsaren.
- **Plugget är orört.** Quizbelöningen har sin fasta summa per rätt svar och kräver inget kvitto.
- **Admin ser försöken.** Fliken **Anti-fusk** i adminpanelen visar vilka försök som stoppats:
  spelare, spel, begärt belopp, högsta möjliga belopp och när det hände – plus antal öppna
  kvitton. Där kan admin rensa en spelare eller hela listan. Försöket syns också i spelarens
  egen logg som *🚫 Stoppat fuskförsök*.
- **Ingen straffar spelaren.** Ett stoppat försök drar inte av några mynt – spelaren får bara
  ingen vinst för belopp som reglerna inte kan producera. Ärliga vinster påverkas inte alls.

Kvittona ligger i databasen i femton minuter och städas automatiskt, så en omladdning mitt i en
giv inte klipper en ärlig vinst. Koden finns i `ANTI_MAX_MULT`, `antiIssueTicket`, `antiFindTicket`
och `antiFlag` i `lib/api.js`.

### 👤 Konton – alla måste ha ett
- **Alla måste skapa ett konto** med namn + fyrsiffrig PIN innan de kommer in i appen.
  Första besöket möts av en port (`public/js/gate.js`) som inte går att stänga – varken
  med Escape eller genom att klicka utanför. Kontot behåller saldo, mynt och framsteg.
- **Har du redan ett konto** finns *Logga in i stället* i porten, så du kan fortsätta på
  en annan mobil eller dator utan att skapa ett nytt konto.
- Servern backar upp porten: ett gästkonto får **inte** satsa, ta emot vinst, ta bonus
  eller lägga sportspel (`403` med `needAccount`). Det gäller även quizmynt, så ingen
  kan spela vidare genom att gå förbi gränssnittet.
- **Roulettens kontrollrum** (koden `333333`) kräver också ett eget konto, så en
  oregistrerad gäst kommer inte åt panelen.
- **Logga ut** skapar ett nytt gästkonto, och då möts du av porten igen – logga in med
  namn och PIN för att komma tillbaka till dina mynt.
- Unika namn och PIN-kod. Adminpanelen på `/admin` går alltid att nå med admin-koden.

### 🧾 Två separata loggar
Plugget och spelhallen har var sin logg – de blandas aldrig.

- **Pluggets logg** ligger i studiemenyn (`/logg`). Där syns varje svar: ämne, rätt
  eller fel, tid och hur många mynt svaret gav, grupperat per dag och med filter per
  ämne. Överst står dagens svar, rätt och mynt. Varje svar sparas på kontot
  (`POST /api/study/log`, de senaste 120 sparas), så loggen följer med till alla enheter.
- **Spelhallen har sin egen logg** (`/kasino/historik`, ruta och menyval **Logg** i
  spelhallen). Där syns insatser, vinster, bonusar, utbetalningar och adminändringar –
  men aldrig plugget. Den bygger på kontots transaktionslogg (`GET /api/log`) och kan
  filtreras på insatser, vinster och bonus/övrigt.
- Båda loggarna kräver ett eget konto, precis som resten av appen.

### 🎁 Gåva till alla
I adminpanelen, fliken **Spelare**, står kortet **Gåva till alla** överst:

- Skriv **belopp per spelare** (standard 20 000 kr) och ett **meddelande**.
- Klicka **Skicka gåvan** – en bekräftelseruta visar hur många konton som får gåvan
  och vad det blir totalt innan något delas ut.
- Varje konto får summan på en gång, får raden **🎁 Gåva från personalen** i sin egen
  logg, och meddelandet läggs som notis i studieläget.
- Kortet visar den senaste gåvan (belopp, antal konton och meddelande), och
  adminöversikten sparar de tio senaste.

Servern gör inget förrän `confirm: true` skickas – `POST /api/admin/gift` utan confirm
svarar bara med en förhandsvisning (`players`, `amount`, `total`). Selftestet provar
bara att rutten kräver admin och ett belopp, så inga saldon rörs av testet.

### 🧹 Rensa gästkonton
Varje gång någon öppnar Plugghörnan första gången skapas ett **gästkonto** – ett
namnlöst konto (`Gäst 1234`) som bara duger till att skapa sitt riktiga konto med.
Efter en tid blir det många sådana i spelarlistan, så adminpanelen har en egen
städning i fliken **Spelare**:

- Kortet **🧹 Gästkonton** visar hur många gästkonton som finns just nu.
- **Radera alla gästkonton** frågar först och raderar sedan alla konton **utan
  PIN-kod**, tillsammans med deras loggrader, sportspel och utbetalningsnycklar.
  Konton med namn och PIN rörs aldrig.
- Två sorters gäster sparas alltid: de som varit **aktiva de senaste två
  minuterna** (de kan stå mitt i kontoporten) och de som sitter i ett **levande
  spelbord**. Kortet visar hur många som sparades.

Servern gör jobbet i `POST /api/admin/guests/delete` (kräver admin). Med
`{ "dryRun": true }` svarar rutten bara med en förhandsvisning
(`wouldDelete`, `kept`) utan att radera något – det är den selftestet kör, så
inga riktiga gästkonton försvinner när testerna går.

### ⏸ Pausa spelare
I adminpanelen, fliken **Spelare**, har varje spelare knappen **Pausa**. Pausen stänger
av spelandet men inte plugget:

- **5 min**, **15 min**, **1 timme** eller **Tills vidare** – välj i dialogen.
- En tidsatt paus släpps av sig själv när tiden är slut. **Tills vidare** ligger kvar
  tills du klickar **Släpp paus** i listan.
- Under pausen nekas insatser i spelhallen och i Live Sport av servern
  (`403` med `paused: true`). Pågående vinster betalas ändå ut, och bonus, plugg och
  kontot fungerar som vanligt.
- Spelaren ser en gul banner i spelhallen med nedräkning, ett **⏸ Pausad**-märke i
  toppmenyn, låsta spelplattor och en tydlig rad i sin egen logg
  (**⏸ Pausad av personalen** / **▶ Pausen släppt**).
- Admin ser statusen i spelarlistan (**⏸ Pausad · 12 min**) och hur många som är
  pausade just nu.

Pausen sparas på spelaren (`paused`, `pausedUntil`) och styrs via
`POST /api/admin/player` med `action: "pause"` och `value` = minuter (`0` = släpp,
`-1` = tills vidare). Selftestet provar pausa, neka spel, plugga vidare och släppa.

### 🔑 Ny PIN-kod till en spelare
Har någon glömt sin kod finns knappen **PIN** på spelarens rad i adminpanelen
(fliken **Spelare**). Skriv fyra siffror och spara:

- Koden byts ut direkt – både saltet och hashen skrivs om, så den gamla koden
  slutar gälla i samma stund. Ingen väntan, ingen ny inloggning behövs.
- Panelen visar aldrig koden efteråt. Den finns bara som hash i databasen, så
  skriv upp koden och ge den till spelaren.
- Koden måste vara **fyra siffror** (`0609` går bra – inledande nolla bevaras).
  Servern svarar `400` på allt annat, till exempel `609` eller bokstäver.
- Spelaren som redan är inloggad blir inte utloggad – den nya koden gäller nästa
  gång hen loggar in.
- Bytet hamnar i spelarens egen logg som **🔑 PIN-kod ändrad**, så det syns att
  personalen varit där.

Samma sak kan göras direkt i databasen: sätt `salt` och `pinHash` på spelaren i
`casino_state`, där `pinHash = sha256(salt + '::' + kod)`. Båda måste bytas –
gammalt salt med ny hash ger `401`.

### 🏆 Rikast – topplistan
Spelhallen har en egen topplista (`/kasino/rikast`, menyval **Rikast** och rutan
**Rikast** i lobbyn) som svarar på frågan *vem har mest pengar?*

- Alla konton rankas på **saldo**. Chipen byter sortering till **Vunnit mest**
  eller **Största vinsten**.
- Överst står prispallen med 🥇🥈🥉, korten *Har mest pengar*, *Spelmynt i omlopp*
  och *Din plats · N spelare*.
- Listan visar de 50 främsta med plats, namn, rundor och belopp. Din egen rad är
  markerad med **du**; ligger du utanför topp 50 visas din plats ändå längst ned.
- Servern skickar bara namn, saldo, vunnet, satsat, rundor och största vinst –
  aldrig PIN, token eller andra kontouppgifter (`GET /api/leaderboard?by=balance`).
- Topplistan kräver inloggning, precis som resten av appen, och fungerar även för
  en pausad spelare (pausen stänger bara spelen).

### 💸 Egna insatser
Alla tre spelen har ett fält för **egen insats** (utöver marker och snabbknappar):

- Blackjack: skriv valfritt belopp + knapparna ½, 2× och Max.
- Star Fortune och Videopoker: redigera insatsen direkt i insatsrutan.

Insatsen begränsas av saldot och av admin-inställningen **högsta insats** (standard 5 000 kr).

### 📈 Admin: vinster
Fliken **Vinster** visar:

- utbetalt, satsat, netto och största enskilda vinst,
- tabell **per spel** (Blackjack, Star Fortune, Videopoker, Skraplotter, Quiz) med insatser, utbetalningar och netto,
- tabell **per spelare** med vunnet, satsat, netto och största vinst,
- lista över de senaste utbetalningarna.

Statistiken räknas per spelare i databasen (`gameStats`) och följer med i admin-översikten.

### ⚽🏒 Live Sport (fotboll, SHL och NHL med live-odds)
Spelet **Live Sport** i spelhallen visar fotbollsmatcher och hockeymatcher med odds som rör sig live.
Två flikar: **Fotboll** och **Hockey · SHL & NHL** – hockeyn har dessutom ligafilter för SHL och NHL.

- **Marknader fotboll:** matchresultat (1X2), mål över/under 2,5, båda lagen gör mål,
  handikapp −1/+1, halvtidsresultat och nästa mål.
- **Marknader hockey:** vinnare inkl. förlängning och straffar (inget kryss), mål över/under 5,5,
  båda lagen gör mål samt handikapp −1/+1. Perioder visas som `2:a perioden 35′`.
- **Live:** ställning, matchminut och odds uppdateras var 15:e sekund.
- **Spelkvitto:** välj odds, ange valfri insats, se möjlig vinst och lägg spelet.
  Insatsen dras direkt och vinsten betalas ut automatiskt när matchen är slut
  (handikapp kan bli "återbetald" vid oavgjort efter handikapp).
- **Mina spel:** öppna, vunna, förlorade och återbetalda spel.
- Statistiken hamnar under spelet `sport` och syns i adminpanelens **Vinster**-flik.

Datakällor (första som svarar används):

| Källa | Kräver nyckel | Innehåll |
| --- | --- | --- |
| `allsportsapi` | Ja (adminpanelen eller `ALLSPORTS_API_KEY`) | Riktiga matcher, odds från api:t när de finns |
| `fotmob` | Nej – helt öppen | Globala matcher inkl. Allsvenskan, Superettan och Damallsvenskan, live-resultat |
| `openligadb` | Nej – helt öppen | Bundesliga 1–3 och DFB-pokalen, hela säsongen, riktiga mål och halvtidsresultat |
| `espn` | Nej – öppen | Allsvenskan, Europas toppligor och Champions League (blockeras ibland från datacenter) |
| `thesportsdb` | Nej – öppen demo-nyckel `3` | Global livescore, dagens matcher (blockeras ibland från datacenter) |
| `demo` | Nej | Inbyggd demoliga som rullar dygnet runt |

FotMob ligger först i autoläget eftersom källan är nyckelfri, global och svarar från Vercel.
Matcherna sorteras med live-matcher först, därefter svenska ligor och de stora europeiska ligorna.
Matcher utan känd avsparkstid hoppas över, och listan kapas till 24 matcher för att pollningen
var 15:e sekund ska vara lätt.

Ordningen går att låsa i adminpanelen (**Sport → Datakälla**), annars testas källorna i tur och
ordning. Svarar ingen visas demoligan, så vyn fungerar alltid. Svaret innehåller fältet `tried`
som visar vilka källor som provats och varför de inte gav några matcher.

Hockeyn har egna, nyckelfria källor (testas i den här ordningen):

| Källa | Kräver nyckel | Innehåll |
| --- | --- | --- |
| `nhl` | Nej – NHL:s eget öppna API | `api-web.nhle.com` – alla NHL-matcher ±en vecka, live-ställning, period och skottstatistik |
| `shl` | Nej – SHL:s publika webb-API | `www.shl.se/api/sports-v2` – kommande och senaste SHL-omgångar, perioder, förlängning/straffar |
| `demo` | Nej | Inbyggd demohockey (SHL- och NHL-lag) som rullar dygnet runt |

SHL-API:t kräver headern `x-s8y-instance-id: shl1_shl`; säsongens id hämtas automatiskt från
`latest-ssgt` så att vyn följer rätt säsong utan konfiguration. Hockeymatcher visas upp till
14 dagar framåt (SHL har uppehåll ibland), medan fotbollen håller sig inom tre dygn.
Båda sporterna går via samma endpoints – `GET /api/sport/matches?sport=hockey` respektive
`POST /api/sport/bet` med `sport: "hockey"` – och spelen avgörs automatiskt när matchen är slut,
oavsett sport.

### Låtsasreklam

Sajten har en påhittad annonsplats: ett litet popup-fönster (246 px, med låtsad fönsterlist)
glider in nere till vänster några sekunder efter att sidan laddats (tre varianter – Snabbspin Casino, Kryptokungen och AI-Plugg Pro).
Klickar man på den öppnas en egen annonssida på `#/reklam` med nedräkning, påhittade omdömen och
en knapp som delar ut den vanliga bonusen med spelmynt. Annonsen går att stänga (då vilar den i
45 minuter), försvinner av sig själv efter 22 sekunder och visas aldrig på annonssidan eller i
adminpanelen. Sidan säger rakt ut att reklamen är fejk – det finns ingen annonsör och inga pengar.

Koden ligger i `public/js/reklam.js` (vy, banner och annonstexter) och i slutet av
`public/css/casino.css` (stilen).

Oddsen räknas fram av huset med en Poisson-modell utifrån ställning och återstående tid,
plus en marginal som admin ställer in (standard 6 %).

### Utbetalningar – en vinst ska alltid ge plus

Alla spel visar både **utbetalning** (det du får tillbaka) och **netto** (vad du tjänade), så det
aldrig går att missta insatsen för en vinst:

| Spel | Utbetalning vid vinst | Exempel (insats 250 kr) |
| --- | --- | --- |
| Blackjack | 2× insatsen (insatsen + lika mycket i vinst) | 500 kr tillbaka, netto +250 kr |
| Blackjack (ess + tio) | 2,5× insatsen | 625 kr tillbaka, netto +375 kr |
| Blackjack (lika) | 1× insatsen | 250 kr tillbaka, netto 0 kr |
| Slots | lägst 1,45× insatsen, högst 85× | alla vinster ger plus |
| Videopoker | lägst 1,2× insatsen (par i knekt), högst 250× (royal flush) | 300 kr tillbaka, netto +50 kr |
| Skraplotter | lägst 1,5× lottpriset, högst 50× | 375 kr tillbaka på ett 250 kr-lott, netto +125 kr |
| Rysk roulette | 1,15× – 5,6× insatsen (efter 1–5 tomma kammare) | 250 kr insats → 288 kr efter ett klick, 1 400 kr efter fem |
| Live Sport | insats × odds | 500 kr tillbaka på odds 2,00, netto +250 kr |

**Hela vinsten betalas alltid ut.** Det finns inget tak som klipper stora vinster – vinner man
3 miljoner spelmynt sätts 3 miljoner in på kontot (servern har bara ett skyddsräcke på en
miljard mot orimliga tal, och quizbelöningen är fortfarande fast per rätt svar). Om en vinst
någon gång skulle klämmas visas det som en varning i spelet i stället för att tyst försvinna.

### Utbetalning till spelarna – kompensation för klippta vinster

Innan taket togs bort klippte servern varje vinst till 250 000 kr. Spelare som drabbades har
fortfarande mindre på kontot än de skulle ha. Fliken **Utbetalning** i adminpanelen rättar till det:

1. Servern letar upp alla vinster som ligger exakt på det gamla taket och som är gjorda **före**
   den 3 november 2026 klockan 08:50 (då taket togs bort). Bara äldre vinster kan ha klippts,
   så en ärlig vinst på 250 000 kr idag räknas aldrig som klippt.
2. Panelen visar varje drabbad spelare: saldo nu, antal klippta vinster, vad de får och saldo efter.
3. Admin ser summan, kan ändra beloppet per klippt vinst (standard 250 000 kr) och trycker på
   **Betala ut**. En bekräftelsedialog visar exakt vad som händer innan pengarna delas ut.
4. Varje klippt vinst betalas bara ut en gång – servern minns vilka som är betalda, och en
   utbetalning kan därför inte köras dubbelt av misstag. Allt loggas som `utbetalning` och syns
   både i adminpanelens logg och i utbetalningshistoriken.

Servern sparade bara det klippta beloppet, så exakt hur stor den ursprungliga vinsten var går
inte att räkna fram i efterhand. Därför betalas ett bestämt belopp per klippt vinst ut – höj
siffran i panelen om du vill vara generösare. Spelarens saldo uppdateras automatiskt inom en
minut när fliken ligger öppen.

Blackjack visar en kvittorad under bordet – *Insats · Utbetalning · Netto* – efter varje runda,
även när handen förlorar. Slots visar "Netto +X kr" ovanför vinstraderna och videopoker skriver
ut både utbetalning och vinst.

### Roulette – odds och tur

Hjulet har 37 fickor och betalar **de riktiga europeiska oddsen** – utbetalningen är alltid
insatsen plus vinsten:

| Satsning | Odds | Utbetalning | Chans | Återbetalning |
| --- | --- | --- | --- | --- |
| Grön nolla (0) | 35:1 | 36× insatsen | 1 av 37 | 97,3 % |
| Ett enkelnummer | 35:1 | 36× insatsen | 1 av 37 | 97,3 % |
| Dussin (1:a, 2:a, 3:e) | 2:1 | 3× insatsen | 12 av 37 | 97,3 % |
| Kolumn | 2:1 | 3× insatsen | 12 av 37 | 97,3 % |
| Jämn/udda, låg/hög | 1:1 | 2× insatsen | 18 av 37 | 97,3 % |

Alltså: 25 kr på udda ger **50 kr** tillbaka när udda vinner, och 25 kr på ett enkelnummer ger
**900 kr**. Varje vad ger 36/37 = **97,3 %** i snitt, och på utsidorna vinner nollan åt huset.
Rött och svart finns inte som vad (då kunde man lägga hälften på varje och få pengarna tillbaka
gratis). Tur-inställningen `rouletteLuck` i adminpanelen multipliceras in i vinsten på
enkelnummer och grön nolla – men bara i delen som blir kvar när insatsen är återbetald, så
utsidorna betalar alltid sin fasta multipel.

### Roulettens kontrollrum

Roulette har en egen, hemlig admin-kod: **333333**. Skriv siffrorna på roulettesidan
(inte i ett inmatningsfält) så öppnas ett kontrollrum med alla spelare. Där väljer du
läge – **Nästa snurr** eller **Tills jag släpper** – och trycker på spelaren. Nästa gång
den spelaren snurrar landar hjulet på ett nummer där ingen av markerna ger vinst, så
snurret blir en förlust. Hjulet ritar och snurrar precis som vanligt, och utbetalningen
går fortfarande genom servern.

Panelen visar **bara spelare som är online** – de som varit inne i appen de senaste två
minuterna (appen pingar `/api/me` varje minut, så en öppen roulettesida räknas). En spelare
som hunnit lämna får `409` och syns inte i listan, förutom om hen redan har en tvingad
förlust – då ligger raden kvar så du kan släppa igenom den.

Kontrollen gäller **bara roulette**: inga andra spel, inga saldon och ingen statistik
ändras, och en tvingad förlust som inte används släpps av sig själv efter 15 minuter.
Koden finns i `ROULETTE_CODE` i `lib/api.js` och `CONTROL_CODE` i `public/js/roulette.js`
– byt på båda ställena om du vill ha en annan.

`npm run audit` kontrollerar utbetalningarna i alla spel: att varje vinst ger mer än insatsen,
att blackjack betalar 2×/2,5×/1×, att vinsttabellerna är sorterade, att slotsens RTP ligger
mellan 88 och 97 procent och att skraplotternas RTP ligger mellan 85 och 93 procent.

`npm run simulera` räknar ut marginalen på riktigt: exakt RTP för slots och skraplotter i varje
tur-nivå (×0,10–×3,00), marginalen för alla saldon genom gummibandet, träffchans,
storvinster, längsta nit-svit, hur ofta en hel spelkväll slutar med tomt konto – plus videopoker
och blackjack. Resultatet finns i [docs/simulering.md](docs/simulering.md).

### Gummiband – turen följer saldot

Alla spel använder en dynamisk turfaktor som håller ekonomin i balans. Den räknas ut från
saldot jämfört med startsaldot (2 500 kr) och gäller i **slots, videopoker, blackjack och Live
Sport**:

| Saldo | Tur | Effekt |
| --- | --- | --- |
| 0 kr | ×1,35 | vinner mer |
| 1 250 kr | ×1,18 | vinner lite mer |
| 2 500 kr (startsaldo) | ×1,00 | neutralt |
| 5 000 kr | ×0,90 | vinner mindre |
| 10 000 kr eller mer | ×0,70 | vinner minst |

- **Lite kvar → du vinner mer.** Har du spelat bort nästan allt blir vinsterna större, så det
  går att spela sig tillbaka.
- **Vunnit mycket → du vinner mindre.** Har du byggt upp en stor hög betalar spelen sämre, så
  saldot inte skenar iväg.
- Faktorn påverkar bara **vinsten ovanpå insatsen**. En vinst ger alltid mer än insatsen
  tillbaka – sämsta tänkbara fall (lägsta tur + lägsta vinstrad) är ändå plus.
- Turen **låses när en runda startar** (given i blackjack, snurret i slots, given i videopoker)
  och sparas på sportspelen när de läggs, så utbetalningen alltid matchar det som visades.
- Slots, videopoker och skraplotter visar adminens nivå direkt i maskinen – *"Tur ×3,00 ·
  Extrem"* – och lägger till *"· gummiband ×1,18"* när gummibandet drar upp eller ned. Märket
  ritas om direkt när admin ändrar nivån, utan att sidan behöver laddas om, så det syns alltid
  vilken tur som gäller. Vinsttabellen i slots visar också nivån. Blackjack och sport visar
  gummibandets faktor (*"Tur ×1,18 · du har lite kvar"*) och kvittot vilken tur som användes.
- Gummibandet slås på/av med en kryssruta i adminpanelen → **Spelinställningar → Gummiband
  (dynamisk tur)**. Tur-nivåerna för slots, videopoker och skraplotter väljs med kryssrutor –
  Mycket låg ×0,25 / Låg ×0,70 / Normal ×1,00 / Hög ×1,40 / Mycket hög ×2,00 / Extrem ×3,00 –
  eller med ett eget värde mellan ×0,10 och ×3,00. Det sparas i samma sekund som man ändrar det.

Med gummibandet varierar slotsens RTP mellan ungefär 70 % (stor hög) och 124 % (nästan tomt
konto); mitt på skalan, vid startsaldot, ligger den på 92,6 %. Det är uträknat i
[docs/simulering.md](docs/simulering.md).

**Koppla in AllSportsAPI (frivilligt, bara fotboll):** logga in i adminpanelen → fliken **Sport** → klistra in
din API-nyckel (eller sätt miljövariabeln `ALLSPORTS_API_KEY` i Vercel). Sportfliken visar också
källa för fotboll respektive hockey, antal live-matcher, vilka källor som testats, öppna spel,
utbetalningar och inställningar för högsta insats, marginal och på/av.

> Servern hämtar matcherna med REST-anrop och cachar dem i 15 sekunder. WebSocket-versionen
> (`wss://wss.allsportsapi.com/live_events`) kan inte användas på Vercel, eftersom serverlösa
> funktioner inte kan hålla en socket öppen mellan anrop.

### ⚙️ Adminpanelen
Nås på tre sätt:
1. Länken **Lärarpanel** i sidfoten (koden krävs).
2. Kugghjulet **⚙** uppe till höger i spelhallen.
3. Direkt via `#/admin`.

**Koden är `Vincent12`** (ändra med miljövariabeln `ADMIN_CODE`).

**Personal på kontot:** ett konto kan få *admin helt och hållet* – då öppnar
kontot panelen med sin egen inloggning, utan kod, på alla enheter. Sådana konton
märks med **👑 Personal** i spelarlistan, får en **👑 Personal**-knapp i toppraden
och hoppar förbi kodrutan. I panelen finns knappen **Gör admin** / **Ta bort admin**
på varje spelare; avstängda konton tappar panelen direkt. Koden fungerar som förut
för alla andra.

I panelen kan admin:
- se alla spelare, konton/gäster, saldon, omsättning och utbetalningar,
  och städa bort alla gästkonton med ett klick,
- följa exakt vad varje spelare vinner, per spel,
- sätta/justera spelares saldo, stänga av eller nollställa konton,
- **ge sig själv spelmynt** uppe på Översikt: snabbknappar (+500, +1 000, +5 000, +10 000)
  eller valfritt eget belopp. Saldot uppdateras direkt i panelen och i toppraden, påfyllningen
  loggas som `admin` i transaktionsloggen, och din egen rad i spelarlistan märks med **du**,
- ändra min-/maxinsats, startsaldo, bonus, quizbelöning, blackjack-utbetalning,
- ändra **tur (chans)** för slots, videopoker och skraplotter genom att kryssa i **Mycket låg,
  Låg, Normal, Hög, Mycket hög eller Extrem** – eller skriva in ett **eget värde mellan ×0,10 och
  ×3,00**. Ändringen sparas direkt utan att man trycker på spara,
- slå på/av gummibandet (dynamisk tur) med en kryssruta – sparas också direkt,
- underhållsläge,
- se **spel-ekonomin** i fliken **Ekonomi**: vad spelen faktiskt betalar tillbaka (RTP) och husets
  marginal vid varje tur-nivå och varje saldo, var brytpunkten för jämnt spel ligger, och en
  knapp som snurrar 20 000 gånger med de inställningar som gäller just nu,
- se **skärmtid** per spelare: hur länge varje spelare faktiskt har tittat på skärmen –
  i dag, de senaste sju dagarna och totalt, både som siffror i översikten och som kolumn i
  spelartabellen. Klickar man på tiden får man dag för dag och kan nollställa den,
- läsa hela transaktionsloggen och skicka meddelande till studiestartsidan.

### Skärmtid – hur länge spelas det?
Klienten räknar bara tid när fliken är **synlig** (`document.visibilityState === 'visible'`), så
en bakgrundsflik eller en sovande dator ger ingen tid. Tiden skickas till `POST /api/screen`
varje minut och när fliken lämnas, och servern klämmer varje rapport till 0–600 sekunder.
Per spelare sparas total tid, tid per dag (svensk dag, 30 dagar kvar), antal omgångar (en ny
omgång efter 30 minuters paus) och senaste rapport. Admin ser siffrorna i **Översikt**
(*Skärmtid i dag* / *Skärmtid totalt*) och i kolumnen **Skärmtid** under **Spelare** – klicka på
tiden för dag-för-dag och **Nollställ skärmtid**. Går servern inte att nå sparas tiden lokalt
och skickas nästa gång.

### Många spelare samtidigt

Hela spelarregistret ligger som en JSON-rad i Supabase, så två skrivningar som sker samtidigt
kan krocka. Det hanteras i tre steg:

1. **En förfrågan i taget** per serverinstans (`lib/api.js`), eftersom alla delar samma
   databasobjekt i minnet.
2. **Versionskontroll i lagret** (`lib/store.js`): sparas bara om ingen annan hunnit skriva.
   Vid krock kastas en konflikt i stället för att en gammal kopia skrivs tillbaka – det var
   tidigare ett sätt att tappa en adminändring eller en vinst.
3. **Omförsök**: API:t läser då om databasen och kör om själva förfrågan med färska siffror
   (upp till tre gånger). Klienten gör också om anropet om servern svarar `503` + `retry`, och
   en osparad ändring ger alltid `503` – aldrig ett falskt "ok".

### Ändringar slår igenom direkt
Klienten frågar servern var femte sekund (bara när fliken är synlig) om inställningarna har
ändrats – `GET /api/settings` svarar med en kort **version** som räknas fram ur inställningarna.
När versionen skiljer sig:

- **spelarnas sidor laddas om automatiskt** (inom ~5 sekunder) med notisen
  *"Inställningarna uppdaterades – sidan laddas om …"*, så nya insatsgränser, bonusar,
  quizbelöning, gummiband och underhållsläge gäller direkt,
- omladdningen **väntar** om en runda pågår (blackjack-hand, snurr, videopokerbyte, köpt men
  oskrapat lott) eller om en modal är öppen – den sker först när rundan är klar och vinsten
  är utbetald,
- **adminens egen flik laddas inte om** (då skulle panelen stängas) – den får bara de nya
  värdena och en liten notis.

---

## Hemlig ingång till spelhallen

Spelhallen är dold för obehöriga. Den öppnas genom att:

- klicka på **logotypen tre gånger**, eller
- skriva **`kasino`** (eller `golden`) med tangentbordet när inget fält är aktivt.

När den är upplåst dyker en diskret flik och en "Studieläge"-knapp upp så att du
snabbt kan växla tillbaka till studiematerialet.

---

## Teknik

| Fil | Innehåll |
| --- | --- |
| `server.js` | Nollberoende HTTP-server, JSON-API, spelardata i `data/db.json` |
| `public/css/base.css` | Bastema, studieläge, knappar, modaler |
| `public/css/casino.css` | Spelkort, filt, slots, videopoker, kortlek, admin |
| `public/css/lasaren.css` | Läsaren – bokvy, anteckningar, frågor, begrepp, quiz |
| `public/js/core.js` | State, API (med offline-fallback), router, ljud, toast, modaler |
| `public/js/learn.js` | Frågebank och quizmotor |
| `public/js/cards.js` | Kortmodell, kortrendering, kortgalleriet |
| `public/js/blackjack.js` | Blackjack-bordet |
| `public/js/slots.js` | Star Fortune |
| `public/js/videopoker.js` | Videopoker |
| `public/js/scratch.js` | Skraplotter |
| `public/js/finns.js` | Finns i sjön – kortbordet |
| `public/js/imposter.js` | Inpostern – ord, roller och ledtrådar (båda lägena) |
| `public/js/imposter-online.js` | Inpostern om mynt – egna skärmar, kod och insats |
| `public/js/lasaren.js` | Läsaren – läs, fråga, begrepp och quiz (vyer + rutter) |
| `public/js/lasaren-sok.js` | Läsarens sökmotor: BM25, frågeindex, svar med källa |
| `public/lasaren/data/` | Materialet: sidor, anteckningar, begrepp och quiz per ämne |
| `public/js/casino.js` | Spelhallen (lobby) |
| `public/js/admin.js` | Adminpanelen |
| `public/js/main.js` | Skal, navigation, hemlig upplåsning |

- Spelarnas saldon och loggar ligger i `data/db.json` (skapas automatiskt, git-ignoreras).
- Klienten har en lokal fallback i `localStorage` om servern inte skulle svara.
- `watchSettings()` i `core.js` pollar inställningarnas version och laddar om sidan när admin
  sparar; spelen anmäler pågående rundor med `guardRound()` så att omladdningen väntar.
- Finns i sjön: `GET /api/finns/tables`, `POST /api/finns/table`, `GET /api/finns/table`,
  `POST /api/finns/join`, `POST /api/finns/start`, `POST /api/finns/ask`, `POST /api/finns/leave`.
- Ateljén: `GET /api/atelje`, `POST /api/atelje/buy`, `POST /api/atelje/look` (katalog i
  `public/js/look.js` + `lib/api.js`).
- API: `GET /api/settings` (med `version`), `POST /api/guest`, `GET /api/me`, `POST /api/bet`, `POST /api/credit`,
  `POST /api/bonus`, `POST /api/admin/login`, `GET /api/admin/overview`,
  `POST /api/admin/player`, `POST /api/admin/settings`, `POST /api/admin/broadcast`,
  `GET /api/revolver/tables`, `GET /api/revolver/table`, `POST /api/revolver/table`,
  `POST /api/revolver/join`, `POST /api/revolver/start`, `POST /api/revolver/pull`, `POST /api/revolver/leave`.

---

## Viktigt

> Alla mynt är **påhittade**. De kan inte köpas för pengar, växlas eller tas ut.
> Appen innehåller ingen betalningslösning och inget riktigt spel om pengar.
