// Tests that the page knows when the rules have unsaved changes: the
// editor's change tracking, and client.js enabling Save and warning before
// leaving. client.js runs against a small stand-in for Roundcube's rcmail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const bundle = readFileSync(new URL('../editor.min.js', import.meta.url), 'utf8');
const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');

function page(text, { env = {}, withEditor = true } = {}) {
	const dom = new JSDOM('<form id="mailfilter-form"><textarea id="mailfilter-rules"></textarea></form>',
		{ runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	if (withEditor) window.eval(bundle);
	const doc = window.document;
	doc.getElementById('mailfilter-rules').value = text;
	const commands = {};
	const handlers = {};
	let submitted = 0;
	doc.getElementById('mailfilter-form').submit = () => { submitted++; };
	window.rcmail = {
		env: { action: 'plugin.mailfilter.rules', ...env },
		gui_objects: { mailfilterform: doc.getElementById('mailfilter-form'), mailfilterrules: doc.getElementById('mailfilter-rules') },
		addEventListener: (name, fn) => { handlers[name] = fn; },
		register_command: (name, fn, enabled) => { commands[name] = { fn, enabled }; },
		enable_command: (name, enabled) => { if (commands[name]) commands[name].enabled = enabled; else commands[name] = { enabled }; },
		display_message: () => {},
		gettext: (s) => s,
		set_busy: () => {},
	};
	window.eval(client);
	handlers.init();
	const save = () => commands['plugin.mailfilter.save'];
	const leaving = () => {
		const e = new window.Event('beforeunload', { cancelable: true });
		window.dispatchEvent(e);
		return e.defaultPrevented;
	};
	return { window, doc, save, leaving, submitted: () => submitted };
}

test('Save starts disabled, and the marker is empty', () => {
	const p = page(fixture);
	assert.equal(p.save().enabled, false);
	assert.equal(p.doc.querySelector('.mailfilter-dirty').textContent, '');
	assert.equal(p.leaving(), false, 'no warning when nothing changed');
});

test('an edit enables Save and shows the marker; undoing it disables Save again', async () => {
	const p = page(fixture);
	// Delete a rule in the visual view.
	const toggle = [...p.doc.querySelectorAll('.mf-section-toggle')].find((b) => b.textContent.includes('News'));
	toggle.click();
	await new Promise((r) => p.window.setTimeout(r, 0));
	const li = [...p.doc.querySelectorAll('li.mf-rule')].find((r) => r.textContent.includes('news.example.com'));
	[...li.querySelectorAll('.mf-tool')].find((b) => b.getAttribute('aria-label') === 'Delete rule').click();
	await new Promise((r) => p.window.setTimeout(r, 0));
	assert.equal(p.save().enabled, true);
	assert.match(p.doc.querySelector('.mailfilter-dirty').textContent, /Unsaved changes/);
	assert.equal(p.leaving(), true, 'warns before leaving');

	p.doc.querySelector('.mf-undo').click();
	await new Promise((r) => p.window.setTimeout(r, 0));
	assert.equal(p.save().enabled, false, 'back to the saved text');
	assert.equal(p.doc.querySelector('.mailfilter-dirty').textContent, '');
	assert.equal(p.leaving(), false);
});

test('saving does not trigger the leave warning', async () => {
	const p = page(fixture, { env: { mailfilter_unsaved: true } });
	assert.equal(p.save().enabled, true);
	p.save().fn();
	assert.equal(p.submitted(), 1);
	assert.equal(p.leaving(), false);
});

test('after a rejected save the shown rules count as unsaved', () => {
	const p = page(fixture, { env: { mailfilter_unsaved: true } });
	assert.equal(p.save().enabled, true);
	assert.match(p.doc.querySelector('.mailfilter-dirty').textContent, /Unsaved changes/);
	assert.equal(p.leaving(), true);
});

test('without the editor, typing in the textarea enables Save', () => {
	const p = page(fixture, { withEditor: false });
	assert.equal(p.save().enabled, false);
	const ta = p.doc.getElementById('mailfilter-rules');
	ta.value = fixture + '\nexit\n';
	ta.dispatchEvent(new p.window.Event('input'));
	assert.equal(p.save().enabled, true);
	ta.value = fixture;
	ta.dispatchEvent(new p.window.Event('input'));
	assert.equal(p.save().enabled, false);
});
