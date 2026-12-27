import "../src/env.js";
import { searchKnowledge, searchVector } from "../src/rag/search.js";

const queries = process.argv.slice(2).length
  ? [process.argv.slice(2).join(" ")]
  : [
      "Физкультурно-оздоровительный комплекс Техас Бобруйск",
      "троецкое предместье",
      "тихое красивое место у воды для отдыха вдвоём",
    ];

async function main() {
  let totalHits = 0;
  for (const text of queries) {
    const hits = await searchKnowledge(text, { inferFilters: false });
    if (hits.length === 0) throw new Error(`no hits for "${text}"`);
    // The word search alone would hide an index without vectors.
    if ((await searchVector(text, 6, {})).length === 0) throw new Error(`the search by meaning found nothing for "${text}"`);
    totalHits += hits.length;
    console.log(`\n[rag-search] ${text}`);
    hits.slice(0, 6).forEach((hit, index) => {
      console.log(`${index + 1}. ${hit.source} score=${hit.score.toFixed(4)} :: ${hit.title}`);
    });
  }
  console.log(`\n[rag-search] PASS queries=${queries.length} hits=${totalHits}`);
}

main().then(() => process.exit(0)).catch((error) => {
  console.error("[rag-search] FAIL", error);
  process.exit(1);
});
