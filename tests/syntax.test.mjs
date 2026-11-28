// Checks js/maildrop-syntax.js against tests/corpus.json (expected results
// from maildrop itself; see tests/oracle/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check, highlight } from '../js/maildrop-syntax.js';

const corpus = JSON.parse(readFileSync(new URL('./corpus.json', import.meta.url)));

for (const c of corpus) {
	test(c.name, () => {
		const r = check(c.text);
		assert.deepEqual(r.maildrop, c.maildrop, 'maildrop messages');
		const regexErrors = r.errors.filter((e) => e.message.startsWith('Invalid pattern'));
		assert.equal(regexErrors.length > 0, !!c.regexError, 'regex error');
		assert.equal(r.ok, c.ok && !c.regexError, 'ok');
		if (c.hint) {
			assert.ok(r.errors[0]?.hint?.includes(c.hint), `hint containing "${c.hint}", got ${r.errors[0]?.hint}`);
		}
		if (c.warn) {
			assert.ok(r.warnings.some((w) => w.message.includes(c.warn)), `warning containing "${c.warn}"`);
		} else {
			assert.deepEqual(r.warnings.map((w) => w.message), [], 'no warnings');
		}
		for (const e of r.errors) {
			assert.ok(e.from >= 0 && e.to >= e.from && e.to <= c.text.length, 'error span in range');
		}
		// Highlighting must cover the text without crashing.
		for (const s of highlight(c.text)) assert.ok(s.from < s.to && s.to <= c.text.length);
	});
}
