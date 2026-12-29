// Tests of "Run rules": which headers the rules need, what the rules do
// with each message (js/message/scan.js), the dialog (message.min.js, in
// jsdom), and mail.js's Run rules command against a stand-in for rcmail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { readVisual } from '../js/visual/model.js';
import { neededHeaders, outcome, addToGroups, sortedGroups, batches, groupKey } from '../js/message/scan.js';

const bundle = readFileSync(new URL('../message.min.js', import.meta.url), 'utf8');
const mailjs = readFileSync(new URL('../mail.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');
const doc = () => readVisual(fixture).doc;
const plain = (o) => JSON.parse(JSON.stringify(o));

// A message as scanheaders_action() sends it.
function message(uid, from, { subject = 'Hello', to = 'me@example.org', listId = '' } = {}) {
	return {
		uid: String(uid),
		lines: [['From', from], ['To', to], ['Subject', subject], ...(listId ? [['List-Id', listId]] : [])],
		hasaddr: [to.toLowerCase()],
		from, subject, date: 'Mon, 3 Nov 2025 10:00:00 +0000',
	};
}

// --- scan.js -----------------------------------------------------------------------

test('neededHeaders', () => {
	assert.equal(neededHeaders(doc()), null, 'the fixture has a pattern that could look at any header');
	const d = readVisual('if (/^From:.*@a\\.com/ || hasaddr("x@y.com"))\n{\n  if (/^Subject:.*x/ && /^X-Spam: yes/)\n  {\n    exit\n  }\n}\n').doc;
	assert.deepEqual(neededHeaders(d), ['from', 'subject', 'x-spam']);
	assert.deepEqual(neededHeaders(readVisual('').doc), []);
});

test('outcome: move, here, none, forward, discard, unknown', () => {
	const d = doc();
	assert.deepEqual(outcome(d, message(1, 'deals@shop.example.com'), ''), { kind: 'move', folder: 'Shopping.Shop' });
	assert.deepEqual(outcome(d, message(1, 'deals@shop.example.com'), 'Shopping.Shop'), { kind: 'here' });
	assert.deepEqual(outcome(d, message(1, 'deals@shop.example.com'), 'shopping.shop'), { kind: 'here' }, 'any case');
	assert.deepEqual(outcome(d, message(1, 'nobody@else.example'), 'Shopping.Shop'), { kind: 'none' });
	assert.deepEqual(outcome(d, message(1, 'me@example.com'), 'Junk'), { kind: 'move', folder: '' }, 'a rule that delivers to the inbox');
	assert.deepEqual(outcome(d, message(1, 'me@example.com'), ''), { kind: 'here' });
	assert.deepEqual(outcome(d, message(1, 'a@work.example.com'), ''), { kind: 'forward' });
	assert.deepEqual(outcome(d, message(1, 'x@spam.example'), ''), { kind: 'discard' });
	const body = readVisual('if (/unsubscribe/:b)\n{\n  exit\n}\n\nif (/^From:.*@a\\.com/)\n{\n  to "Maildir/.A"\n}\n').doc;
	assert.deepEqual(outcome(body, message(1, 'x@a.com'), ''), { kind: 'unknown' });
	assert.deepEqual(outcome(d, message(1, 'deals@shop.example.com'), null), { kind: 'move', folder: 'Shopping.Shop' }, 'folder unknown');
});

test('addToGroups and sortedGroups', () => {
	const groups = new Map();
	addToGroups(groups, doc(), [
		message(1, 'a@shop.example.com'), message(2, 'nobody@else.example'), message(3, 'b@shop.example.com'),
		message(4, 'x@spam.example'), message(5, 'c@wine.example.com'),
	], '');
	addToGroups(groups, doc(), [message(6, 'me@example.com'), message(7, 'a@work.example.com')], '');
	const sorted = sortedGroups(groups);
	assert.deepEqual(sorted.map((g) => [groupKey(g.outcome), g.messages.map((m) => m.uid)]), [
		['move:Shopping.Shop', ['1', '3']],
		['move:Shopping.Wine', ['5']],
		['here', ['6']],
		['none', ['2']],
		['forward', ['7']],
		['discard', ['4']],
	]);
	assert.deepEqual(Object.keys(sorted[0].messages[0]), ['uid', 'from', 'subject', 'date'], 'only what is shown is kept');
});

test('batches', () => {
	assert.deepEqual(batches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
	assert.deepEqual(batches([], 2), []);
});

// --- The dialog (message.min.js) ------------------------------------------------

// Messages 1..n: every third from shop.example.com, every fifth from
// wine.example.com, the rest from nowhere in particular.
function mailbox(n) {
	const all = new Map();
	for (let i = 1; i <= n; i++) {
		const from = i % 3 === 0 ? `s${i}@shop.example.com` : i % 5 === 0 ? `w${i}@wine.example.com` : `p${i}@else.example`;
		all.set(String(i), message(i, from, { subject: `Message ${i}` }));
	}
	return all;
}

function run({ n = 450, selection = [], rules = fixture, folder = '', scanError = null } = {}) {
	const dom = new JSDOM('<div id="d"></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.eval(bundle);
	const all = mailbox(n);
	const calls = { scan: 0, headers: [], moves: [], created: [], refresh: 0, submit: [] };
	let hold = null; // when set, header requests wait for release()
	const host = {
		selection,
		mboxName: 'INBOX',
		rulesUrl: '/rules',
		scanResult: () => (scanError ? Promise.reject(new window.Error(scanError))
			: Promise.resolve({ uids: [...all.keys()].map(Number), folder, folders: ['Shopping.Shop', 'Shopping.Wine'], rules })),
		scan() { calls.scan++; return host.scanResult(); },
		headersResult: (uids) => Promise.resolve({ messages: uids.map((u) => all.get(u)).filter(Boolean) }),
		headers(uids, fields) {
			calls.headers.push({ uids: [...uids], fields });
			const go = () => host.headersResult(uids);
			if (hold) return new Promise((r) => hold.push(() => r(go())));
			return go();
		},
		moveResult: () => Promise.resolve({ count: 1 }),
		move(uids, folder) {
			calls.moves.push({ uids: [...uids], folder });
			const go = () => host.moveResult(uids, folder);
			if (hold) return new Promise((r, j) => hold.push(() => go().then(r, j)));
			return go();
		},
		createFolder(name) {
			calls.created.push(name);
			window.MailfilterMessage.setFolders(['Shopping.Shop', 'Shopping.Wine', name]);
			return Promise.resolve();
		},
		refresh() { calls.refresh++; },
		setSubmit(b) { calls.submit.push({ ...b }); },
	};
	const el = window.document.getElementById('d');
	const view = window.MailfilterRun.open(el, host);
	const $ = (s) => el.querySelector(s);
	const $$ = (s) => [...el.querySelectorAll(s)];
	const settle = () => new Promise((r) => window.setTimeout(r, 25));
	const rows = () => $$('.mf-run-group').map((r) => [r.querySelector('.mf-run-what').textContent, r.querySelector('.mf-run-count').textContent]);
	return {
		window, el, view, host, calls, $, $$, settle, rows,
		submit: () => calls.submit[calls.submit.length - 1],
		holdRequests: () => { hold = []; },
		release: () => { const h = hold; hold = []; h.forEach((f) => f()); },
	};
}

test('dialog: checks the whole folder in batches and groups the results', async () => {
	const r = run();
	await r.settle();
	await r.settle();
	assert.equal(r.calls.scan, 1);
	assert.deepEqual(r.calls.headers.map((h) => h.uids.length), [200, 200, 50]);
	assert.equal(r.calls.headers[0].fields, null, 'the fixture needs all headers');
	assert.equal(r.$('.mf-run-progress').textContent, 'Checked 450 messages in Inbox. Your rules would move 210 of them.');
	assert.deepEqual(r.rows(), [
		['Move to Shopping › Shop', '150'],
		['Move to Shopping › Wine', '60'],
		['No rule moves them: they stay in Inbox', '240'],
	]);
	assert.equal(r.$('.mf-run-scope'), null, 'no choice without a selection');
});

test('dialog: progress while checking, and Stop', async () => {
	const r = run();
	r.holdRequests();
	await r.settle();
	assert.match(r.$('.mf-run-progress').textContent, /Checked 0 of 450 messages…/);
	r.release();
	await r.settle();
	assert.match(r.$('.mf-run-progress').textContent, /Checked 200 of 450 messages…/);
	assert.equal(r.$('.mf-run-progress progress').value, 200);
	assert.deepEqual(r.rows()[0], ['Move to Shopping › Shop', '66']);
	r.$('.mf-run-stop').click();
	await r.settle();
	r.release();
	await r.settle();
	assert.equal(r.$('.mf-run-progress').textContent, 'Stopped after checking 200 of 450 messages.');
	assert.equal(r.calls.headers.length, 2, 'the batch in flight is ignored, and no more are asked for');
	assert.deepEqual(r.rows()[0], ['Move to Shopping › Shop', '66']);
});

test('dialog: the selection, or the whole folder', async () => {
	const r = run({ selection: [3, 4, 5, 6] });
	await r.settle();
	await r.settle();
	assert.deepEqual(plain(r.calls.headers.map((h) => h.uids)), [['3', '4', '5', '6']]);
	const radios = r.$$('.mf-run-scope input');
	assert.match(r.$('.mf-run-scope').textContent, /the 4 selected messages.*all 450 messages in Inbox/);
	assert.equal(radios[0].checked, true);
	assert.equal(r.$('.mf-run-progress').textContent, 'Checked 4 messages in the selection. Your rules would move 3 of them.');
	radios[1].click();
	await r.settle();
	await r.settle();
	assert.equal(r.$('.mf-run-progress').textContent, 'Checked 450 messages in Inbox. Your rules would move 210 of them.');
	// One selected message: just the folder.
	const s = run({ selection: [3] });
	await s.settle();
	assert.equal(s.$('.mf-run-scope'), null);
});

test('dialog: show the messages in a group', async () => {
	const r = run({ n: 200 });
	await r.settle();
	await r.settle();
	const toggle = r.$('.mf-run-group .mf-run-toggle');
	assert.equal(toggle.textContent, 'Show');
	toggle.click();
	await r.settle();
	const items = r.$$('.mf-run-list li');
	assert.equal(items.length, 51, '50, then "and N more"');
	assert.equal(items[0].querySelector('.mf-run-from').textContent, 's3@shop.example.com');
	assert.equal(items[0].querySelector('.mf-run-subject').textContent, 'Message 3');
	assert.notEqual(items[0].querySelector('.mf-run-date').textContent, '', 'a date');
	assert.equal(items[50].textContent, 'and 16 more');
	assert.equal(toggle.getAttribute('aria-expanded'), 'true');
});

test('dialog: only the headers the rules use are asked for', async () => {
	const rules = 'if (/^From:.*@shop\\.example\\.com/)\n{\n  to "Maildir/.Shopping.Shop"\n}\n\nif (/^List-Id:.*x/)\n{\n  exit\n}\n';
	const r = run({ n: 10, rules });
	await r.settle();
	assert.deepEqual(plain(r.calls.headers[0].fields), ['from', 'list-id']);
});

test('dialog: a rule into a folder that does not exist, and the folder the messages are in', async () => {
	const rules = 'if (/^From:.*@shop\\.example\\.com/)\n{\n  to "Maildir/.Gone"\n}\n\nif (/^From:.*@wine\\.example\\.com/)\n{\n  to "Maildir/.Shopping.Wine"\n}\n';
	const r = run({ n: 15, rules, folder: 'Shopping.Wine' });
	await r.settle();
	await r.settle();
	assert.deepEqual(r.rows(), [
		["Move to Gone (this folder doesn't exist)", '5'],
		['Already in Shopping › Wine, where the rules put them', '2'],
		['No rule moves them: they stay in Shopping › Wine', '8'],
	]);
});

test('dialog: rules it cannot read, and errors', async () => {
	const r = run({ rules: 'xfilter "reformail -A x"\n' });
	await r.settle();
	assert.match(r.$('.mf-dialog-unsupported').textContent, /can't be run here/);
	assert.equal(r.$('a').getAttribute('href'), '/rules');
	assert.equal(r.calls.headers.length, 0);

	const e = run({ scanError: 'Could not read your mail filter rules.' });
	await e.settle();
	assert.match(e.$('[role=alert]').textContent, /Could not read your mail filter rules/);

	const f = run();
	f.host.headersResult = () => Promise.reject(new f.window.Error('Could not look for other messages like this one.'));
	await f.settle();
	await f.settle();
	assert.match(f.$('.mf-run-progress').textContent, /Could not look for other messages/);
});

test('dialog: an empty folder', async () => {
	const r = run({ n: 0 });
	await r.settle();
	assert.equal(r.$('.mf-run-progress').textContent, 'Checked 0 messages in Inbox. Your rules would move none of them.');
	assert.equal(r.calls.headers.length, 0);
});

// --- Moving -----------------------------------------------------------------------------

test('moving: the ticked groups, in batches, then refresh', async () => {
	const r = run({ n: 1500 });
	await r.settle();
	await r.settle();
	await r.settle();
	assert.deepEqual(r.rows().slice(0, 2), [['Move to Shopping › Shop', '500'], ['Move to Shopping › Wine', '200']]);
	assert.deepEqual(r.submit(), { enabled: true, text: 'Move 700 messages' });
	// Untick Wine.
	r.$$('.mf-run-tick input')[1].click();
	await r.settle();
	assert.deepEqual(r.submit(), { enabled: true, text: 'Move 500 messages' });
	assert.equal(r.$$('.mf-run-none .mf-run-tick').length, 0, 'only moves can be ticked');
	await r.view.submit();
	await r.settle();
	assert.deepEqual(r.calls.moves.map((m) => [m.folder, m.uids.length]), [['Shopping.Shop', 500]]);
	assert.equal(r.$('.mf-run-moving').textContent, 'Moved 500 messages.');
	assert.equal(r.calls.refresh, 1);
	assert.deepEqual(r.rows()[0], ['Move to Shopping › Wine', '200'], 'what was moved is no longer listed');
	assert.deepEqual(r.submit(), { enabled: false, text: 'Move' }, 'Wine is still unticked');
	assert.equal(r.calls.created.length, 0);
});

test('moving: more than one batch, progress and Stop', async () => {
	const r = run({ n: 4500 });
	for (let i = 0; i < 8; i++) await r.settle();
	assert.deepEqual(r.rows()[0], ['Move to Shopping › Shop', '1,500']);
	r.$$('.mf-run-tick input')[1].click(); // just Shop: 1,500 in three batches
	await r.settle();
	r.holdRequests();
	r.view.submit();
	await r.settle();
	assert.match(r.$('.mf-run-moving').textContent, /Moved 0 of 1,500 messages…Stop/);
	assert.equal(r.submit().enabled, false, 'not while moving');
	assert.equal(r.$$('.mf-run-tick input')[0].disabled, true);
	r.release();
	await r.settle();
	assert.match(r.$('.mf-run-moving').textContent, /Moved 500 of 1,500 messages…/);
	// The second batch has been sent: Stop takes effect before the third.
	r.$('.mf-run-moving .mf-run-stop').click();
	r.release();
	await r.settle();
	assert.equal(r.$('.mf-run-moving').textContent, 'Stopped after moving 1,000 of 1,500 messages. The rest are still listed below.');
	assert.equal(r.calls.moves.length, 2);
	assert.deepEqual(r.rows().find(([what]) => what === 'Move to Shopping › Shop'), ['Move to Shopping › Shop', '500']);
	assert.equal(r.calls.refresh, 1);
	assert.deepEqual(r.submit(), { enabled: true, text: 'Move 500 messages' }, 'the rest can be moved');
});

test('moving: a failure partway keeps the rest', async () => {
	const r = run({ n: 3000 });
	for (let i = 0; i < 5; i++) await r.settle();
	let n = 0;
	r.host.moveResult = () => (n++ ? Promise.reject(new r.window.Error('The messages could not be moved.')) : Promise.resolve({}));
	await r.view.submit();
	await r.settle();
	assert.equal(r.$('.mf-run-moving').textContent,
		'Moved 500 of 1,400 messages, then: The messages could not be moved. The rest are still listed below.');
	assert.deepEqual(r.rows().slice(0, 2), [['Move to Shopping › Shop', '500'], ['Move to Shopping › Wine', '400']]);
	assert.equal(r.calls.refresh, 1);

	const f = run({ n: 30 });
	await f.settle();
	await f.settle();
	f.host.moveResult = () => Promise.reject(new f.window.Error('The messages could not be moved.'));
	await f.view.submit();
	await f.settle();
	assert.equal(f.$('.mf-run-moving').textContent, 'The messages could not be moved.');
	assert.equal(f.calls.refresh, 0, 'nothing moved, nothing to refresh');
});

test('moving: a folder that does not exist is created first', async () => {
	const rules = 'if (/^From:.*@shop\\.example\\.com/)\n{\n  to "Maildir/.Brand New"\n}\n';
	const r = run({ n: 9, rules });
	await r.settle();
	await r.settle();
	await r.view.submit();
	await r.settle();
	assert.deepEqual(r.calls.created, ['Brand New']);
	assert.deepEqual(r.calls.moves.map((m) => m.folder), ['Brand New']);
	assert.equal(r.$('.mf-run-moving').textContent, 'Moved 3 messages.');
});

test('moving: not before the check has finished or been stopped', async () => {
	const r = run();
	r.holdRequests();
	await r.settle();
	r.release();
	await r.settle();
	assert.equal(r.submit().enabled, false, 'still checking');
	await r.view.submit();
	assert.equal(r.calls.moves.length, 0);
	r.$('.mf-run-stop').click();
	await r.settle();
	assert.deepEqual(r.submit(), { enabled: true, text: 'Move 93 messages' }, 'what was found so far');
});

// --- mail.js -------------------------------------------------------------------------

function mail(env = {}) {
	const dom = new JSDOM('<body></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.eval(bundle);
	const commands = {};
	const handlers = {};
	const requests = [];
	let selection = [];
	let busy = 0;
	let dialog = null;
	const fire = (name, args) => (handlers[name] || []).forEach((fn) => fn(args));
	window.rcmail = {
		env: { task: 'mail', action: '', mailbox: 'INBOX', mailfilter_rules_url: '/rules', ...env },
		addEventListener: (name, fn) => { (handlers[name] = handlers[name] || []).push(fn); },
		register_command: (name, fn, enabled) => { commands[name] = { fn, enabled }; },
		enable_command: (name, enabled) => { commands[name].enabled = enabled; },
		gettext: (s) => s,
		set_busy: () => { busy++; return 1; },
		message_list: { get_single_selection: () => null, get_selection: () => selection, addEventListener: () => {} },
		get_message_mailbox: () => 'INBOX',
		http_get: (action, params) => { requests.push({ action, params, method: 'GET' }); },
		http_post: (action, params) => { requests.push({ action, params, method: 'POST' }); },
		show_popup_dialog: (body, title, buttons, options) => {
			window.document.body.appendChild(body);
			dialog = {
				body, title, buttons, options, closed: false,
				dialog: (cmd) => { if (cmd === 'close') { dialog.closed = true; options.close(); } },
				// The Move button, as a jQuery UI button widget: its state is
				// in the widget's options, not only the disabled property.
				move: { disabled: !!buttons[0].disabled, label: buttons[0].text, prop: !!buttons[0].disabled },
				parent: () => ({
					find: () => ({
						prop: (k, v) => { if (k === 'disabled') dialog.move.prop = v; },
						text: (t) => { dialog.move.text = t; },
						// jQuery UI keeps the widget's instance in the element's data.
						data: (key) => (key === 'ui-button'
							? { option: (k, v) => { dialog.move[k] = v; } } : undefined),
					}),
				}),
				remove: () => body.remove(),
			};
			return dialog;
		},
	};
	window.eval(mailjs);
	fire('init');
	const settle = () => new Promise((r) => window.setTimeout(r, 25));
	return {
		window, requests, fire, settle,
		cmd: () => commands['plugin.mailfilter.runrules'],
		dialog: () => dialog,
		busy: () => busy,
		select: (uids) => { selection = uids; },
	};
}

test('mail.js: Run rules is enabled with a folder listed, not for a search across folders', () => {
	assert.equal(mail().cmd().enabled, true);
	assert.equal(mail({ multifolder_listing: true }).cmd().enabled, false);
});

test('mail.js: Run rules scans the folder, quietly, in batches', async () => {
	const m = mail({ mailbox: 'Lists' });
	m.select(['3', '4']);
	m.cmd().fn();
	assert.equal(m.dialog().title, 'mailfilter.runrules');
	assert.deepEqual(plain(m.dialog().buttons.map((b) => b.text)), ['mailfilter.move', 'close']);
	assert.equal(m.dialog().buttons[0].disabled, true);
	assert.deepEqual(plain(m.requests[0]), { action: 'plugin.mailfilter.scan', params: { _mbox: 'Lists' }, method: 'GET' });
	m.fire('plugin.mailfilter_scan', { uids: [1, 2, 3, 4], folder: 'Lists', folders: ['A', 'Lists'], rules: 'if (/^From:.*@a\\.com/)\n{\n  to "Maildir/.A"\n}\n' });
	await m.settle();
	const busyBefore = m.busy();
	const req = m.requests[1];
	assert.deepEqual(plain(req), {
		action: 'plugin.mailfilter.scanheaders', method: 'POST',
		params: { _mbox: 'Lists', _uids: '3,4', _fields: '["from"]' },
	}, 'the selection first');
	assert.equal(m.busy(), busyBefore, 'no busy message for each batch');
	m.fire('plugin.mailfilter_scanheaders', { messages: [message(3, 'x@a.com'), message(4, 'y@b.com')] });
	await m.settle();
	assert.match(m.dialog().body.textContent, /Your rules would move 1 of them/);
	// The button widget itself is enabled and relabelled (not just its
	// disabled property, which leaves it looking greyed out).
	assert.equal(m.dialog().move.disabled, false);
	assert.equal(m.dialog().move.label, 'Move 1 message');
	m.dialog().buttons[0].click();
	await m.settle();
	assert.deepEqual(plain(m.requests.at(-1)), {
		action: 'plugin.mailfilter.move', method: 'POST',
		params: { _mbox: 'Lists', _uids: '3', _folder: 'A', _quiet: 1 },
	});
	m.dialog().buttons[1].click();
	assert.equal(m.dialog().closed, true);
	assert.equal(m.dialog().body.isConnected, false);
});
