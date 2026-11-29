// Tests of the History tab (js/history/view.jsx, wired up by js/editor.js
// and client.js): the list of saved versions, what each save changed, the
// comparison with the rules now, Restore, and errors. client.js runs
// against a small stand-in for Roundcube's rcmail, whose requests a fake
// server answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const bundle = readFileSync(new URL('../editor.min.js', import.meta.url), 'utf8');
const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

const rule = (from, folder) => `if (/^From:.*@${from.replace(/\./g, '\\.')}/)\n{\n  to "Maildir/.${folder}"\n}\n`;
const v1 = '# Shop\n\n' + rule('a.com', 'Shop') + '\n# Travel\n\n' + rule('air.com', 'Travel');
const v2 = '# Shop\n\n' + rule('a.com', 'Shop') + '\n' + rule('b.com', 'Shop') + '\n# Travel\n\n' + rule('air.com', 'Travel');
const v3 = v2.replace('air\\.com', 'rail\\.com');

const VERSIONS = [
	{ name: '.mailfilter', current: true, time: 3, size: v3.length, date: 'Today 12:10', full: '2026-11-29 12:10' },
	{ name: '.mailfilter.20261129T120930Z', current: false, time: 2, size: v2.length, date: 'Today 12:09', full: '2026-11-29 12:09' },
	{ name: '.mailfilter.20261128T090000Z', current: false, time: 1, size: v1.length, date: 'Yesterday 09:00', full: '2026-11-28 09:00' },
];
const TEXTS = { '.mailfilter': v3, '.mailfilter.20261129T120930Z': v2, '.mailfilter.20261128T090000Z': v1 };

function page({ text = v3, versions = VERSIONS, texts = TEXTS, server } = {}) {
	const dom = new JSDOM('<form id="mailfilter-form"><input type="hidden" name="_hash" value="h"><textarea id="mailfilter-rules"></textarea></form>',
		{ runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://mail.example.com/' });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	window.eval(bundle);
	const doc = window.document;
	const textarea = doc.getElementById('mailfilter-rules');
	textarea.value = text;
	const commands = {};
	const handlers = {};
	const messages = [];
	const requests = [];
	const fire = (name, args) => handlers[name] && handlers[name](args);
	// The fake server: answers like history_action and version_action.
	const answer = server ?? ((action, params) => {
		if (action === 'plugin.mailfilter.history') return ['plugin.mailfilter_history', { versions }];
		if (params._name in texts) return ['plugin.mailfilter_version', { name: params._name, text: texts[params._name] }];
		return ['plugin.mailfilter_history_error', { name: params._name, message: 'That version of your rules no longer exists.' }];
	});
	window.rcmail = {
		env: { action: 'plugin.mailfilter.rules' },
		gui_objects: { mailfilterform: doc.getElementById('mailfilter-form'), mailfilterrules: textarea },
		addEventListener: (name, fn) => { handlers[name] = fn; },
		register_command: (name, fn, enabled) => { commands[name] = { fn, enabled }; },
		enable_command: (...args) => {
			const enabled = args.pop();
			for (const name of args) commands[name] = { ...commands[name], enabled };
		},
		display_message: (t, type) => messages.push([t, type]),
		gettext: (s) => (s === 'mailfilter.restored' ? 'Restored $date.' : s),
		set_busy: () => {},
		goto_url: () => {},
		http_get: (action, params) => {
			requests.push([action, params]);
			let done;
			window.setTimeout(() => {
				const reply = answer(action, params);
				if (reply) fire(...reply);
				done && done();
			}, 0);
			return { always: (fn) => { done = fn; } };
		},
	};
	window.eval(client);
	handlers.init();
	const settle = async (n = 6) => {
		for (let i = 0; i < n; i++) await new Promise((r) => window.setTimeout(r, 20));
	};
	const $ = (s) => doc.querySelector(s);
	const $$ = (s) => [...doc.querySelectorAll(s)];
	const open = async () => {
		$('#mailfilter-tab-history').click();
		await settle();
	};
	const items = () => $$('.mf-history-item').map((b) => b.textContent);
	const diffText = () => $$('.mf-diff-lines tr').map((tr) => [...tr.children].map((td) => td.textContent).join('|'));
	return { window, doc, textarea, commands, messages, requests, settle, $, $$, open, items, diffText };
}

test('the History tab is last, on the right, and loads the versions when opened', async () => {
	const p = page();
	assert.deepEqual(p.$$('[role=tab]').map((t) => t.textContent), ['Visual', 'Code', 'History']);
	assert.ok(p.$('#mailfilter-tab-history').classList.contains('mailfilter-tab-history'));
	// The unsaved-changes marker sits just before History, hidden from
	// screen readers there; a hidden copy outside the tablist announces it.
	assert.deepEqual([...p.$('[role=tablist]').children].map((e) => e.className),
		['mailfilter-tab mailfilter-tab-visual', 'mailfilter-tab mailfilter-tab-code', 'mailfilter-dirty', 'mailfilter-tab mailfilter-tab-history']);
	assert.equal(p.$('.mailfilter-dirty').getAttribute('aria-hidden'), 'true');
	assert.equal(p.$('.mailfilter-dirty-live').getAttribute('aria-live'), 'polite');
	assert.equal(p.$('.mailfilter-dirty-live').closest('[role=tablist]'), null);
	assert.equal(p.requests.length, 0, 'nothing asked until it is opened');
	await p.open();
	assert.equal(p.$('#mailfilter-tab-history').getAttribute('aria-selected'), 'true');
	assert.equal(p.$('#mailfilter-panel-history').hidden, false);
	// What each save changed, once all the versions have loaded.
	assert.deepEqual(p.items(), ['Current versionToday 12:10 · ' + (v3.length / 1024).toFixed(1) + ' KB1 rule changed',
		'Today 12:09' + (v2.length / 1024).toFixed(1) + ' KB1 rule added', 'Yesterday 09:00' + (v1.length / 1024).toFixed(1) + ' KB']);
	assert.equal(p.$('.mf-history-item.selected').dataset.name, '.mailfilter');
	assert.equal(p.$('.mf-history-title').textContent, 'Current version, saved 2026-11-29 12:10');
	assert.equal(p.$('.mf-history-restore'), null, 'nothing to restore for the current version');
});

test('what this save changed: the version before it against this one', async () => {
	const p = page();
	await p.open();
	assert.equal(p.$('.mf-history-modes input').checked, true, 'the default');
	assert.equal(p.$('.mf-diff-stats > span').textContent, '1 line added, 1 line removed');
	assert.equal(p.$$('.mf-hunk').length, 1);
	assert.equal(p.$('.mf-hunk-head').textContent, 'In Travelline 12', 'where the hunk starts, with its context');
	assert.ok(p.diffText().includes('15||−|if (/^From:.*@air\\.com/)'));
	assert.ok(p.diffText().includes('|15|+|if (/^From:.*@rail\\.com/)'));
	// An older version.
	p.$$('.mf-history-item')[1].click();
	await p.settle();
	assert.equal(p.$('.mf-diff-stats > span').textContent, '5 lines added, 0 lines removed');
	assert.equal(p.$('.mf-hunk-head strong').textContent, 'Shop');
	// The oldest: nothing to compare with.
	p.$$('.mf-history-item')[2].click();
	await p.settle();
	assert.match(p.$('.mf-history-body').textContent, /oldest version kept/);
	assert.equal(p.$('.mf-diff'), null);
	// Each version was fetched once.
	assert.deepEqual(p.requests.map((r) => r[1]._name ?? r[0]).sort(),
		['.mailfilter', '.mailfilter.20261128T090000Z', '.mailfilter.20261129T120930Z', 'plugin.mailfilter.history']);
});

test('compared with your rules now, including unsaved edits', async () => {
	const p = page();
	await p.open();
	p.$$('.mf-history-modes input')[1].click();
	await p.settle();
	assert.equal(p.$('.mf-history-body').textContent, 'There are no unsaved changes.');
	// An older version against the rules now.
	p.$$('.mf-history-item')[2].click();
	await p.settle();
	assert.equal(p.$('.mf-diff-stats > span').textContent, '6 lines added, 1 line removed', 'the b.com rule, and air to rail');
	// An unsaved edit (deleting the b.com rule in the visual view) shows up
	// next time the tab is opened.
	p.$('#mailfilter-tab-visual').click();
	await p.settle();
	p.$$('.mf-section-toggle').find((b) => b.textContent.includes('Shop')).click();
	await p.settle();
	const li = p.$$('li.mf-rule').find((r) => r.textContent.includes('b.com'));
	[...li.querySelectorAll('.mf-tool')].find((b) => b.getAttribute('aria-label') === 'Delete rule').click();
	await p.settle();
	await p.open();
	p.$$('.mf-history-item')[0].click();
	await p.settle();
	assert.equal(p.$('.mf-diff-stats > span').textContent, '0 lines added, 5 lines removed');
	assert.ok(p.diffText().includes('8||−|if (/^From:.*@b\\.com/)'));
});

test('Restore puts a version in the editor, unsaved, and Undo takes it back', async () => {
	const p = page();
	assert.equal(p.commands['plugin.mailfilter.save'].enabled, false);
	await p.open();
	p.$$('.mf-history-item')[2].click();
	await p.settle();
	const restore = p.$('.mf-history-restore');
	assert.equal(restore.disabled, false);
	restore.click();
	await p.settle();
	assert.equal(p.textarea.value, v1);
	assert.equal(p.$('#mailfilter-tab-visual').getAttribute('aria-selected'), 'true', 'back to the tab used last');
	assert.deepEqual(p.messages.at(-1), ['Restored 2026-11-28 09:00.', 'confirmation']);
	assert.equal(p.commands['plugin.mailfilter.save'].enabled, true, 'not saved yet');
	assert.match(p.$('.mailfilter-dirty').textContent, /Unsaved changes/);
	assert.match(p.$('.mailfilter-dirty-live').textContent, /Unsaved changes/);
	p.$('.mf-undo').click();
	await p.settle();
	assert.equal(p.textarea.value, v3);
	assert.equal(p.commands['plugin.mailfilter.save'].enabled, false);
});

test('Restore goes to the code tab if that was used last, or the visual view can\'t show the version', async () => {
	const odd = 'xfilter "reformail -A x"\n';
	const p = page({ texts: { ...TEXTS, '.mailfilter.20261128T090000Z': odd } });
	await p.open();
	p.$$('.mf-history-item')[2].click();
	await p.settle();
	p.$('.mf-history-restore').click();
	await p.settle();
	assert.equal(p.textarea.value, odd);
	assert.equal(p.$('#mailfilter-tab-code').getAttribute('aria-selected'), 'true');
});

test('Restore is disabled for a version that is the same as the rules now', async () => {
	const p = page({ text: v2 });
	await p.open();
	p.$$('.mf-history-item')[1].click();
	await p.settle();
	assert.equal(p.$('.mf-history-restore').disabled, true);
});

test('errors: no history, a missing version, and no answer', async () => {
	let p = page({ server: (action) => ['plugin.mailfilter_history_error', { name: null, message: 'The history of your rules is not available.' }] });
	await p.open();
	assert.equal(p.$('.mf-history .mf-error').textContent, 'The history of your rules is not available.');

	p = page({ texts: { '.mailfilter': v3 } });
	await p.open();
	p.$$('.mf-history-item')[1].click();
	await p.settle();
	assert.equal(p.$('.mf-history-body').textContent, 'That version of your rules no longer exists.');
	assert.equal(p.$('.mf-history-restore').disabled, true);

	p = page({ server: () => null });
	await p.open();
	assert.equal(p.$('.mf-history .mf-error').textContent, 'mailfilter.noresponse');
});

test('only the current file: nothing earlier yet', async () => {
	const p = page({ versions: VERSIONS.slice(0, 1) });
	await p.open();
	assert.match(p.$('.mf-history-body').textContent, /No earlier versions are kept yet/);
	const q = page({ versions: [] });
	await q.open();
	assert.equal(q.$('.mf-history').textContent, 'There are no saved versions yet.');
});

test('opening the tab again reloads the list (and the current file), not the backups', async () => {
	const p = page();
	await p.open();
	p.$('#mailfilter-tab-code').click();
	await p.open();
	const asked = p.requests.map((r) => r[1]._name ?? r[0]);
	assert.equal(asked.filter((a) => a === 'plugin.mailfilter.history').length, 2);
	assert.equal(asked.filter((a) => a === '.mailfilter').length, 2);
	assert.equal(asked.filter((a) => a === '.mailfilter.20261129T120930Z').length, 1);
});

test('arrow keys move through the versions', async () => {
	const p = page();
	await p.open();
	const list = p.$('.mf-history-list');
	const key = (k) => p.doc.activeElement.dispatchEvent(new p.window.KeyboardEvent('keydown', { key: k, bubbles: true }));
	p.$('.mf-history-item').focus();
	key('ArrowDown');
	await p.settle();
	assert.equal(p.$('.mf-history-item.selected').dataset.name, '.mailfilter.20261129T120930Z');
	assert.equal(p.doc.activeElement, p.$('.mf-history-item.selected'));
	key('End');
	await p.settle();
	assert.equal(p.$('.mf-history-item.selected').dataset.name, '.mailfilter.20261128T090000Z');
	key('Home');
	await p.settle();
	assert.equal(p.$('.mf-history-item.selected').dataset.name, '.mailfilter');
	assert.ok(list.contains(p.doc.activeElement));
});

test('a long diff is shown in part until asked', async () => {
	const big = Array.from({ length: 2000 }, (_, i) => `# line ${i}`).join('\n') + '\n';
	const p = page({ text: big, texts: { ...TEXTS, '.mailfilter': big } });
	await p.open();
	assert.match(p.$('.mf-history-body').textContent, /Showing 1500 of \d+ lines/);
	assert.equal(p.$$('.mf-diff-lines tr').length, 1500);
	p.$('.mf-diff-all').click();
	await p.settle();
	assert.ok(p.$$('.mf-diff-lines tr').length > 2000);
});

test('the changes, rule by rule, above the lines', async () => {
	const p = page();
	await p.open();
	const groups = () => p.$$('.mf-change-group').map((g) => g.textContent);
	assert.deepEqual(groups(), ['Changed (1)From domain is air.com → Travel became From domain is rail.com → Travel in Travel']);
	// Each rule boxed, with its plain words as a tooltip.
	const boxes = p.$$('.mf-change-rule');
	assert.equal(boxes.length, 2);
	assert.equal(boxes[0].title, 'From domain is air.com → Move to Travel');
	assert.equal(boxes[0].querySelector('.mf-field').textContent, 'From');
	assert.equal(boxes[0].querySelector('.mf-value').textContent, 'air.com');
	assert.equal(boxes[0].querySelector('.mf-target').textContent, 'Travel');
	p.$$('.mf-history-item')[1].click();
	await p.settle();
	assert.deepEqual(groups(), ['Added (1)From domain is b.com → Shop in Shop']);
	// Compared with the rules now.
	p.$$('.mf-history-modes input')[1].click();
	await p.settle();
	assert.equal(groups().length, 1);
	assert.match(groups()[0], /^Changed \(1\)/);
});

test('long lists of changes are cut short', async () => {
	const many = '# Shop\n\n' + Array.from({ length: 15 }, (_, i) => rule(`s${i}.com`, 'Deals')).join('\n');
	const p = page({ text: many, texts: { ...TEXTS, '.mailfilter': many } });
	await p.open();
	const removed = p.$$('.mf-change-group').find((g) => g.textContent.startsWith('Removed'));
	assert.ok(removed, 'v2 had rules that are gone now');
	const group = p.$$('.mf-change-group').find((g) => g.textContent.startsWith('Added (15)'));
	assert.equal(group.querySelectorAll('li').length, 11);
	assert.equal(group.querySelector('.mf-change-more').textContent, 'and 5 more');
});

test('rules the visual editor can\'t read: line counts in the list, no change list', async () => {
	const odd = 'xfilter "reformail -A x"\n';
	const p = page({ text: odd, texts: { ...TEXTS, '.mailfilter': odd } });
	await p.open();
	assert.match(p.items()[0], /\+1 −\d+ lines$/);
	assert.equal(p.$('.mf-changes'), null);
	assert.ok(p.$('.mf-diff'));
});

test('Download saves the version as a text file', async () => {
	const p = page();
	const saved = [];
	p.window.URL.createObjectURL = (blob) => {
		saved.push(blob);
		return 'blob:x';
	};
	p.window.URL.revokeObjectURL = () => {};
	const clicks = [];
	p.window.HTMLAnchorElement.prototype.click = function () { clicks.push([this.download, this.href]); };
	await p.open();
	p.$$('.mf-history-item')[1].click();
	await p.settle();
	const button = p.$('.mf-history-download');
	assert.equal(button.disabled, false);
	button.click();
	assert.deepEqual(clicks, [['mailfilter-20261129T120930Z.txt', 'blob:x']]);
	assert.equal(await saved[0].text(), v2);
	// The current version too, named by when it was saved.
	p.$$('.mf-history-item')[0].click();
	await p.settle();
	p.$('.mf-history-download').click();
	assert.equal(clicks[1][0], 'mailfilter-19700101T000003Z.txt');
	assert.equal(await saved[1].text(), v3);
});

test('split view: old on the left, new on the right, remembered', async () => {
	const p = page();
	await p.open();
	const buttons = () => p.$$('.mf-diff-layout button');
	assert.deepEqual(buttons().map((b) => [b.textContent, b.getAttribute('aria-pressed')]), [['Unified', 'true'], ['Split', 'false']]);
	assert.equal(p.$('.mf-diff-split'), null);
	buttons()[1].click();
	await p.settle();
	assert.ok(p.$('.mf-diff-split'));
	assert.equal(buttons()[1].getAttribute('aria-pressed'), 'true');
	// The changed line: removed on the left, added on the right, one row.
	const rows = p.$$('.mf-diff-split tr').map((tr) => [...tr.children].map((td) => td.textContent).join('|'));
	assert.ok(rows.includes('15|−|if (/^From:.*@air\\.com/)|15|+|if (/^From:.*@rail\\.com/)'), rows.join('\n'));
	assert.ok(rows.includes('13||# Travel|13||# Travel'), 'unchanged lines on both sides');
	assert.equal(p.window.localStorage.getItem('mailfilter.diffLayout'), 'split');
	// Still split for another version.
	p.$$('.mf-history-item')[1].click();
	await p.settle();
	assert.ok(p.$('.mf-diff-split'));
	const added = p.$$('.mf-diff-split tr').filter((tr) => tr.children[2].classList.contains('mf-diff-empty'));
	assert.equal(added.length, 5, 'added lines have nothing on the left');
	// And back.
	buttons()[0].click();
	await p.settle();
	assert.equal(p.$('.mf-diff-split'), null);
	assert.equal(p.window.localStorage.getItem('mailfilter.diffLayout'), 'unified');
});
