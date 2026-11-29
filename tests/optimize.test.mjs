// Tests of the rules page's Optimize button: enabled only when there's
// something to do, and applying the tidy-up (js/visual/tidy.js) as an
// unsaved change that Undo reverses. client.js runs against a small
// stand-in for Roundcube's rcmail, with the built editor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const bundle = readFileSync(new URL('../editor.min.js', import.meta.url), 'utf8');
const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');

const rule = (cond, folder) => `if (${cond})\n{\n  to "Maildir/.${folder}"\n}\n`;

function page(text, { withEditor = true } = {}) {
	const dom = new JSDOM('<form id="mailfilter-form"><textarea id="mailfilter-rules"></textarea></form>',
		{ runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	if (withEditor) window.eval(bundle);
	const doc = window.document;
	const textarea = doc.getElementById('mailfilter-rules');
	textarea.value = text;
	const commands = {};
	const handlers = {};
	const messages = [];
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
		gettext: (s) => s,
		set_busy: () => {},
		goto_url: () => {},
	};
	window.eval(client);
	handlers.init();
	const settle = (ms = 0) => new Promise((r) => window.setTimeout(r, ms));
	const q = (s) => doc.querySelector(s);
	return {
		window, doc, textarea, messages, settle, q,
		optimize: () => commands['plugin.mailfilter.optimize'],
		save: () => commands['plugin.mailfilter.save'],
	};
}

test('Optimize combines neighbouring rules, as an unsaved change Undo reverses', async () => {
	const p = page(fixture);
	assert.equal(p.optimize().enabled, true, 'the sample has two neighbouring rules that both discard');
	assert.equal(p.save().enabled, false);
	p.optimize().fn();
	await p.settle();
	const combined = 'if (/^From:.*@spam\\.example/ || hasaddr("leaked@example.com"))\n{\n  exit\n}';
	assert.ok(p.textarea.value.includes(combined));
	assert.ok(!p.textarea.value.includes('if ( hasaddr("leaked@example.com") )'));
	assert.equal(p.save().enabled, true, 'not saved yet');
	assert.deepEqual(p.messages.at(-1), [
		'Optimized: combined 2 neighbouring rules into 1. Not saved yet: check the changes, then Save (Undo puts them back).',
		'confirmation',
	]);
	assert.equal(p.optimize().enabled, false, 'nothing more to do');
	// Undo (in the visual view) puts it back.
	p.q('.mf-undo').click();
	await p.settle();
	assert.equal(p.textarea.value, fixture);
	await p.settle(350); // the check is debounced
	assert.equal(p.optimize().enabled, true);
});

test('Optimize removes rules that can never run', async () => {
	const text = rule('/^From:.*@(.*\\.)?a\\.com/', 'A') + '\n# Next\n\n' + rule('/^From:.*@b\\.a\\.com/', 'B');
	const p = page(text);
	assert.equal(p.optimize().enabled, true);
	p.optimize().fn();
	assert.equal(p.textarea.value, rule('/^From:.*@(.*\\.)?a\\.com/', 'A') + '\n# Next\n');
	assert.match(p.messages.at(-1)[0], /^Optimized: removed 1 rule that could never run\./);
});

test('Optimize is disabled when there is nothing to do', () => {
	const p = page(rule('/^From:.*@a\\.com/', 'A') + '\n' + rule('/^From:.*@b\\.com/', 'B'));
	assert.equal(p.optimize().enabled, false);
	p.optimize().fn();
	assert.deepEqual(p.messages, []);
});

test('Optimize is disabled for rules the visual editor can\'t read, and without the editor', () => {
	assert.equal(page('xfilter "reformail -A x"\n').optimize().enabled, false);
	assert.equal(page(fixture, { withEditor: false }).optimize().enabled, false);
});

test('the editor reports when Optimize becomes available, a moment after edits', async () => {
	const dom = new JSDOM('<form><textarea id="t"></textarea></form>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	window.eval(bundle);
	const textarea = window.document.getElementById('t');
	textarea.value = rule('/^From:.*@a\\.com/', 'A');
	const reports = [];
	const ed = window.MailfilterEditor.attach(textarea, { onOptimizableChange: (can) => reports.push(can) });
	assert.deepEqual(reports, [false], 'once, straight away');
	assert.equal(ed.canOptimize(), false);
	// Type a second rule to the same folder.
	ed.view.dispatch({ changes: { from: ed.view.state.doc.length, insert: '\n' + rule('/^From:.*@b\\.com/', 'A') } });
	assert.deepEqual(reports, [false], 'not on every keystroke');
	await new Promise((r) => window.setTimeout(r, 350));
	assert.deepEqual(reports, [false, true]);
	assert.equal(ed.canOptimize(), true);
	assert.equal(ed.optimize().ok, true);
	assert.equal(textarea.value, 'if (/^From:.*@a\\.com/ || /^From:.*@b\\.com/)\n{\n  to "Maildir/.A"\n}\n');
	assert.deepEqual(reports, [false, true, false]);
});

test('Optimize waits for an open form', async () => {
	const p = page(fixture);
	p.q('.mf-expand-all').click();
	await p.settle();
	[...p.doc.querySelectorAll('.mf-rule-row')].find((r) => r.textContent.includes('wine.example.com')).click();
	await p.settle();
	p.optimize().fn();
	assert.deepEqual(p.messages.at(-1), ['mailfilter.finishfirst', 'warning']);
	assert.equal(p.textarea.value, fixture);
});
