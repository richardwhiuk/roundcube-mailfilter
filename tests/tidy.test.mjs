// Tests of tidying a rules file (js/visual/tidy.js, tools/tidy-rules.mjs):
// removing rules that can never run, combining neighbouring rules, and
// checking the result does the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readVisual, printVisual } from '../js/visual/model.js';
import { covers, unreachableRules, combinableRuns, tidy, verifyTidy, sameDestination } from '../js/visual/tidy.js';

const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');
const h = (header, match, value, negate = false) => ({ type: 'header', header, match, value, negate });
const sentTo = (address) => ({ type: 'sentTo', address, negate: false });
const rule = (cond, folder) => `if (${cond})\n{\n  to "Maildir/.${folder}"\n}\n`;
const doc = (text) => {
	const r = readVisual(text);
	assert.ok(r.ok, r.reason);
	return r.doc;
};

test('covers: when one test always matches what another does', () => {
	// Domains.
	assert.equal(covers(h('From', 'domainOrSub', 'example.com'), h('From', 'domain', 'example.com')), true);
	assert.equal(covers(h('From', 'domainOrSub', 'example.com'), h('From', 'domain', 'shop.example.com')), true);
	assert.equal(covers(h('From', 'domainOrSub', 'example.com'), h('From', 'subdomain', 'shop.example.com')), true);
	assert.equal(covers(h('From', 'domainOrSub', 'example.com'), h('From', 'address', 'a@shop.example.com')), true);
	assert.equal(covers(h('From', 'domain', 'example.com'), h('From', 'domain', 'shop.example.com')), false);
	assert.equal(covers(h('From', 'domain', 'shop.example.com'), h('From', 'domainOrSub', 'example.com')), false);
	assert.equal(covers(h('From', 'endsWith', 'bank.com'), h('From', 'domain', 'mybank.com')), true, 'the loose form');
	assert.equal(covers(h('From', 'domain', 'example.com'), h('From', 'domain', 'example.com.au')), true, 'domain patterns are open-ended');
	assert.equal(covers(h('From', 'domain', 'Example.COM'), h('from', 'domain', 'example.com')), true, 'any case');
	// Other headers, other kinds.
	assert.equal(covers(h('From', 'domain', 'example.com'), h('To', 'domain', 'example.com')), false);
	assert.equal(covers(h('Subject', 'contains', 'sale'), h('Subject', 'contains', 'big sale now')), true);
	assert.equal(covers(sentTo('a@b.com'), sentTo('A@B.com')), true);
	assert.equal(covers(sentTo('a@b.com'), h('To', 'address', 'a@b.com')), false);
	// Not certain: patterns, regex, negation.
	assert.equal(covers(h('From', 'regex', '.*'), h('From', 'domain', 'a.com')), false);
	assert.equal(covers(h('From', 'domain', 'a.com', true), h('From', 'domain', 'a.com')), false);
	assert.equal(covers({ type: 'pattern', pattern: '^From:', flags: '', negate: false }, h('From', 'domain', 'a.com')), false);
});

test('unreachableRules', () => {
	const d = doc(
		rule('/^From:.*@(.*\\.)?example\\.com/', 'A')
		+ '\n' + rule('/^From:.*@shop\\.example\\.com/', 'B') // never runs, different folder
		+ '\n' + rule('/^From:.*@other\\.com/ || /^From:.*@example\\.com/', 'A') // only one test caught: can run
		+ '\n' + rule('/^From:.*@x\\.com/ && /^From:.*@a\\.example\\.com/', 'C') // "and" with a caught test
		+ '\n' + rule('hasaddr("me@x.com")', 'D')
		+ '\n' + rule('hasaddr("ME@x.com")', 'D'), // the same address again
	);
	const found = unreachableRules(d);
	assert.deepEqual(found.map((u) => d.items.indexOf(u.rule)), [1, 3, 5]);
	assert.deepEqual(found.map(sameDestination), [false, false, true]);
	assert.deepEqual(found.map((u) => u.by.map((r) => d.items.indexOf(r))), [[0], [0], [4]]);
});

test('unreachableRules: only rules that always deliver catch, and not past an action', () => {
	const d = doc(
		'if (/^From:.*@a\\.com/)\n{\n  if (/^Subject:.*x/)\n  {\n    exit\n  }\n}\n' // doesn't always deliver
		+ '\n' + rule('/^From:.*@a\\.com/', 'A')
		+ '\n' + rule('!/^From:.*@b\\.com/', 'B') // negated: catches nothing
		+ '\n' + rule('/^From:.*@b\\.com/', 'C'),
	);
	assert.deepEqual(unreachableRules(d), []);
	// Nested levels are looked at separately.
	const n = doc('if (/^To:.*x/)\n{\n  if (/^From:.*@a\\.com/)\n  {\n    exit\n  }\n\n  if (/^From:.*@a\\.com/)\n  {\n    to "Maildir/.Z"\n  }\n}\n');
	assert.equal(unreachableRules(n).length, 1);
});

test('combinableRuns: neighbouring simple rules that do the same', () => {
	const d = doc(
		rule('/^From:.*@a\\.com/', 'A') + '\n' + rule('/^From:.*@b\\.com/', 'A')
		+ '\n# Section\n\n' + rule('/^From:.*@c\\.com/', 'A') // a comment ends a run
		+ '\n' + rule('/^From:.*@d\\.com/', 'B') // another folder ends it
		+ '\n' + rule('/^From:.*@e\\.com/', 'B')
		+ '\n' + rule('/^From:.*@f\\.com/ && /^Subject:.*x/', 'B') // "and": can't be joined with "or"
		+ '\n' + rule('/^From:.*@g\\.com/', 'B'),
	);
	const runs = combinableRuns(d);
	assert.deepEqual(runs.map((r) => r.map((x) => d.items.indexOf(x))), [[0, 1], [4, 5]]);
});

test('tidy: the text, with the rest kept exactly', () => {
	const head = '# Mail\n\nif (/^To:.*x/)\n{\n  exit\n}\n';
	const text = head
		+ '\n' + rule('/^From:.*@a\\.com/', 'A')
		+ '\n' + rule('/^From:.*@a\\.com/', 'A') // can never run
		+ '\n' + rule('/^From:.*@b\\.com/ || hasaddr("me@c.com")', 'A')
		+ '\n# Other\n\n' + rule('/^From:.*@d\\.com/', 'D');
	const d = doc(text);
	const { removed, combined } = tidy(d);
	assert.equal(removed.length, 1);
	assert.equal(combined.length, 1);
	assert.equal(printVisual(d), head
		+ '\nif (/^From:.*@a\\.com/ || /^From:.*@b\\.com/ || hasaddr("me@c.com"))\n{\n  to "Maildir/.A"\n}\n'
		+ '\n# Other\n\n' + rule('/^From:.*@d\\.com/', 'D'));
	assert.deepEqual(verifyTidy(doc(text), d).differences, []);
});

test('tidy: rules inside rules', () => {
	const text = 'if (/^To:.*x/)\n{\n  if (/^From:.*@a\\.com/)\n  {\n    exit\n  }\n\n  if (/^From:.*@b\\.com/)\n  {\n    exit\n  }\n}\n';
	const d = doc(text);
	tidy(d);
	assert.equal(printVisual(d), 'if (/^To:.*x/)\n{\n  if (/^From:.*@a\\.com/ || /^From:.*@b\\.com/)\n  {\n    exit\n  }\n}\n');
});

test('tidy: the fixture, checked', () => {
	const d = doc(fixture);
	tidy(d);
	const v = verifyTidy(doc(fixture), doc(printVisual(d)));
	assert.ok(v.checked > 20);
	assert.deepEqual(v.differences, []);
});

test('verifyTidy notices a change', () => {
	const before = doc(rule('/^From:.*@a\\.com/', 'A') + '\n' + rule('/^From:.*@(.*\\.)?a\\.com/', 'B'));
	// Wrong: the rules swapped.
	const after = doc(rule('/^From:.*@(.*\\.)?a\\.com/', 'B') + '\n' + rule('/^From:.*@a\\.com/', 'A'));
	const v = verifyTidy(before, after);
	assert.ok(v.differences.length > 0);
	assert.equal(v.differences[0].before, 'to "Maildir/.A"');
	assert.equal(v.differences[0].after, 'to "Maildir/.B"');
});

test('tools/tidy-rules.mjs: writes the file and reports', () => {
	const dir = mkdtempSync(join(tmpdir(), 'mailfilter-tidy-test-'));
	try {
		const input = join(dir, 'in.mf');
		const output = join(dir, 'out.mf');
		writeFileSync(input, rule('/^From:.*@a\\.com/', 'A') + '\n' + rule('/^From:.*@b\\.com/', 'A') + '\n' + rule('/^From:.*@a\\.com/', 'B'));
		const report = execFileSync(process.execPath, [new URL('../tools/tidy-rules.mjs', import.meta.url).pathname, input, output]).toString();
		assert.match(report, /Removed 1 rule that can never run:\n {2}line 11 \(From domain\): caught first by line 1, which does something different/);
		assert.match(report, /Combined 2 neighbouring rules into 1\./);
		assert.match(report, /Syntax check: passed/);
		assert.match(report, /Same deliveries: yes/);
		assert.equal(readFileSync(output, 'utf8'), 'if (/^From:.*@a\\.com/ || /^From:.*@b\\.com/)\n{\n  to "Maildir/.A"\n}\n');

		// A file the visual editor can't read isn't touched.
		writeFileSync(input, 'xfilter "reformail -A x"\n');
		rmSync(output, { force: true });
		assert.throws(() => execFileSync(process.execPath, [new URL('../tools/tidy-rules.mjs', import.meta.url).pathname, input, output], { stdio: 'pipe' }));
		assert.equal(existsSync(output), false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
