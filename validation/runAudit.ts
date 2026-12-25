import fs from 'node:fs';
import path from 'node:path';
import { formatAuditReportMarkdown } from './reportFormatter.ts';
import { auditSuppliedDataset } from './validator.ts';

const report = auditSuppliedDataset();
const markdown = formatAuditReportMarkdown(report);

const shouldWriteDocs = process.argv.includes('--write');
if (shouldWriteDocs) {
  const docsDir = path.resolve(process.cwd(), 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  const targetPath = path.join(docsDir, 'DATASET_AUDIT_REPORT.md');
  fs.writeFileSync(targetPath, markdown, 'utf8');
  console.log(`Wrote dataset audit report to ${targetPath}`);
}

console.log(markdown);

if (!report.safeToLoad) {
  process.exitCode = 1;
}
