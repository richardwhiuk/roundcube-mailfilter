// Makes a .mailfilter smaller without changing what it does (see
// js/visual/tidy.js): removes rules that can never run, and combines
// neighbouring rules that do the same thing into one.
//
//   node tools/tidy-rules.mjs <in.mailfilter> <out.mailfilter>
//
// Writes the new file only if it passes the checks: the plugin's syntax
// check, maildrop's own parser (if tests/oracle/harness is built), and the
// same deliveries as before for messages made from every test in the file.
// The report gives line numbers in the original file, not rule contents.
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readVisual, printVisual, printVisualWithPositions } from '../js/visual/model.js';
import { check } from '../js/maildrop-syntax.js';
import { tidy, verifyTidy, testKinds } from '../js/visual/tidy.js';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
	console.error('usage: node tools/tidy-rules.mjs <in.mailfilter> <out.mailfilter>');
	process.exit(2);
}

const text = readFileSync(input, 'utf8');
const read = readVisual(text);
if (!read.ok) {
	console.error(`Can't tidy this file: ${read.reason}`);
	process.exit(1);
}
const doc = read.doc;
const { positions } = printVisualWithPositions(doc);
const lineOf = (item) => text.slice(0, positions.get(item.id)).split('\n').length;
const lines = new Map();
const remember = (items) => items.forEach((i) => { lines.set(i, lineOf(i)); if (i.kind === 'rule') remember(i.children); });
remember(doc.items);

const { removed, combined } = tidy(doc);
const out = printVisual(doc);
const bytes = (s) => Buffer.byteLength(s);

console.log(`${input}: ${bytes(text).toLocaleString()} bytes, ${text.split('\n').length.toLocaleString()} lines`);
console.log(`${output}: ${bytes(out).toLocaleString()} bytes, ${out.split('\n').length.toLocaleString()} lines `
	+ `(${(bytes(text) - bytes(out)).toLocaleString()} bytes smaller)`);
console.log();

if (removed.length) {
	console.log(`Removed ${removed.length} ${removed.length === 1 ? 'rule that' : 'rules that'} can never run:`);
	for (const r of removed) {
		console.log(`  line ${lines.get(r.rule)} (${testKinds(r.rule)}): caught first by line ${r.by.map((b) => lines.get(b)).join(', ')}`
			+ (r.same ? ', which does the same' : ', which does something different'));
	}
	console.log();
}
const rulesIn = combined.reduce((n, c) => n + c.rules.length, 0);
console.log(`Combined ${rulesIn} neighbouring rules into ${combined.length}.`);
console.log();

// Checks.
let ok = true;
const syntax = check(out);
console.log(`Syntax check: ${syntax.ok ? 'passed' : 'FAILED: ' + syntax.errors[0].message}`);
ok &&= syntax.ok;

const harness = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'oracle', 'harness');
if (existsSync(harness)) {
	const dir = mkdtempSync(join(tmpdir(), 'mailfilter-tidy-'));
	const file = join(dir, 'tidied.mf');
	writeFileSync(file, out);
	try {
		execFileSync(harness, ['parse', file], { stdio: ['ignore', 'ignore', 'pipe'] });
		console.log("maildrop's parser: accepted");
	} catch (e) {
		ok = false;
		console.log(`maildrop's parser: REJECTED: ${e.stderr ? e.stderr.toString().trim() : e.message}`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
} else {
	console.log("maildrop's parser: not checked (build tests/oracle/harness to check)");
}

const after = readVisual(out);
if (!after.ok) {
	ok = false;
	console.log(`Visual editor: can't read the result: ${after.reason}`);
} else {
	const v = verifyTidy(readVisual(text).doc, after.doc);
	console.log(`Same deliveries: ${v.differences.length ? `FAILED for ${v.differences.length}` : 'yes'}, for ${v.checked.toLocaleString()} test messages`);
	ok &&= v.differences.length === 0;
}

if (!ok) {
	console.log('\nNot written: a check failed.');
	process.exit(1);
}
writeFileSync(output, out);
console.log(`\nWrote ${output}.`);
