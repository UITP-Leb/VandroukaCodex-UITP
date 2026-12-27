import { resolveBusTransportNode } from "../src/lib/transportNodeResolver";

/** Place, the city whose buses serve it, and whether that city is only the nearest hub. */
const tests: Array<[place: string, city: string, nearestHub: boolean]> = [
  ["Dzerzhinskaya Hill", "Dzerzhinsk", true],
  ["Dzerzhinskaya Hill Viewpoint", "Dzerzhinsk", true],
  ["Dzerzhinskaya Hill View Point", "Dzerzhinsk", true],
  ["Naliboki Forest", "Korelichi", true],
  ["Novogrudok Castle Hill Viewpoint", "Novogrudok", true],
  ["Novogrudok Castle", "Novogrudok", true],
  ["Sporovsky Nature Reserve", "Bereza", true],
  ["Sporovo Meadows", "Bereza", true],
  ["Zvanets Nature Reserve", "Drogichin", true],
  ["Aquatic Warbler's Country Ecotrail", "Ivanovo", true],
  ["Aquatic Warblers Country Ecotrail", "Ivanovo", true],
  ["Warbler Ecotrail", "Ivanovo", true],
  ["Brest Fortress", "Brest", false],
  ["Mir Castle", "Mir", false],
  ["Minsk", "Minsk", false],
  ["Brest", "Brest", false],
  ["Belarusian State Museum of the Great Patriotic War", "Minsk", true],
  ["National Art Museum of the Republic of Belarus", "Minsk", true],
];

let failures = 0;
for (const [place, city, nearestHub] of tests) {
  const n = resolveBusTransportNode(place);
  const ok = n.city === city && n.canQueryYandexBus && (n.isNearestHubMapping ?? false) === nearestHub;
  if (!ok) failures += 1;
  console.log(
    `[${ok ? "PASS" : "FAIL"}] ${place.padEnd(50)} -> city=${n.city ?? "?"} conf=${n.confidence} bus=${n.canQueryYandexBus} nearest=${n.isNearestHubMapping ?? false} warn=${n.warning ?? ""}${ok ? "" : ` (expected city=${city} bus=true nearest=${nearestHub})`}`,
  );
}

console.log(`\n${tests.length - failures}/${tests.length} bus hubs resolved as expected`);
if (failures > 0) process.exit(1);
