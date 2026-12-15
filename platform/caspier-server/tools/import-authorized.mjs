#!/usr/bin/env node
/**
 * Authorized Content Batch Validator/Exporter for Caspier (no database writes)
 * This tool never submits a batch to Supabase; use the authenticated admin API route for an actual import.
 * Usage:
 *   node platform/caspier-server/tools/import-authorized.mjs --file batch.json [--out validated.json]
 *
 * Expects JSON:
 * {
 *   "meta": {
 *     "source_name": "دفترچه کنکور سراسری ۱۴۰۳",
 *     "license_type": "official_released_konkur", // open_textbook | official_released_konkur | publisher_licensed | original_authored
 *     "legal_confirmed": true,
 *     "version": "1403.1",
 *     "imported_by": "admin"
 *   },
 *   "topic": { "id": "bio-10-1", "subject": "biology", "grade": 10, "title": "دنیای زنده" },
 *   "questions": [ ... ]
 * }
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const fileIdx = args.indexOf('--file');
if (fileIdx === -1 || !args[fileIdx + 1]) {
  console.error('Usage: node import-authorized.mjs --file <batch.json> [--out <validated.json>]');
  process.exit(1);
}
const raw = JSON.parse(fs.readFileSync(path.resolve(args[fileIdx + 1]), 'utf8'));
const workerPath = path.resolve(__dirname, '../worker/worker.mjs');
const W = await import(workerPath);
const res = W.impValidateBatch({ meta: raw.meta, items: raw.questions || raw.items || [], topic: raw.topic });
if (!res.ok) {
  console.error('Import validation failed:', res.errors.join(', '));
  process.exit(2);
}
console.log(JSON.stringify({
  validated: true,
  imported: false,
  batch_id: res.provenance.batch_id,
  source_name: res.provenance.source_name,
  license_type: res.provenance.license_type,
  version: res.provenance.version,
  valid_count: res.valid.length,
  rejected_count: res.rejected.length,
  rejected: res.rejected,
}, null, 2));
const outIdx = args.indexOf('--out');
if (outIdx !== -1 && args[outIdx + 1]) {
  fs.writeFileSync(path.resolve(args[outIdx + 1]), JSON.stringify({ provenance: res.provenance, questions: res.valid }, null, 2), 'utf8');
}
