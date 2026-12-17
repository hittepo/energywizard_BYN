# EnergyWizard BYN för NIBE F730

Öppna **EnergyWizard BYN** i Home Assistant. Originalets app heter **EnergyWizard**. De har skilda datamappar och behöver inte dela inställningar eller historik. BYN startar alltid i skuggläge. Då kan du jämföra med befintlig styrning utan att BYN ändrar pumpen.

## F730 med valbara kurvsteg i 1.7.0

Välj först en lokal prissensor, innegivare och kurvförskjutning under **Entiteter**. Öppna sedan **Värmepump → Värmeregler** i skuggläge. Befintliga profiler behåller sitt val av styrning.

1. Välj **F730 · kurvsteg** för tre prisnivåer kring det tidsvägda dygnsmedlet. Gränserna ingår i de yttre nivåerna. Avståndet är från början 20 öre/kWh åt båda håll.
2. Justera de tre förskjutningarna med plus och minus. Förslagen är +2, 0 och −2. De är absoluta värden på den valda förskjutningen, i hela steg från −5 till +5. Själva kurvnumret ändras aldrig.
3. Välj minsta tid mellan prisändringar (1–240 minuter, från början 30). BYN väntar vid täta byten och räknar om med aktuellt pris när tiden har gått. Temperaturgränser, andra skydd och manuella val får gå före. Prisförslag pausas om pris, prisgränser eller aktuell innetemperatur saknas.
4. **Prova ett elpris** visar enbart hur valda prisgränser och steg hänger ihop. Testpriset sparas aldrig. Spara värmereglerna för att använda inställningarna. Skuggläget är fortfarande på.
5. **Kurvlabb** visar den senaste avläsningen för varje kvart. Lila visar önskat steg, blått visar återläst steg och en röd markering visar det senast skickade steget inom kvarten. Önskat kan skilja sig från prisplanen när skydd går in. Återläst är Home Assistants värde. Bekräftat visas först när återläsningen matchar ett skickat kommando. Det går att se ett återläst värde även i skuggläge. Ingen simulering räknas som leverans.

Om kurvan avviker efter en bekräftad skrivning eller återläsning uteblir i tre minuter pausas vanliga kurvkommandon. Kontrollera entiteten och andra styrsystem. Växla till skuggläge och bekräfta aktiv styrning på nytt först när orsaken är åtgärdad. Den valbara värmespärren har en separat återställning.

## Luftfuktighet

I **F730 · kurvsteg** visas luftfuktigheten utan att ändra stegen. Kompenseringen nedan gäller lägena med temperaturmål.

Öppna **Värmepump → Värmeregler → Luftfuktighet** i skuggläge. Fäll ut **Luftfuktighetsgivare**, sök på rum eller entitets-ID, markera en eller flera givare och välj **Spara värmeregler**. Du väljer fuktgivarna separat från temperaturgivarna. BYN visar bara sensorer som Home Assistant klassar som `humidity` med enheten `%`. Kontrollera att de mäter inomhusluft.

Vid uppgradering lämnas listan tom och **Använd fuktkompensering** är avstängd. BYN ignorerar äldre automatiska kopplingar som kunde läsa batterinivåer. Befintliga prisval, temperaturgivare och elmätare behålls.

BYN visar medianen av dina val även med kompenseringen avstängd. Vid två givare används medelvärdet. Utan val, eller om någon vald givare saknar giltigt värde från de senaste två timmarna, blir BYN Luftfuktighet otillgänglig och inget påslag beräknas. Det påverkar inte temperaturspärren.

Om du aktiverar kompenseringen ökar påslaget från 0 °C vid 55 % till högst +1 °C vid 75 % och däröver. Påslaget begränsas av maxgränsen. Skuggläge skickar inga kommandon.

## Värmeregler och Kurvlabb

Öppna **Värmepump → Värmeregler** i skuggläge. Vid uppgradering fortsätter EnergyWizards tidigare regler tills du sparar. Kontrollera alla fält vid första sparningen.

- **EnergyWizard** väljer billiga kvartar genom prisrangordning. I gråzonen ligger föregående läge kvar.
- **Dygnsmedel** använder tidsvägt medelpris för varje lokalt dygn och tre temperaturmål. Standardavståndet är 20 öre/kWh åt båda håll. Lägre eller lika med den undre gränsen ger billigt, högre eller lika med den övre ger dyrt. Däremellan gäller normaltemperaturen. Vid ofullständigt dygn kan F730-flödets symmetriska låg- och högprisgränser ge dagens medel. Utan prisunderlag pausas kurvans prisändringar. Övriga skydd kan fortfarande ändra börvärdet.
- **Kurvlabb** visar kvartspriser, färgade perioder, önskat och beräknat mål. Tryck på en kvart för att se varför målet ändrades. BYN sparar det senaste beslutet i varje kvart lokalt i tio dagar. Äldre mätvärden kan visas utan förklaring. Framtida mål är en prisplan. Vid spärr finns inget beräknat temperaturmål på kurvan.

### Temperaturstyrd värmespärr för F730

Funktionen är valfri. Välj rumsgivare, gradminuter, verklig kompressorfrekvens i Hz och NIBE:s **Tillåt värme**. Kurvförskjutning väljs under **Entiteter**. Alla valda rum väger lika. Använd inte en egen medelgivare tillsammans med de enskilda rummen. Förslag för första sparning är 24 °C, −10 och 22 °C. Vid inaktiv spärr används ordinarie överhettningsskydd vid sparad maxgräns.

1. Vid eller över maxgränsen sparas befintlig kurvförskjutning. BYN begär den valda sänkningen och väntar på återläsning.
2. Först när **gradminuter ≥ 0 och kompressor = 0 Hz** begär BYN att NIBE spärrar husvärme. BYN skriver aldrig gradminuter och stänger inte av kompressorn direkt. Väntan kan bli längre vid varmvattenkörning.
3. Vid eller under återstartstemperaturen återställs tidigare kurvförskjutning, även om spärren ännu inte slagit till. Efter återläsning tillåts värme igen om BYN spärrade den. Pumpen bestämmer själv när kompressorn startar.
4. Alla valda rum måste rapportera inom två timmar. Vid förlorat temperaturunderlag försöker BYN släppa en egen spärr när reglagen kan verifieras. Ingen ny spärr sätts vid saknade mätvärden. En redan avstängd värmetillåtelse tas inte över.

**Kontrollera före aktiv drift** att bara en styrning använder dessa reglage och att pumpens driftläge tillåter ändringen. Se [NIBE F730, meny 4.2](https://assetstore.nibe.se/hcms/v2.3/entity/document/38996/storage/MDM4OTk2LzAvbWFzdGVy#page=65). BYN ändrar inte pumpens driftläge. I skuggläge testas logiken mot verkliga avläsningar, utan att förutsäga pumpens fysiska reaktion.

**Vid avbrott, manuell drift, omstart eller byte till skuggläge** kan värmen förbli spärrad eller kurvan sänkt. Kontrollera alltid dessa två reglage i Home Assistant. Appen startar i skuggläge och återupptar inte skrivningar utan ny bekräftelse.

## Växla mellan skuggläge och styrning

I översikten syns planens motivering, uppmätt eleffekt och det senaste loggade förslaget till kurvförskjutning. Under **Inställningar → Styrning → Skuggläge** ser du tidigare förslag. Tidsstämpeln gäller när förslaget loggades. Samma börvärde behöver inte loggas varje minut.

I de två lägena med temperaturmål använder BYN EnergyWizards lokala planerare och omräkning från temperatur till steg. Standardinställningen är två steg per grad kring 20,5 °C, grundförskjutning 0 och gränser −5 till +5. Exempelvis ger 20 °C förslaget −1 och 22 °C ger +3. **F730 · kurvsteg** använder i stället direkt valda steg för prisnivåerna.

1. Låt skuggläget vara på för att observera. BYN läser mätvärden och loggar förslag utan att styra pumpen.
2. När du själv vill växla ansvarar du för att bara ett system styr. BYN kontrollerar eller ändrar inte Node-RED:s reglage. Om Node-RED levererar priser kan flödet fortsätta i sitt eget skuggläge.
3. Välj **Stäng av skuggläge** i översikten eller använd reglaget under **Inställningar → Styrning**. Bekräfta med **Aktivera F730-styrning**. Kontrollera entitets-ID:t i dialogen. BYN får ändra den bekräftade kurvförskjutningen och, enbart vid vald värmespärr, det separat bekräftade reglaget Tillåt värme. Andra enheter, varmvatten och elpatron får inga styrkommandon från BYN.
4. Välj **Slå på skuggläge** för att stoppa nya kommandon. Vid omstart av appen aktiveras skuggläget igen. Pumpen behåller den senast inställda förskjutningen.

## Installera

Lägg till följande källa under **Inställningar → Appar → Installera app → ⋮ → Förråd**. Grenen efter # behöver följa med.

```text
https://github.com/hittepo/energywizard_BYN#codex/byn-f730
```

Välj **EnergyWizard BYN** och installera. Vid manuell installation kan du i stället packa upp hela mappen `energywizard_byn` under `local_apps` via Samba. Äldre system använder `addons`. Välj **Sök efter uppdateringar** i appbutiken och installera BYN under lokala appar. Se [Home Assistants guide](https://contributors.home-assistant.io/apps/first-app/).

Första bygget kräver internet för basbilder, systempaket, diagram och Python-paket. Starta sedan appen. Öppna webbgränssnittet och välj **Entiteter**. Första mätningen kan dröja ett par minuter. Värden kommer från Home Assistant via Supervisor. Ingen separat HA-token behövs. Visa i sidofältet om du vill.

## Välj entiteter

En ny installation börjar med tomma val. Vid uppgradering används de befintliga kopplingarna. Dela installationslänken ovan med andra F730-ägare och behåll husfilen och appens data lokalt.

1. Öppna **Entiteter** i BYN:s sidomeny eller **Enheter → Entiteter** på mobilen. Tryck på ett fält och sök på namn eller entitets-ID. Kontrollera att värdet kommer från rätt pump.
2. Välj temperaturer i °C för inne (BT50), ute (BT1), framledning (BT2), retur (BT3) och varmvatten (BT6 eller BT7). Välj kompressorfrekvens i Hz eller en driftsignal. Gradminuter är valfritt.
3. Välj **Kurvförskjutning** för att få förslag i skuggläge. BYN känner igen NIBE-registret 47011 eller motsvarande namn i Home Assistant, till exempel *Värmeförskjutning* eller *Heat offset*. Kontrollera att det är rätt klimatsystem. **Spara entiteter** ändrar bara BYN:s kopplingar. Det går att spara några i taget. Välj **Ta bort** för att rensa en koppling.
4. Välj en lokal prissensor med tim- eller kvartspriser under **Elpris**. Kontrollera om moms ingår och tryck **Spara priskälla**. Elområde och avgifter finns under **Inställningar**. Kontrollera grundvalet SE4 när du installerar i ett annat område.
5. Öppna **Hantera elmätare** för momentan effekt. Välj sedan **Värmepump** för att följa resultatet.

Om en givare saknas visas den sparade kopplingen tills du ändrar den. Vid aktiv styrning behöver du slå på skuggläget innan du byter givare. För att aktivera styrning krävs en vald innegivare och bekräftad kurvförskjutning. BYN:s egna resultatsensorer har fasta namn som börjar med `sensor.byn_` och används inte som indata.

## Effektmätare

Öppna **Elmätare** i BYN:s sidomeny eller **Enheter → Elmätare** på mobilen. Det finns också en genväg **Hantera elmätare** under **Värmepump** och **Inställningar**. Ingen skanning behövs.

- Under **Värmepump** kan du byta mätare genom att trycka på den, eller lägga till flera faser. Välj antingen total effekt eller faserna.
- Under **Övriga förbrukare** väljer du **Lägg till förbrukare**, söker på namn eller entitets-ID och ger mätaren ett eget namn. Välj **Lägg till fas** om flera mätare ska summeras.
- Under **Husets huvudmätare** kan du välja en separat sensor för nettoeffekt. Avancerade mätare med flera faser eller separat import och export hanteras i entitetsväljaren.

Välj **Spara mätare**. BYN läser sedan om husfilen automatiskt. Inställningarna för värmepump och övrig utrustning behålls. **Ta bort** påverkar bara kopplingen i BYN när du sparar. Sensorn finns kvar i Home Assistant. **Uppdatera värden** läser av effekterna igen.

Alternativt anger du hela entitets-ID:n under Home Assistants **Appar → EnergyWizard BYN → Konfiguration**. Ändra bara de fält du behöver, spara och starta om BYN.

```yaml
pump_meter: sensor.min_pump_w
price_sensor: sensor.mina_priser
extra_meters: []
```

- **pump_meter** är värmepumpens separata elmätare. Välj aktiv eleffekt i W eller kW. Ange en totalmätare eller separata faser åtskilda med kommatecken. Undvik att kombinera total och faser. Wh och kWh är energi och accepteras inte som momentan effekt.
- **extra_meters** lägger till andra laster i fördelningen. Huvudmätare väljs separat i BYN. Utan huvudmätare är summan av kända laster ingen komplett husmätning.
- **price_sensor** anger sensorn för kvartspriser. F730-flödets `prisintervall` i SEK/kWh före moms stöds, liksom prissensorer med `raw_today` och `raw_tomorrow`. Kontrollera moms och elområde vid byte. Grundinställningen är SE4. En sensor med bara ögonblickspriset räcker inte för en plan.

Exempel på extra mätare

```yaml
extra_meters:
  - name: Tvättmaskin
    entity: sensor.tvattmaskin_effekt
  - name: Torktumlare
    entity: sensor.torktumlare_effekt
```

Appens val av mätare används första gången och när du ändrar motsvarande lista. Val du gör i dashboarden sparas annars i appens egen `house_config.yaml`. Vid byte i dashboarden ersätts hela den valda listan. För pris har en uttryckligen vald sensor i dashboarden företräde. Om en äldre appkonfiguration anger en prissensor finns den kvar som alternativ i listan. Du kan byta direkt i BYN.

## Kontrollera värdena

Jämför `sensor.byn_pump_el` med elmätaren under **Utvecklarverktyg → Tillstånd**. Attributet `källa` ska vara `elmätare` och `mätare` ska innehålla rätt sensor. Avläsningarna görs vid skilda tidpunkter. BYN uppdaterar normalt en gång per minut. Den separata elmätaren kan även omfatta fläkt, cirkulationspump och elpatron.

Uppmätta 0 W är giltiga. Om ett värde saknas eller har fel enhet förkastas hela summan. BYN visar då en eventuell drivrutinsuppgift eller en tydligt märkt uppskattning när kompressorn går. Uppskattningen använder originalets temperaturkurva, som är kalibrerad på ett annat hus. Om kompressorn står still och värde saknas antas 0 W. Vid okänd drift och saknad mätning blir sensorn otillgänglig. Den äldre fördelningsgrafen kan fortfarande visa noll i det läget.

## Lokal drift

Den medföljande planeraren, databasen och dashboarden körs hos dig. Molnplaneraren, extern väderprognos, telemetri, fjärrloggar och extern prisreserv är avstängda. Appen har ingen publicerad nätverksport. Webben använder Ingress. Python-processerna begränsar utgående anslutningar till Supervisor och lokala processer. Det är en spärr i programvaran. Home Assistants egna integrationer, hämtning av nya börspriser och eventuell fjärråtkomst har egna beroenden. Utan nya prisintervall kan planeringen få luckor. Originalappen har egna nätverksinställningar även när BYN körs.

## Källkod

Modifierad utgåva av EnergyWizard, AGPL-3.0. [Källkod för tillägget](https://github.com/hittepo/energywizard_BYN/tree/codex/byn-f730/energywizard_byn). `source.tar.gz` innehåller fullständig läsbar programkod och licens. Dockerfile använder detta arkiv direkt. `runtime.patch` visar ändringarna mot [grundversionen](https://github.com/hittepo/energywizard_BYN/commit/2094faa60f0953dde1143765556614fcecf67fc9). För utveckling på distributionsgrenen, använd `git apply energywizard_byn/runtime.patch` på oförändrad grundkod och kör sedan `python energywizard_byn/build_package.py`. Höj versionsnumret före uppdatering.
