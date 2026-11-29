// Tests of the History tab's rule-by-rule summary (js/history/summary.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { compareVersions, summaryText } from '../js/history/summary.js';
import { readVisual, printVisual } from '../js/visual/model.js';
import { tidy } from '../js/visual/tidy.js';

const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');
const rule = (cond, folder) => `if (${cond})\n{\n  to "Maildir/.${folder}"\n}\n`;
const from = (domain) => `/^From:.*@${domain.replace(/\./g, '\\.')}/`;
const file = (...sections) => sections.map(([title, ...rules]) => `# ${title}\n\n` + rules.join('\n')).join('\n');

const base = file(['Shop', rule(from('a.com'), 'Shop'), rule(from('b.com'), 'Shop')], ['Travel', rule(from('air.com'), 'Travel')]);
const words = (c, kind) => c[kind].map((e) => e.words);

test('no changes, and comments only', () => {
	const c = compareVersions(base, base);
	assert.equal(summaryText(c), '');
	assert.equal(summaryText(compareVersions(base, base.replace('# Shop', '# Shop\n# (my shops)'))), '');
});

test('a rule added and removed, in words, with its section', () => {
	const after = file(['Shop', rule(from('a.com'), 'Shop')], ['Travel', rule(from('air.com'), 'Travel'), rule('hasaddr("trips@me.com")', 'Travel')]);
	const c = compareVersions(base, after);
	assert.equal(summaryText(c), '1 rule added, 1 removed');
	assert.deepEqual(words(c, 'added'), ['“Sent to trips@me.com” → Move to Travel']);
	assert.equal(c.added[0].section, 'Travel');
	assert.deepEqual(words(c, 'removed'), ['“From domain is b.com” → Move to Shop']);
});

test('changed: a new action, or a new condition for the same action', () => {
	let c = compareVersions(base, base.replace('Maildir/.Travel', 'Maildir/.Trips'));
	assert.equal(summaryText(c), '1 rule changed');
	assert.equal(c.changed[0].before.words, '“From domain is air.com” → Move to Travel');
	assert.equal(c.changed[0].after.words, '“From domain is air.com” → Move to Trips');
	// A domain changed.
	c = compareVersions(base, base.replace('air\\.com', 'rail\\.com'));
	assert.equal(summaryText(c), '1 rule changed');
	// A domain added to a rule.
	c = compareVersions(base, base.replace(from('air.com'), `${from('air.com')} || ${from('rail.com')}`));
	assert.equal(summaryText(c), '1 rule changed');
	// A different kind of test for the same folder isn't a change.
	c = compareVersions(base, base.replace(from('air.com'), 'hasaddr("air@me.com")'));
	assert.equal(summaryText(c), '1 rule added, 1 removed');
});

test('moved to another section, and sections added, removed and renamed', () => {
	let c = compareVersions(base, file(['Shop', rule(from('a.com'), 'Shop')], ['Travel', rule(from('air.com'), 'Travel'), rule(from('b.com'), 'Shop')]));
	assert.equal(summaryText(c), '1 rule moved');
	assert.deepEqual(c.moved.map((m) => [m.from, m.to]), [['Shop', 'Travel']]);
	c = compareVersions(base, base.replace('# Travel', '# Trips'));
	assert.equal(summaryText(c), '1 section renamed');
	assert.deepEqual(c.sectionsRenamed, [{ from: 'Travel', to: 'Trips' }]);
	c = compareVersions(base, base + '\n# Later\n');
	assert.equal(summaryText(c), '1 section added');
	c = compareVersions(base, file(['Shop', rule(from('a.com'), 'Shop'), rule(from('b.com'), 'Shop'), rule(from('air.com'), 'Travel')]));
	assert.equal(summaryText(c), '1 rule moved, 1 section removed');
});

test('combined, as Optimize does', () => {
	const text = file(['Shop', rule(from('a.com'), 'Shop'), rule(from('b.com'), 'Shop'), rule(from('c.com'), 'Shop')]);
	const r = readVisual(text);
	tidy(r.doc);
	const c = compareVersions(text, printVisual(r.doc));
	assert.equal(summaryText(c), '3 rules combined into 1');
	assert.equal(c.combined[0].into.words, '“From domain is a.com or From domain is b.com or From domain is c.com” → Move to Shop');
});

test('sub-rules are compared in their place', () => {
	const nested = (inner) => `if (/^To:.*@me\\.com/)\n{\n  if (${inner})\n  {\n    to "Maildir/.Me"\n  }\n}\n`;
	const c = compareVersions(nested(from('a.com')), nested(from('b.com')));
	assert.equal(summaryText(c), '1 rule changed');
	assert.equal(c.changed[0].after.words, '(sub-rule) “From domain is b.com” → Move to Me');
});

test('rules the visual editor can\'t read: no summary', () => {
	assert.equal(compareVersions(base, 'xfilter "reformail -A x"\n'), null);
});

test('the fixture against itself edited, and the real rules if present', () => {
	assert.equal(summaryText(compareVersions(fixture, fixture)), '');
	const real = new URL('../scratch/example.mailfilter', import.meta.url);
	const tidied = new URL('../scratch/example.tidied.mailfilter', import.meta.url);
	if (existsSync(real) && existsSync(tidied)) {
		const c = compareVersions(readFileSync(real, 'utf8'), readFileSync(tidied, 'utf8'));
		assert.equal(c.added.length, 0, 'every new rule is a combination');
		assert.ok(c.combined.length > 100);
	}
});
