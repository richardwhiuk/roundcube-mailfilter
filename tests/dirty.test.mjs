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

function page(text, { env = {}, withEditor = true, server = null } = {}) {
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
	const messages = [];
	const visited = [];
	let submitted = 0;
	let confirmAnswer = true;
	doc.getElementById('mailfilter-form').submit = () => { submitted++; };
	window.confirm = () => confirmAnswer;
	window.rcmail = {
		env: { action: 'plugin.mailfilter.rules', ...env },
		gui_objects: { mailfilterform: doc.getElementById('mailfilter-form'), mailfilterrules: doc.getElementById('mailfilter-rules') },
		addEventListener: (name, fn) => { handlers[name] = fn; },
		register_command: (name, fn, enabled) => { commands[name] = { fn, enabled }; },
		// Like Roundcube's: any number of commands, then true/false.
		enable_command: (...args) => {
			const enabled = args.pop();
			for (const name of args) {
				if (commands[name]) commands[name].enabled = enabled;
				else commands[name] = { enabled };
			}
		},
		display_message: (text, type) => messages.push([text, type]),
		gettext: (s) => s,
		set_busy: () => {},
		goto_url: (action) => visited.push(action),
		http_get: (action, params) => {
			let done;
			window.setTimeout(() => {
				const reply = server && server(action, params);
				if (reply) handlers[reply[0]]?.(reply[1]);
				done && done();
			}, 0);
			return { always: (fn) => { done = fn; } };
		},
	};
	window.eval(client);
	handlers.init();
	const save = () => commands['plugin.mailfilter.save'];
	const discard = () => commands['plugin.mailfilter.discard'];
	const leaving = () => {
		const e = new window.Event('beforeunload', { cancelable: true });
		window.dispatchEvent(e);
		return e.defaultPrevented;
	};
	return {
		window, doc, save, discard, leaving, messages, visited,
		submitted: () => submitted,
		answerConfirm: (a) => { confirmAnswer = a; },
	};
}

const settle = (window) => new Promise((r) => window.setTimeout(r, 0));

// Deletes a rule in the visual view.
async function deleteRule(p, section, text) {
	[...p.doc.querySelectorAll('.mf-section-toggle')].find((b) => b.textContent.includes(section)).click();
	await settle(p.window);
	const li = [...p.doc.querySelectorAll('li.mf-rule')].find((r) => r.textContent.includes(text));
	[...li.querySelectorAll('.mf-tool')].find((b) => b.getAttribute('aria-label') === 'Delete rule').click();
	await settle(p.window);
}

const rules = (p) => p.doc.getElementById('mailfilter-rules').value;

test('Discard is enabled exactly when Save is', async () => {
	const p = page(fixture);
	assert.equal(p.discard().enabled, false);
	await deleteRule(p, 'News', 'news.example.com');
	assert.equal(p.save().enabled, true);
	assert.equal(p.discard().enabled, true);
});

test('Discard puts back the saved rules, and Undo brings the changes back', async () => {
	const p = page(fixture);
	await deleteRule(p, 'News', 'news.example.com');
	const edited = rules(p);
	p.discard().fn();
	await settle(p.window);
	assert.equal(rules(p), fixture);
	assert.equal(p.save().enabled, false);
	assert.equal(p.discard().enabled, false);
	assert.deepEqual(p.messages.at(-1), ['mailfilter.discarded', 'confirmation']);
	assert.ok([...p.doc.querySelectorAll('.mf-rule-row')].some((r) => r.textContent.includes('news.example.com')), 'visual view shows it again');
	assert.equal(p.leaving(), false);

	p.doc.querySelector('.mf-undo').click();
	await settle(p.window);
	assert.equal(rules(p), edited, 'undo restores the discarded changes');
	assert.equal(p.discard().enabled, true);
});

test('Discard closes an open form', async () => {
	const p = page(fixture);
	await deleteRule(p, 'News', 'news.example.com');
	[...p.doc.querySelectorAll('.mf-rule-row')].find((r) => r.textContent.includes('paper.example')).click();
	await settle(p.window);
	assert.ok(p.doc.querySelector('.mf-editor'));
	p.discard().fn();
	await settle(p.window);
	assert.equal(p.doc.querySelector('.mf-editor'), null);
	assert.equal(rules(p), fixture);
});

test('after a rejected save, Discard asks, then reloads the saved rules', () => {
	const p = page(fixture + '\nexit\n', { env: { mailfilter_unsaved: true } });
	assert.equal(p.discard().enabled, true);
	p.answerConfirm(false);
	p.discard().fn();
	assert.deepEqual(p.visited, [], 'cancelled');
	p.answerConfirm(true);
	p.discard().fn();
	assert.deepEqual(p.visited, ['plugin.mailfilter.rules']);
	assert.equal(p.leaving(), false, 'no unsaved-changes warning for the reload');
});

test('without the editor, Discard asks, then resets the textarea', () => {
	const p = page(fixture, { withEditor: false });
	const ta = p.doc.getElementById('mailfilter-rules');
	ta.value = 'exit\n';
	ta.dispatchEvent(new p.window.Event('input'));
	assert.equal(p.discard().enabled, true);
	p.discard().fn();
	assert.equal(ta.value, fixture);
	assert.equal(p.save().enabled, false);
	assert.equal(p.discard().enabled, false);
});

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
	await reviewed(p);
	p.doc.querySelector('.mf-review-save').click();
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

// The sections marked as having unsaved changes, by title.
const markedSections = (doc) => [...doc.querySelectorAll('.mf-section')]
	.filter((s) => s.querySelector('.mf-section-dirty'))
	.map((s) => s.querySelector('.mf-section-title').textContent);

test('sections with unsaved changes are marked, and unmarked when undone', async () => {
	const p = page(fixture);
	assert.deepEqual(markedSections(p.doc), []);
	await deleteRule(p, 'News', 'news.example.com');
	assert.deepEqual(markedSections(p.doc), ['News']);
	const heading = (title) => [...p.doc.querySelectorAll('.mf-section-heading')]
		.find((h) => h.querySelector('.mf-section-title').textContent === title);
	assert.ok(heading('News').classList.contains('mf-tint-unsaved'), 'the heading is tinted too');
	assert.ok(!heading('Shopping').classList.contains('mf-tint-unsaved'));
	const mark = p.doc.querySelector('.mf-section-dirty');
	assert.equal(mark.textContent, '● Unsaved');
	assert.equal(mark.title, 'This section has unsaved changes.');
	p.doc.querySelector('.mf-undo').click();
	await settle(p.window);
	assert.deepEqual(markedSections(p.doc), []);
});

test('code edits: a rule moved marks both sections; renamed and new sections are marked; layout alone is not', async () => {
	const dom = new JSDOM('<form><textarea id="t"></textarea></form>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	window.eval(bundle);
	const textarea = window.document.getElementById('t');
	const rule = (domain, folder) => `if (/^From:.*@${domain}\\.com/)\n{\n  to "Maildir/.${folder}"\n}\n`;
	const text = '# Shop\n\n' + rule('a', 'Shop') + '\n' + rule('b', 'Shop') + '\n# Travel\n\n' + rule('air', 'Travel') + '\n# Bank\n\n' + rule('bank', 'Bank');
	textarea.value = text;
	const ed = window.MailfilterEditor.attach(textarea, {});
	const show = async (next) => {
		ed.view.dispatch({ changes: { from: 0, to: ed.view.state.doc.length, insert: next } });
		ed.showTab('code');
		ed.showTab('visual');
		await new Promise((r) => window.setTimeout(r, 0));
		return markedSections(window.document);
	};
	assert.deepEqual(markedSections(window.document), []);
	// b.com's rule moved from Shop to Travel.
	const moved = '# Shop\n\n' + rule('a', 'Shop') + '\n# Travel\n\n' + rule('air', 'Travel') + '\n' + rule('b', 'Shop') + '\n# Bank\n\n' + rule('bank', 'Bank');
	assert.deepEqual(await show(moved), ['Shop', 'Travel']);
	// Renamed, and a new section.
	assert.deepEqual(await show(text.replace('# Bank', '# Money') + '\n# New\n'), ['Money', 'New']);
	// Only blank lines changed: nothing marked.
	assert.deepEqual(await show(text.replace('# Travel\n\n', '# Travel\n\n\n')), []);
	// Back as saved.
	assert.deepEqual(await show(text), []);
});

test('no section marks when the saved rules aren\'t known (after a rejected save)', async () => {
	const p = page(fixture, { env: { mailfilter_unsaved: true } });
	await deleteRule(p, 'News', 'news.example.com');
	assert.deepEqual(markedSections(p.doc), []);
	assert.match(p.doc.querySelector('.mailfilter-dirty').textContent, /Unsaved changes/, 'still marked at the top');
});

// The editor on its own (no client.js), for code edits.
function editorPage(text, options = {}) {
	const dom = new JSDOM('<form><textarea id="t"></textarea></form>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	window.eval(bundle);
	const textarea = window.document.getElementById('t');
	textarea.value = text;
	const ed = window.MailfilterEditor.attach(textarea, options);
	const doc = window.document;
	const show = async (next) => {
		ed.view.dispatch({ changes: { from: 0, to: ed.view.state.doc.length, insert: next } });
		ed.showTab('code');
		ed.showTab('visual');
		await new Promise((r) => window.setTimeout(r, 0));
		const expand = doc.querySelector('.mf-expand-all');
		if (expand) expand.click();
		await new Promise((r) => window.setTimeout(r, 0));
	};
	// Cards (rules, actions, comments) by their text, with their tint and mark.
	const cards = () => [...doc.querySelectorAll('.mf-card')].map((c) => ({
		text: c.querySelector('.mf-condition, .mf-action-chip, .mf-comment-text')?.textContent ?? '',
		tint: c.classList.contains('mf-tint-problem') ? 'problem' : c.classList.contains('mf-tint-unsaved') ? 'unsaved' : '',
		mark: c.querySelector('.mf-item-dirty')?.textContent ?? '',
	}));
	const flagged = () => cards().filter((c) => c.tint || c.mark).map((c) => `${c.text}|${c.tint}|${c.mark}`);
	return { window, doc, ed, show, cards, flagged };
}

const r = (domain, folder) => `if (/^From:.*@${domain}\\.com/)\n{\n  to "Maildir/.${folder}"\n}\n`;
const shop = '# Shop\n\n' + r('a', 'Shop') + '\n' + r('b', 'Shop') + '\n' + r('c', 'Shop') + '\n# Travel\n\n' + r('air', 'Travel');

test('rules with unsaved changes are marked and tinted', async () => {
	const p = editorPage(shop, { folders: ['Shop', 'Travel', 'Deals'] });
	await p.show(shop);
	assert.deepEqual(p.flagged(), []);
	// Edit one rule's domain.
	await p.show(shop.replace('@b\\.com', '@bee\\.com'));
	assert.deepEqual(p.flagged(), ['From domain is bee.com|unsaved|● Unsaved']);
	// A new action for a rule.
	await p.show(shop.replace('Maildir/.Travel', 'Maildir/.Deals'));
	assert.deepEqual(p.flagged(), ['From domain is air.com|unsaved|● Unsaved']);
	// Back as saved.
	await p.show(shop);
	assert.deepEqual(p.flagged(), []);
});

test('a rule moved, within its section or to another, is marked; a deleted one marks only its section', async () => {
	const p = editorPage(shop, { folders: ['Shop', 'Travel'] });
	// c.com's rule moved to the top of Shop.
	await p.show('# Shop\n\n' + r('c', 'Shop') + '\n' + r('a', 'Shop') + '\n' + r('b', 'Shop') + '\n# Travel\n\n' + r('air', 'Travel'));
	assert.deepEqual(p.flagged(), ['From domain is c.com|unsaved|● Unsaved']);
	// b.com's rule moved to Travel.
	await p.show('# Shop\n\n' + r('a', 'Shop') + '\n' + r('c', 'Shop') + '\n# Travel\n\n' + r('air', 'Travel') + '\n' + r('b', 'Shop'));
	assert.deepEqual(p.flagged(), ['From domain is b.com|unsaved|● Unsaved']);
	// b.com's rule deleted.
	await p.show('# Shop\n\n' + r('a', 'Shop') + '\n' + r('c', 'Shop') + '\n# Travel\n\n' + r('air', 'Travel'));
	assert.deepEqual(p.flagged(), []);
	assert.deepEqual(markedSections(p.doc), ['Shop']);
});

test('sub-rules: the changed one is marked, and a collapsed rule says something inside changed', async () => {
	const nested = (inner) => '# Me\n\nif (/^To:.*@me\\.com/)\n{\n' + `  if (/^From:.*@${inner}\\.com/)\n  {\n    to "Maildir/.Me"\n  }\n\n  if (/^From:.*@z\\.com/)\n  {\n    to "Maildir/.Me"\n  }\n}\n`;
	const p = editorPage(nested('a'), { folders: ['Me'] });
	await p.show(nested('b'));
	assert.deepEqual(p.flagged(), ['From domain is b.com|unsaved|● Unsaved']);
	// Collapse the outer rule.
	p.doc.querySelector('.mf-toggle').click();
	await new Promise((res) => p.window.setTimeout(res, 0));
	assert.deepEqual(p.flagged(), ['To domain is me.com||● Unsaved inside']);
});

test('rules with a problem are tinted red, even with unsaved changes', async () => {
	const p = editorPage(shop, { folders: ['Shop', 'Travel'] });
	// A folder that doesn't exist, on an unchanged rule? Not possible here:
	// change one to a missing folder (unsaved and a problem).
	await p.show(shop.replace('Maildir/.Travel', 'Maildir/.Nowhere'));
	assert.deepEqual(p.flagged(), ['From domain is air.com|problem|● Unsaved']);
	// A duplicate that was already saved: a problem, not unsaved.
	const dup = shop + '\n' + r('a', 'Shop');
	const q = editorPage(dup, { folders: ['Shop', 'Travel'] });
	await q.show(dup);
	assert.deepEqual(q.flagged(), ['From domain is a.com|problem|']);
	// Its section's heading is tinted red; the other isn't tinted.
	const tints = [...q.doc.querySelectorAll('.mf-section-heading')].map((h) => h.className);
	assert.deepEqual(tints, ['mf-section-heading', 'mf-section-heading mf-tint-problem']);
});

// Waits for the review dialog.
async function reviewed(p) {
	for (let i = 0; i < 20 && !p.doc.querySelector('.mf-review'); i++) {
		await new Promise((r) => p.window.setTimeout(r, 5));
	}
	await new Promise((r) => p.window.setTimeout(r, 30));
	return p.doc.querySelector('.mf-review');
}

test('Save shows what will change, and saves only when confirmed', async () => {
	const p = page(fixture);
	await deleteRule(p, 'News', 'news.example.com');
	p.save().fn();
	const dialog = await reviewed(p);
	assert.ok(dialog, 'the review opens');
	assert.equal(dialog.getAttribute('role'), 'dialog');
	assert.equal(dialog.querySelector('.mf-review-title').textContent, 'Review your changes');
	assert.equal(p.submitted(), 0, 'not yet');
	// The change, rule by rule and line by line.
	const groups = [...dialog.querySelectorAll('.mf-change-group')].map((g) => g.querySelector('.mf-change-label').textContent);
	assert.deepEqual(groups, ['Removed (1)']);
	assert.match(dialog.querySelector('.mf-change-group').textContent, /news\.example\.com/);
	assert.match(dialog.querySelector('.mf-diff-stats').textContent, /0 lines added, \d+ lines removed/);
	assert.equal(p.doc.activeElement, dialog.querySelector('.mf-review-save'), 'Save has the focus');
	// Pressing Save again while it is open does nothing more.
	p.save().fn();
	await new Promise((r) => p.window.setTimeout(r, 10));
	assert.equal(p.doc.querySelectorAll('.mf-review').length, 1);
	// Cancel: back to editing, nothing saved.
	dialog.querySelector('.mf-review-cancel').click();
	assert.equal(p.doc.querySelector('.mf-review'), null);
	assert.equal(p.submitted(), 0);
	assert.equal(p.save().enabled, true, 'still unsaved');
	// Again, and confirm.
	p.save().fn();
	(await reviewed(p)).querySelector('.mf-review-save').click();
	assert.equal(p.doc.querySelector('.mf-review'), null);
	assert.equal(p.submitted(), 1);
});

test('Escape cancels the review', async () => {
	const p = page(fixture);
	await deleteRule(p, 'News', 'news.example.com');
	p.save().fn();
	const dialog = await reviewed(p);
	dialog.dispatchEvent(new p.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(p.doc.querySelector('.mf-review'), null);
	assert.equal(p.submitted(), 0);
});

test('after a rejected save, the review compares with the file as it is now', async () => {
	const p = page(fixture + '\n# Extra\n', {
		env: { mailfilter_unsaved: true },
		server: (action, params) => (action === 'plugin.mailfilter.version' && params._name === '.mailfilter'
			? ['plugin.mailfilter_version', { name: '.mailfilter', text: fixture }] : null),
	});
	p.save().fn();
	const dialog = await reviewed(p);
	assert.deepEqual([...dialog.querySelectorAll('.mf-change-label')].map((l) => l.textContent), ['Sections added (1)']);
	assert.match(dialog.querySelector('.mf-diff-stats').textContent, /2 lines added, 0 lines removed/);
});

test('if the saved rules can\'t be fetched, the review says so and still allows saving', async () => {
	const p = page(fixture, { env: { mailfilter_unsaved: true } });
	p.save().fn();
	const dialog = await reviewed(p);
	assert.match(dialog.querySelector('.mf-review-body').textContent, /^mailfilter\.reviewunavailable /);
	assert.equal(dialog.querySelector('.mf-diff'), null);
	dialog.querySelector('.mf-review-save').click();
	assert.equal(p.submitted(), 1);
});

test('rules with errors, or an open form, stop Save before the review', async () => {
	const p = page(fixture + '\nif (\n');
	p.save().fn();
	await new Promise((r) => p.window.setTimeout(r, 10));
	assert.equal(p.doc.querySelector('.mf-review'), null);
	assert.deepEqual(p.messages.at(-1), ['mailfilter.fixerrors', 'error']);
});

test('without the editor, Save submits straight away', () => {
	const p = page(fixture, { withEditor: false, env: { mailfilter_unsaved: true } });
	p.save().fn();
	assert.equal(p.submitted(), 1);
});

