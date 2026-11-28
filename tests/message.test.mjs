// Tests of the "Create rule" dialog in the mail view: the rule logic
// (js/message/rule.js), the dialog (message.min.js, in jsdom), and mail.js
// against a small stand-in for Roundcube's rcmail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { addRule, domainOf, suggestedFolder } from '../js/message/rule.js';

const bundle = readFileSync(new URL('../message.min.js', import.meta.url), 'utf8');
const mailjs = readFileSync(new URL('../mail.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');

const FOLDERS = ['News.Daily', 'Shopping.Shop', 'Junk', 'Caf&AOk-'];

function headers(from = 'News <news@mail.example.com>') {
	const [, name, address] = /^(?:(.*) )?<?([^<>]+)>?$/.exec(from);
	return {
		from: [{ name: name || '', address }],
		to: [{ name: '', address: 'me@example.org' }],
		cc: [], replyTo: [], sender: [], listId: '', subject: 'Hello', subjectDecoded: 'Hello',
	};
}

// Objects made in the jsdom window, compared as plain data.
const plain = (o) => JSON.parse(JSON.stringify(o));

const data = (over = {}) => ({ headers: headers(), folder: '', folders: FOLDERS, rules: fixture, hash: 'h1', ...over });

// --- rule.js -------------------------------------------------------------------

test('domainOf and suggestedFolder', () => {
	assert.equal(domainOf('News@Mail.Example.COM'), 'mail.example.com');
	assert.equal(domainOf('nobody'), '');
	assert.equal(domainOf(undefined), '');
	assert.equal(suggestedFolder(''), null, 'not the inbox');
	assert.equal(suggestedFolder(null), null);
	assert.equal(suggestedFolder('Shopping.Shop'), 'Shopping.Shop');
});

test('addRule appends the rule and keeps the rest of the file exactly', () => {
	const out = addRule(fixture, { op: 'and', tests: [{ type: 'header', header: 'From', match: 'domain', value: 'example.com', negate: false }] },
		{ type: 'folder', folder: 'Shopping.Shop' });
	assert.equal(out, fixture.replace(/\n$/, '') + '\n\nif (/^From:.*@example\\.com/)\n{\n  to "Maildir/.Shopping.Shop"\n}\n');
});

test('addRule to an empty file', () => {
	const out = addRule('', { op: 'and', tests: [{ type: 'header', header: 'From', match: 'domain', value: 'a.com', negate: false }] },
		{ type: 'folder', folder: 'A' });
	assert.equal(out, 'if (/^From:.*@a\\.com/)\n{\n  to "Maildir/.A"\n}\n');
});

test('addRule refuses rules the visual editor cannot read', () => {
	assert.throws(() => addRule('xfilter "reformail -A x"\n', { op: 'and', tests: [] }, { type: 'discard' }));
});

// --- The dialog (message.min.js) ------------------------------------------------

function dialog() {
	const dom = new JSDOM('<div id="d"></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.eval(bundle);
	const calls = { save: [], create: [], reload: 0, done: 0, can: [] };
	const host = {
		rulesUrl: '/rules',
		saveResult: () => Promise.resolve({ hash: 'h2' }),
		save(text, hash) { calls.save.push({ text, hash }); return host.saveResult(); },
		reload() { calls.reload++; return Promise.resolve(host.reloadData); },
		createFolder(name) {
			calls.create.push(name);
			window.MailfilterMessage.setFolders([...FOLDERS, name]);
			return Promise.resolve();
		},
		setCanSubmit(b) { calls.can.push(b); },
		done() { calls.done++; },
	};
	const el = window.document.getElementById('d');
	const view = window.MailfilterMessage.open(el, host);
	const $ = (s) => el.querySelector(s);
	const settle = () => new Promise((r) => window.setTimeout(r, 25)); // a frame: Preact runs effects after one
	const type = (input, value) => {
		input.value = value;
		input.dispatchEvent(new window.Event('input', { bubbles: true }));
	};
	return { window, el, view, host, calls, $, settle, type, canSubmit: () => calls.can[calls.can.length - 1] };
}

test('dialog: loading, then the fields filled from the message', async () => {
	const d = dialog();
	await d.settle();
	assert.match(d.el.textContent, /Loading/);
	assert.equal(d.canSubmit(), false);
	d.view.load(data({ folder: 'Shopping.Shop' }));
	await d.settle();
	assert.equal(d.$('#mf-dialog-domain').value, 'mail.example.com');
	assert.equal(d.$('#mf-dialog-folder').value, 'Shopping/Shop');
	assert.equal(d.canSubmit(), true);
	const options = [...d.el.querySelectorAll('#mf-dialog-folders option')].map((o) => o.value);
	assert.ok(options.includes('Café'), 'folder suggestions are decoded');
});

test('dialog: a message in the inbox suggests no folder, and needs one', async () => {
	const d = dialog();
	d.view.load(data());
	await d.settle();
	assert.equal(d.$('#mf-dialog-folder').value, '');
	assert.equal(d.canSubmit(), false);
	await d.view.submit();
	await d.settle();
	assert.equal(d.calls.save.length, 0);
	assert.match(d.el.textContent, /Enter a folder/);
});

test('dialog: Add rule saves the rules with the new rule, against the hash read', async () => {
	const d = dialog();
	d.view.load(data());
	await d.settle();
	d.type(d.$('#mf-dialog-domain'), ' Example.com ');
	d.type(d.$('#mf-dialog-folder'), 'News/Daily');
	await d.settle();
	await d.view.submit();
	await d.settle();
	assert.equal(d.calls.save.length, 1);
	assert.equal(d.calls.save[0].hash, 'h1');
	assert.ok(d.calls.save[0].text.startsWith(fixture.replace(/\n$/, '')));
	assert.ok(d.calls.save[0].text.endsWith('\n\nif (/^From:.*@Example\\.com/)\n{\n  to "Maildir/.News.Daily"\n}\n'));
	assert.equal(d.calls.create.length, 0, 'the folder exists');
	assert.equal(d.calls.done, 1);
});

test('dialog: a folder that does not exist is created before saving', async () => {
	const d = dialog();
	d.view.load(data());
	await d.settle();
	d.type(d.$('#mf-dialog-folder'), 'Hobbies/Café');
	await d.settle();
	assert.match(d.el.textContent, /no folder “Hobbies\/Café” yet/);
	await d.view.submit();
	await d.settle();
	assert.deepEqual(d.calls.create, ['Hobbies.Caf&AOk-']);
	assert.match(d.calls.save[0].text, /to "Maildir\/\.Hobbies\.Caf&AOk-"\n\}\n$/);
});

test('dialog: invalid input is reported and nothing is saved', async () => {
	const d = dialog();
	d.view.load(data({ folder: 'Junk' }));
	await d.settle();
	d.type(d.$('#mf-dialog-domain'), 'not a domain');
	await d.settle();
	assert.equal(d.canSubmit(), false);
	await d.view.submit();
	await d.settle();
	assert.match(d.el.textContent, /Enter a domain/);
	assert.equal(d.$('#mf-dialog-domain').getAttribute('aria-invalid'), 'true');
	assert.equal(d.calls.save.length, 0);
});

test('dialog: if the rules changed, they are reloaded and the input kept', async () => {
	const d = dialog();
	d.view.load(data({ folder: 'Junk' }));
	await d.settle();
	d.type(d.$('#mf-dialog-domain'), 'spam.example');
	const e = new d.window.Error('Your rules were changed somewhere else.');
	e.conflict = true;
	d.host.saveResult = () => Promise.reject(e);
	d.host.reloadData = data({ folder: 'Junk', rules: '# Fresh\n', hash: 'h9' });
	await d.view.submit();
	await d.settle();
	assert.equal(d.calls.reload, 1);
	assert.equal(d.calls.done, 0);
	assert.match(d.el.textContent, /changed somewhere else/);
	assert.equal(d.$('#mf-dialog-domain').value, 'spam.example');

	d.host.saveResult = () => Promise.resolve({ hash: 'h10' });
	await d.view.submit();
	await d.settle();
	assert.equal(d.calls.save[1].hash, 'h9');
	assert.equal(d.calls.save[1].text, '# Fresh\n\nif (/^From:.*@spam\\.example/)\n{\n  to "Maildir/.Junk"\n}\n');
	assert.equal(d.calls.done, 1);
});

test('dialog: other save errors are shown', async () => {
	const d = dialog();
	d.view.load(data({ folder: 'Junk' }));
	await d.settle();
	d.host.saveResult = () => Promise.reject(new d.window.Error('Not saved: maildrop rejected the rules.'));
	await d.view.submit();
	await d.settle();
	assert.match(d.$('.mf-dialog-error').textContent, /maildrop rejected/);
	assert.equal(d.calls.done, 0);
	assert.equal(d.canSubmit(), true, 'can try again');
});

test('dialog: rules it cannot read point to the rules page', async () => {
	const d = dialog();
	d.view.load(data({ rules: 'xfilter "reformail -A x"\n' }));
	await d.settle();
	assert.match(d.el.textContent, /can't read your rules/);
	assert.equal(d.$('a').getAttribute('href'), '/rules');
	assert.equal(d.canSubmit(), false);
});

test('dialog: a load error is shown', async () => {
	const d = dialog();
	d.view.fail('Could not read this message.');
	await d.settle();
	assert.match(d.$('[role=alert]').textContent, /Could not read this message/);
});

// --- mail.js ---------------------------------------------------------------------

// A stand-in for rcmail and the jQuery UI dialog it opens.
function mail(env = {}) {
	const dom = new JSDOM('<body></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.eval(bundle);
	const commands = {};
	const handlers = {};
	const listHandlers = {};
	const requests = [];
	let selection = null;
	let dialog = null;
	const on = (map) => (name, fn) => { (map[name] = map[name] || []).push(fn); };
	const fire = (name, args) => (handlers[name] || []).forEach((fn) => fn(args));
	window.rcmail = {
		env: { task: 'mail', action: '', mailbox: 'INBOX', mailfilter_rules_url: '/rules', ...env },
		addEventListener: on(handlers),
		register_command: (name, fn, enabled) => { commands[name] = { fn, enabled }; },
		enable_command: (name, enabled) => { commands[name].enabled = enabled; },
		gettext: (s) => s,
		set_busy: () => 1,
		message_list: env.action === 'show' ? null : {
			get_single_selection: () => selection,
			addEventListener: on(listHandlers),
		},
		get_message_mailbox: () => 'Lists',
		http_get: (action, params) => { requests.push({ action, params, method: 'GET' }); },
		http_post: (action, params) => { requests.push({ action, params, method: 'POST' }); },
		show_popup_dialog: (body, title, buttons, options) => {
			window.document.body.appendChild(body);
			const add = window.document.createElement('button');
			add.className = buttons[0]['class'];
			add.disabled = buttons[0].disabled;
			dialog = {
				body, title, buttons, options, add, closed: false,
				dialog: (cmd) => { if (cmd === 'close') { dialog.closed = true; options.close(); } },
				parent: () => ({ find: (sel) => ({ prop: (k, v) => { if (sel === '.mf-dialog-add') add[k] = v; } }) }),
				remove: () => body.remove(),
			};
			return dialog;
		},
	};
	window.eval(mailjs);
	fire('init');
	const settle = () => new Promise((r) => window.setTimeout(r, 25)); // a frame: Preact runs effects after one
	const cmd = () => commands['plugin.mailfilter.createrule'];
	return {
		window, cmd, requests, fire, settle,
		dialog: () => dialog,
		select: (uid) => { selection = uid; (listHandlers.select || []).forEach((fn) => fn()); },
	};
}

test('mail.js: the button is enabled with one message selected', () => {
	const m = mail();
	assert.equal(m.cmd().enabled, false);
	m.select('42');
	assert.equal(m.cmd().enabled, true);
	m.select(null);
	assert.equal(m.cmd().enabled, false);
});

test('mail.js: in the message view, the button is for that message', async () => {
	const m = mail({ action: 'show', uid: '7', mailbox: 'Work' });
	assert.equal(m.cmd().enabled, true);
	m.cmd().fn();
	assert.deepEqual(plain(m.requests[0]), { action: 'plugin.mailfilter.message', params: { _uid: '7', _mbox: 'Work' }, method: 'GET' });
});

test('mail.js: open, load, add a rule, close', async () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	assert.equal(m.dialog().title, 'mailfilter.createrule');
	assert.deepEqual(plain(m.requests[0].params), { _uid: '42', _mbox: 'Lists' });
	assert.equal(m.dialog().add.disabled, true);

	m.fire('plugin.mailfilter_message', data({ folder: 'Shopping.Shop' }));
	await m.settle();
	await m.settle();
	assert.equal(m.dialog().add.disabled, false);
	m.dialog().buttons[0].click();
	await m.settle();
	assert.equal(m.requests[1].action, 'plugin.mailfilter.addrule');
	assert.equal(m.requests[1].method, 'POST');
	assert.equal(m.requests[1].params._hash, 'h1');
	assert.match(m.requests[1].params._rules, /to "Maildir\/\.Shopping\.Shop"\n\}\n$/);

	m.fire('plugin.mailfilter_saved', { hash: 'h2' });
	await m.settle();
	assert.equal(m.dialog().closed, true);
	assert.equal(m.dialog().body.isConnected, false);
});

test('mail.js: a missing folder is created through the server first', async () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	m.fire('plugin.mailfilter_message', data());
	await m.settle();
	const input = m.dialog().body.querySelector('#mf-dialog-folder');
	input.value = 'Brand New';
	input.dispatchEvent(new m.window.Event('input', { bubbles: true }));
	await m.settle();
	m.dialog().buttons[0].click();
	await m.settle();
	assert.deepEqual(plain(m.requests[1]), { action: 'plugin.mailfilter.createfolder', params: { _folder: 'Brand New' }, method: 'POST' });
	m.fire('plugin.mailfilter_folders', { folders: [...FOLDERS, 'Brand New'] });
	await m.settle();
	await m.settle();
	assert.equal(m.requests[2].action, 'plugin.mailfilter.addrule');
});

test('mail.js: a conflict reloads the rules', async () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	m.fire('plugin.mailfilter_message', data({ folder: 'Junk' }));
	await m.settle();
	m.dialog().buttons[0].click();
	await m.settle();
	m.fire('plugin.mailfilter_save_error', { conflict: true, message: 'Your rules were changed somewhere else.' });
	await m.settle();
	assert.equal(m.requests[2].action, 'plugin.mailfilter.message', 'asked for the rules again');
	m.fire('plugin.mailfilter_message', data({ folder: 'Junk', hash: 'h5' }));
	await m.settle();
	await m.settle();
	assert.match(m.dialog().body.textContent, /changed somewhere else/);
	assert.equal(m.dialog().closed, false);
});

test('mail.js: an error loading the message is shown in the dialog', async () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	m.fire('plugin.mailfilter_message_error', { message: 'Could not read this message.' });
	await m.settle();
	await m.settle();
	assert.match(m.dialog().body.textContent, /Could not read this message/);
});

test('mail.js: only one dialog at a time', () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	m.cmd().fn();
	assert.equal(m.requests.length, 1);
});
