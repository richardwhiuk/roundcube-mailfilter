// Tests of the History tab's line diff (js/history/diff.js), including
// random texts checked against a plain dynamic-programming LCS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { splitLines, diffLines, hunks, diffStats, splitRows } from '../js/history/diff.js';

const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');

// The length of the longest common subsequence, the slow way.
function lcsLength(a, b) {
	let prev = new Array(b.length + 1).fill(0);
	for (let i = 1; i <= a.length; i++) {
		const row = [0];
		for (let j = 1; j <= b.length; j++) {
			row[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], row[j - 1]);
		}
		prev = row;
	}
	return prev[b.length];
}

// A diff must rebuild both texts, and keep as many lines as possible.
function checkDiff(before, after) {
	const d = diffLines(before, after);
	const a = splitLines(before);
	const b = splitLines(after);
	assert.deepEqual(d.filter((x) => x.type !== 'add').map((x) => x.text), a);
	assert.deepEqual(d.filter((x) => x.type !== 'del').map((x) => x.text), b);
	assert.deepEqual(d.filter((x) => x.a !== null).map((x) => x.a), a.map((_, i) => i + 1));
	assert.deepEqual(d.filter((x) => x.b !== null).map((x) => x.b), b.map((_, i) => i + 1));
	assert.equal(d.filter((x) => x.type === 'same').length, lcsLength(a, b));
	return d;
}

test('splitLines', () => {
	assert.deepEqual(splitLines(''), []);
	assert.deepEqual(splitLines('a\nb\n'), ['a', 'b']);
	assert.deepEqual(splitLines('a\nb'), ['a', 'b']);
	assert.deepEqual(splitLines('\n'), ['']);
});

test('diffLines: simple cases', () => {
	assert.deepEqual(checkDiff('a\nb\nc\n', 'a\nb\nc\n').map((x) => x.type), ['same', 'same', 'same']);
	assert.deepEqual(checkDiff('', 'a\n').map((x) => x.type), ['add']);
	assert.deepEqual(checkDiff('a\n', '').map((x) => x.type), ['del']);
	assert.deepEqual(checkDiff('a\nb\nc\n', 'a\nx\nc\n').map((x) => x.type + x.text), ['samea', 'delb', 'addx', 'samec']);
	assert.deepEqual(checkDiff('a\nb\nc\nd\n', 'a\nd\n').map((x) => x.type), ['same', 'del', 'del', 'same']);
});

test('diffLines: random texts, against a plain LCS', () => {
	let seed = 12345;
	const rand = (n) => {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		return seed % n;
	};
	for (let round = 0; round < 400; round++) {
		const alphabet = 1 + rand(6);
		const text = (len) => Array.from({ length: len }, () => 'l' + rand(alphabet)).join('\n');
		const a = text(rand(30));
		// Sometimes unrelated, sometimes an edit of a.
		let b;
		if (rand(2)) {
			b = text(rand(30));
		} else {
			const lines = splitLines(a);
			for (let e = rand(5); e > 0; e--) {
				const at = rand(lines.length + 1);
				if (rand(2) && lines.length) lines.splice(at, 1);
				else lines.splice(at, 0, 'l' + rand(alphabet + 2));
			}
			b = lines.join('\n');
		}
		checkDiff(a, b);
	}
});

test('diffLines: a big change is quick', () => {
	const a = Array.from({ length: 4000 }, (_, i) => `line ${i}`).join('\n');
	const b = Array.from({ length: 4000 }, (_, i) => `line ${i % 3 ? i : 'x' + i}`).join('\n');
	const t = Date.now();
	const d = diffLines(a, b);
	assert.ok(Date.now() - t < 2000);
	assert.deepEqual(diffStats(d), { added: 1334, removed: 1334 });
	// Completely different texts.
	const c = Array.from({ length: 4000 }, (_, i) => `other ${i}`).join('\n');
	assert.deepEqual(diffStats(diffLines(a, c)), { added: 4000, removed: 4000 });
});

test('hunks: context, joining, and the section above', () => {
	const before = ['# Shop', '', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', '', '# Travel', '', 't1', 't2'].join('\n');
	const after = before.replace('r2', 'R2').replace('r4', 'R4').replace('t2', 'T2');
	const h = hunks(diffLines(before, after));
	assert.equal(h.length, 2, 'the two Shop changes join; Travel is far enough away');
	assert.equal(h[0].section, 'Shop');
	assert.deepEqual(h[0].lines.map((x) => x.text), ['# Shop', '', 'r1', 'r2', 'R2', 'r3', 'r4', 'R4', 'r5', 'r6', 'r7']);
	assert.equal(h[0].lines[0].a, 1);
	assert.equal(h[1].section, 'Travel');
	assert.deepEqual(h[1].lines.map((x) => x.type), ['same', 'same', 'same', 'del', 'add']);
	assert.deepEqual(hunks(diffLines(before, before)), []);
});

test('hunks: section headings', () => {
	const h = (before, after) => hunks(diffLines(before, after), 0).map((x) => x.section);
	assert.deepEqual(h('a\n', 'b\n'), [null], 'no heading above');
	assert.deepEqual(h('## Travel ##\nx\n', '## Travel ##\ny\n'), ['Travel']);
	assert.deepEqual(h('# Mail\n#if (/x/)\nx\n', '# Mail\n#if (/x/)\ny\n'), ['Mail'], 'not a commented-out rule');
	assert.deepEqual(h('# Mail\n#####\nx\n', '# Mail\n#####\ny\n'), ['Mail'], 'not a rule of #s');
	// A heading that was renamed: the new name.
	assert.deepEqual(h('# Old\nx\na\nb\nc\nd\ne\nf\nz\n', '# New\nx\na\nb\nc\nd\ne\nf\nZ\n'), [null, 'New']);
});

test('the fixture, and the real rules if present', () => {
	const edited = fixture.replace(/\n\n/, '\n\n# Added\n\nif (/^From:.*@new\\.example/)\n{\n  to "Maildir/.New"\n}\n\n');
	const d = checkDiff(fixture, edited);
	assert.deepEqual(diffStats(d), { added: 7, removed: 0 });
	const real = new URL('../scratch/example.mailfilter', import.meta.url);
	const tidied = new URL('../scratch/example.tidied.mailfilter', import.meta.url);
	if (existsSync(real) && existsSync(tidied)) {
		const a = readFileSync(real, 'utf8');
		const b = readFileSync(tidied, 'utf8');
		const t = Date.now();
		const rd = diffLines(a, b);
		assert.ok(Date.now() - t < 3000, `took ${Date.now() - t}ms`);
		assert.deepEqual(rd.filter((x) => x.type !== 'add').map((x) => x.text), splitLines(a));
		assert.deepEqual(rd.filter((x) => x.type !== 'del').map((x) => x.text), splitLines(b));
	}
});

test('splitRows: changes paired row by row', () => {
	const rows = splitRows(diffLines('a\nb\nc\nd\n', 'a\nB\nC\nX\nd\n'));
	const side = (l) => (l ? l.type[0] + l.text : '-');
	assert.deepEqual(rows.map((r) => side(r.left) + ' ' + side(r.right)), ['sa sa', 'db aB', 'dc aC', '- aX', 'sd sd']);
	assert.deepEqual(splitRows(diffLines('a\nb\n', 'a\n')).map((r) => side(r.left) + ' ' + side(r.right)), ['sa sa', 'db -']);
});
