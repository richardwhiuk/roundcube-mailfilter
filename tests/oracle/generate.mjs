// Regenerates tests/corpus.json: runs every case in tests/cases.mjs through
// maildrop's own parser (tests/oracle/harness, see build.sh) and records
// what maildrop printed.
//
//   node tests/oracle/generate.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import cases from '../cases.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const harness = join(here, 'harness');

export function maildropParse(text, dir) {
	const file = join(dir, 'case.mf');
	writeFileSync(file, text);
	try {
		execFileSync(harness, ['parse', file], { stdio: ['ignore', 'ignore', 'pipe'] });
		return { ok: true, maildrop: [] };
	} catch (e) {
		if (e.status !== 75) throw e;
		const lines = e.stderr.toString().split('\n').filter(Boolean)
			.map((l) => l.split(file).join('FILE'));
		return { ok: false, maildrop: lines };
	}
}

export function maildropTokens(text, dir) {
	const file = join(dir, 'case.mf');
	writeFileSync(file, text);
	return execFileSync(harness, ['tokens', file], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const dir = mkdtempSync(join(tmpdir(), 'mailfilter-oracle-'));
	try {
		const out = cases.map((c) => ({ ...c, ...maildropParse(c.text, dir) }));
		writeFileSync(join(here, '..', 'corpus.json'), JSON.stringify(out, null, '\t') + '\n');
		console.log(`wrote ${out.length} cases (${out.filter((c) => !c.ok).length} rejected by maildrop)`);
	} finally {
		rmSync(dir, { recursive: true });
	}
}
