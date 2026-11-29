// Tests of the rules history kept by bin/mailfilter-rules: the pruning
// rule on its own (with fixed dates), and the helper's write / list / show
// run against a temporary home directory instead of the user's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync, utimesSync, symlinkSync, chmodSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const helperPath = new URL('../bin/mailfilter-rules', import.meta.url).pathname;
const helper = readFileSync(helperPath, 'utf8');

// The awk program between "# BEGIN prune" and "# END prune".
const prune = helper.match(/# BEGIN prune\nPRUNE='([\s\S]*?)'\n# END prune/)[1];

/** The timestamps pruning deletes, given today (YYYYMMDD) and backups. */
function pruned(today, stamps) {
	const input = [...stamps].sort().reverse().join('\n') + '\n';
	return execFileSync('awk', ['-v', `t=${today}`, prune], { input }).toString().split('\n').filter(Boolean).sort();
}

test('prune: everything from today is kept', () => {
	assert.deepEqual(pruned('20261129', ['20261129T000001Z', '20261129T120000Z', '20261129T235959Z']), []);
});

test('prune: the newest from each of the previous 7 days', () => {
	assert.deepEqual(pruned('20261129', [
		'20261128T080000Z', '20261128T200000Z', // yesterday: keep the evening one
		'20261122T010000Z', '20261122T020000Z', // 7 days ago: still a day of its own
		'20261125T120000Z',
	]), ['20261122T010000Z', '20261128T080000Z']);
});

test('prune: the newest from each month within the last 12 months', () => {
	assert.deepEqual(pruned('20261129', [
		'20261121T120000Z', '20261103T120000Z', // 8+ days ago, this month: one for November
		'20261031T235959Z', '20261001T000000Z',
		'20251215T120000Z', '20251201T120000Z', // December 2025 is 11 months ago
	]), ['20251201T120000Z', '20261001T000000Z', '20261103T120000Z']);
});

test('prune: the newest from each year before that', () => {
	assert.deepEqual(pruned('20261129', [
		'20251130T120000Z', '20250105T120000Z', // 2025 before December: one for 2025
		'20240601T120000Z', '20240101T120000Z', '20231231T120000Z',
	]), ['20240101T120000Z', '20250105T120000Z']);
});

test('prune: across month and year ends, and leap days', () => {
	// 7 days before 2 March 2024 is 24 February (2024 is a leap year).
	assert.deepEqual(pruned('20240302', ['20240224T010000Z', '20240224T020000Z', '20240223T010000Z', '20240223T020000Z']),
		['20240223T010000Z', '20240224T010000Z']);
	// 1 January: yesterday is a day of its own, last December a month.
	assert.deepEqual(pruned('20270101', ['20261231T010000Z', '20261231T020000Z', '20261201T010000Z', '20261202T010000Z']),
		['20261201T010000Z', '20261231T010000Z']);
	// A clock set wrong: backups from the future are kept.
	assert.deepEqual(pruned('20261129', ['20271129T010000Z', '20271129T020000Z']), []);
});

test('prune: a long history shrinks to about 20 versions', () => {
	const stamps = [];
	for (let t = Date.UTC(2020, 0, 1); t < Date.UTC(2026, 10, 30); t += 6 * 3600 * 1000) {
		stamps.push(new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, ''));
	}
	const kept = stamps.length - pruned('20261129', stamps).length;
	// 4 today, 7 days, 12 months (November once, as the week takes the rest), 6 years (2020-2025 less December).
	assert.equal(kept, 4 + 7 + 12 + 6);
});

// The helper, with its home directory replaced by a temporary one.
function sandbox() {
	const home = mkdtempSync(join(tmpdir(), 'mailfilter-history-test-'));
	const script = join(home, 'helper.sh');
	writeFileSync(script, helper
		.replace(/^home=.*$/m, `home='${home}'`)
		.replace(/^MAILDROP=.*$/m, 'MAILDROP=/nonexistent'));
	chmodSync(script, 0o755);
	const run = (args, input = '') => spawnSync('/bin/sh', [script, ...args], { input });
	const files = () => readdirSync(home).filter((f) => f.startsWith('.mailfilter')).sort();
	const age = (name, date) => utimesSync(join(home, name), date, date);
	const stamp = (date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
	return { home, run, files, age, stamp, done: () => rmSync(home, { recursive: true, force: true }) };
}

test('helper: write keeps the old version, named by when it was saved', () => {
	const s = sandbox();
	try {
		assert.equal(s.run(['write'], 'one\n').status, 0);
		assert.deepEqual(s.files(), ['.mailfilter'], 'nothing to keep the first time');
		const then = new Date(Date.now() - 3600 * 1000);
		s.age('.mailfilter', then);
		assert.equal(s.run(['write'], 'two\n').status, 0);
		const backup = `.mailfilter.${s.stamp(then)}`;
		assert.deepEqual(s.files(), ['.mailfilter', backup]);
		assert.equal(readFileSync(join(s.home, backup), 'utf8'), 'one\n');
		// Saving the same rules again keeps nothing new.
		s.age('.mailfilter', new Date(Date.now() - 1800 * 1000));
		assert.equal(s.run(['write'], 'two\n').status, 0);
		assert.deepEqual(s.files(), ['.mailfilter', backup]);
	} finally {
		s.done();
	}
});

test('helper: list and show', () => {
	const s = sandbox();
	try {
		const older = new Date('2026-11-29T09:15:00Z');
		writeFileSync(join(s.home, '.mailfilter.20261129T091500Z'), 'old rules\n');
		writeFileSync(join(s.home, '.mailfilter'), 'new rules!\n');
		s.age('.mailfilter', new Date('2026-11-29T14:30:05Z'));
		s.age('.mailfilter.20261129T091500Z', older);
		// Not versions: never listed.
		writeFileSync(join(s.home, '.mailfilter.bak'), 'x');
		writeFileSync(join(s.home, '.mailfilter.20261129T091500Z~'), 'x');
		writeFileSync(join(s.home, '.mailfilter.abc123'), 'x');
		symlinkSync('/etc/passwd', join(s.home, '.mailfilter.20261101T000000Z'));

		const list = s.run(['list']);
		assert.equal(list.status, 0);
		assert.equal(list.stdout.toString(),
			'.mailfilter 20261129T143005Z 11\n'
			+ '.mailfilter.20261129T091500Z 20261129T091500Z 10\n');

		const show = (name) => s.run(['show'], name);
		assert.equal(show('.mailfilter.20261129T091500Z\n').stdout.toString(), 'old rules\n');
		assert.equal(show('.mailfilter.20261129T091500Z').stdout.toString(), 'old rules\n', 'no newline needed');
		assert.equal(show('.mailfilter.20261128T091500Z').status, 4, 'gone (pruned)');
		for (const bad of ['.mailfilter', '.mailfilter.bak', '../.mailfilter.20261129T091500Z', '/etc/passwd',
			'.mailfilter.20261129T091500Z/../../etc', '.mailfilter.20261129T091500Z\n.mailfilter']) {
			const r = show(bad);
			assert.ok(r.status === 1 || (bad.includes('\n') && r.stdout.toString() === 'old rules\n'), bad);
		}
		assert.equal(show('.mailfilter.20261101T000000Z').status, 1, 'a symlink');
		assert.equal(s.run(['delete']).status, 2);
	} finally {
		s.done();
	}
});

test('helper: write moves an old ~/.mailfilter.bak into the history and prunes', () => {
	const s = sandbox();
	try {
		const day = 24 * 3600 * 1000;
		const now = Date.now();
		writeFileSync(join(s.home, '.mailfilter'), 'current\n');
		s.age('.mailfilter', new Date(now - 2 * day));
		writeFileSync(join(s.home, '.mailfilter.bak'), 'previous\n');
		s.age('.mailfilter.bak', new Date(now - 3 * day));
		// Two from 4 days ago (01:00 and 02:00 UTC that day): only the newer one stays.
		const fourDaysAgo = Math.floor((now - 4 * day) / day) * day;
		for (const [i, text] of [[2, 'a'], [1, 'b']]) {
			const at = new Date(fourDaysAgo + i * 3600 * 1000);
			const name = `.mailfilter.${s.stamp(at)}`;
			writeFileSync(join(s.home, name), text);
			s.age(name, at);
		}
		assert.equal(s.run(['write'], 'new\n').status, 0);
		const names = s.files();
		assert.equal(names.length, 4, names.join(' '));
		assert.ok(!names.includes('.mailfilter.bak'));
		assert.ok(names.includes(`.mailfilter.${s.stamp(new Date(now - 3 * day))}`));
		assert.ok(names.includes(`.mailfilter.${s.stamp(new Date(now - 2 * day))}`));
		assert.ok(names.includes(`.mailfilter.${s.stamp(new Date(fourDaysAgo + 2 * 3600 * 1000))}`));
		assert.equal(readFileSync(join(s.home, '.mailfilter'), 'utf8'), 'new\n');
	} finally {
		s.done();
	}
});
