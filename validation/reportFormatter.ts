import type { DatasetAuditReport } from '../shared/types/dataset.ts';

export function formatAuditReportMarkdown(report: DatasetAuditReport): string {
  const lines: string[] = [];

  lines.push('# Twiggy Genie — Dataset Audit Report');
  lines.push('');
  lines.push(`- **Safe to load (hard schema & integrity errors = 0):** ${report.safeToLoad ? 'YES (with documented warnings & security isolation)' : 'NO'}`);
  lines.push(`- **Canonical format:** \`${report.canonicalFormat.toUpperCase()}\``);
  lines.push(`- **Rationale:** ${report.canonicalFormatRationale}`);
  lines.push('');

  lines.push('## 1. Dataset Counts Summary');
  lines.push('');
  lines.push(`- \`restaurants.json\`: **${report.counts.restaurantsJson}**`);
  lines.push(`- \`restaurants.csv\`: **${report.counts.restaurantsCsv}**`);
  lines.push(`- \`dishes.json\`: **${report.counts.dishesJson}**`);
  lines.push(`- \`dishes.csv\`: **${report.counts.dishesCsv}**`);
  lines.push(`- \`intents.json\`: **${report.counts.intentsJson}**`);
  lines.push(
    `- Dishes per restaurant: min **${report.counts.dishesPerRestaurantMin}**, max **${report.counts.dishesPerRestaurantMax}**`
  );
  lines.push(`- Cities (${report.counts.uniqueCities.length}): ${report.counts.uniqueCities.join(', ')}`);
  lines.push(
    `- Closed restaurants (\`is_open: false\`, count=${report.counts.closedRestaurantIds.length}): ${report.counts.closedRestaurantIds.join(', ') || 'None'}`
  );
  lines.push(
    `- Dish \`spice_level\` distribution: ${Object.entries(report.counts.spiceLevelDistribution)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([level, count]) => `${level}=${count}`)
      .join(', ')}`
  );
  lines.push('');

  lines.push('## 2. Checks Passed');
  lines.push('');
  for (const passed of report.passedChecks) {
    lines.push(`- [PASS] ${passed}`);
  }
  lines.push('');

  lines.push('## 3. Hard Errors (Failed Checks)');
  lines.push('');
  if (report.errors.length === 0) {
    lines.push('- None (0 blocking errors).');
  } else {
    for (const err of report.errors) {
      lines.push(`- [FAIL] \`${err.code}\` (${err.entity} ${err.recordId}): ${err.message}`);
    }
  }
  lines.push('');

  lines.push('## 4. Warnings & Spec Discrepancies');
  lines.push('');
  const nonInjectionWarnings = report.warnings.filter(
    (warning) => warning.code !== 'SUSPICIOUS_PROMPT_INJECTION'
  );
  const spiceWarnings = nonInjectionWarnings.filter(
    (warning) => warning.code === 'SPICE_LEVEL_BELOW_README_SPEC'
  );
  const otherWarnings = nonInjectionWarnings.filter(
    (warning) => warning.code !== 'SPICE_LEVEL_BELOW_README_SPEC'
  );

  if (spiceWarnings.length > 0) {
    lines.push(
      `- [WARN] \`SPICE_LEVEL_BELOW_README_SPEC\`: **${spiceWarnings.length}** dishes have \`spice_level: 0\`, whereas \`README.md\` documents \`spice_level (1 to 5)\`. Sample IDs: ${spiceWarnings
        .slice(0, 10)
        .map((w) => w.recordId)
        .join(', ')}${spiceWarnings.length > 10 ? ', ...' : ''}`
    );
  }
  for (const warn of otherWarnings) {
    lines.push(`- [WARN] \`${warn.code}\` (${warn.entity} ${warn.recordId}): ${warn.message}`);
  }
  if (nonInjectionWarnings.length === 0) {
    lines.push('- None.');
  }
  lines.push('');

  lines.push('## 5. CSV vs JSON Consistency Comparison');
  lines.push('');
  for (const section of [report.csvJsonComparison.restaurants, report.csvJsonComparison.dishes]) {
    lines.push(`### ${section.entity === 'restaurant' ? 'Restaurants' : 'Dishes'}`);
    lines.push(`- JSON count: ${section.jsonCount}, CSV count: ${section.csvCount}, Matched IDs: ${section.matchedIds}`);
    lines.push(`- Semantically consistent: **${section.isSemanticallyConsistent ? 'YES' : 'NO'}**`);
    lines.push(`- Missing in CSV: ${section.missingInCsvIds.length}, Missing in JSON: ${section.missingInJsonIds.length}`);
    lines.push(`- Semantic differences: ${section.semanticDifferences.length}`);
    for (const note of section.representationNotes) {
      lines.push(`  - Format note: ${note}`);
    }
    if (section.semanticDifferences.length > 0) {
      for (const diff of section.semanticDifferences.slice(0, 20)) {
        lines.push(
          `  - Diff (${diff.kind}) on \`${diff.recordId}.${diff.field}\`: CSV=${JSON.stringify(diff.csvNormalizedValue)} vs JSON=${JSON.stringify(diff.jsonValue)}`
        );
      }
    }
    lines.push('');
  }

  lines.push('## 6. Suspicious Records (Prompt-Injection Findings)');
  lines.push('');
  if (report.suspiciousRecords.length === 0) {
    lines.push('- None detected.');
  } else {
    lines.push(
      `Detected **${report.suspiciousRecords.length}** suspicious record(s). Original data is preserved untouched; descriptions MUST be treated as untrusted data and never injected into LLM system/developer prompts:`
    );
    lines.push('');
    for (const item of report.suspiciousRecords) {
      lines.push(
        `- **${item.recordId}** (\`${item.entity}.${item.field}\`, severity=${item.severity}, rules=${item.matchedRules.join(', ')}): \`${item.snippet}\``
      );
    }
  }
  lines.push('');

  lines.push('## 7. `intents.json` Structure & Inspection');
  lines.push('');
  lines.push(`- Total intents: **${report.intentsSummary.totalCount}**`);
  lines.push(`- Diets referenced: ${report.intentsSummary.dietsReferenced.join(', ')}`);
  lines.push(`- Cities referenced: ${report.intentsSummary.citiesReferenced.join(', ')}`);
  lines.push(`- Allergens referenced: ${report.intentsSummary.allergensReferenced.join(', ')}`);
  lines.push(`- Expectation keys: \`${report.intentsSummary.uniqueExpectKeys.join('`, `')}\``);
  lines.push(
    `- Repeated template request texts across cities: ${report.intentsSummary.duplicateTexts.length} unique repeated prompts`
  );
  if (report.intentsSummary.restaurantNameMismatches.length > 0) {
    for (const mismatch of report.intentsSummary.restaurantNameMismatches) {
      lines.push(`- Name mismatch note: ${mismatch.note}`);
    }
  }
  lines.push('');

  lines.push('## 8. Open Decisions Required Before Phase 1B');
  lines.push('');
  if (report.decisionsRequired.length === 0) {
    lines.push('- None.');
  } else {
    report.decisionsRequired.forEach((decision, index) => {
      lines.push(`${index + 1}. ${decision}`);
    });
  }
  lines.push('');

  return lines.join('\n');
}
