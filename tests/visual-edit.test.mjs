// Tests of editing in the visual view (built bundle, in jsdom): each edit
// must show up in the code editor's text, changing nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const bundle = readFileSync(new URL('../editor.min.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');

function load(text) {
	const dom = new JSDOM('<form id="f"><textarea id="t"></textarea></form>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	window.eval(bundle);
	const textarea = window.document.getElementById('t');
	textarea.value = text;
	const ed = window.MailfilterEditor.attach(textarea);
	const $ = (s, root = window.document) => root.querySelector(s);
	const $$ = (s, root = window.document) => [...root.querySelectorAll(s)];
	const settle = (ms = 0) => new Promise((r) => window.setTimeout(r, ms));
	const type = (el, value) => {
		el.value = value;
		el.dispatchEvent(new window.Event('input', { bubbles: true }));
	};
	const choose = (el, value) => {
		el.value = value;
		el.dispatchEvent(new window.Event('change', { bubbles: true }));
	};
	const key = (el, k, opts = {}) => el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }));
	const code = () => ed.view.state.doc.toString();
	const openSection = async (title) => {
		const btn = $$('.mf-section-toggle').find((b) => b.textContent.includes(title));
		if (btn.getAttribute('aria-expanded') === 'false') btn.click();
		await settle();
	};
	const card = (text) => $$('.mf-rule-row').find((r) => r.textContent.includes(text));
	// The "+ Add rule" button of a section (which must be open).
	const addRuleIn = (title) => {
		const section = $$('.mf-section').find((s) => $('.mf-section-title', s)?.textContent.includes(title));
		return $('.mf-add-rule', section);
	};
	return { window, textarea, ed, $, $$, settle, type, choose, key, code, openSection, card, addRuleIn };
}

test('editing a rule\'s domain changes just that line', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.card('news.example.com').click();
	await t.settle();
	const form = t.$('.mf-editor');
	assert.ok(form, 'form opened');
	assert.equal(t.ed.isEditing(), true);
	assert.equal(t.$('.mf-value-input', form).value, 'news.example.com');
	t.type(t.$('.mf-value-input', form), 'news.example.org');
	await t.settle();
	t.$('.mf-done', form).click();
	await t.settle();
	assert.equal(t.$('.mf-editor'), null, 'form closed');
	assert.equal(t.ed.isEditing(), false);
	assert.equal(t.code(), fixture.replace('@.*\\.news\\.example\\.com/', '@.*\\.news\\.example\\.org/'));
	assert.ok(t.card('news.example.org'), 'card shows the new value');
	assert.equal(t.textarea.value, t.code(), 'textarea kept in sync');
});

test('an invalid value is refused with a message', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.card('news.example.com').click();
	await t.settle();
	t.type(t.$('.mf-value-input'), 'not a domain');
	await t.settle();
	t.$('.mf-done').click();
	await t.settle();
	assert.ok(t.$('.mf-editor'), 'form still open');
	assert.match(t.$('.mf-problem').textContent, /domain/);
	assert.equal(t.$('.mf-value-input').getAttribute('aria-invalid'), 'true');
	assert.equal(t.code(), fixture, 'text unchanged');
});

test('changing the folder', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.card('news.example.com').click();
	await t.settle();
	const folder = t.$('.mf-folder-input');
	assert.equal(folder.value, 'News/Daily');
	t.type(folder, 'News/Weekly Digest');
	await t.settle();
	t.key(folder, 'Enter');
	await t.settle();
	assert.equal(t.code(), fixture.replace('to "Maildir/.News.Daily"', 'to "Maildir/.News.Weekly Digest"'));
});

test('folder suggestions come from the file', async () => {
	const t = load(fixture);
	const options = t.$$('#mf-folders option').map((o) => o.value);
	assert.ok(options.includes('Inbox'));
	assert.ok(options.includes('Shopping/Beer 52'));
});

test('Enter confirms without submitting the page, Escape cancels', async () => {
	const t = load(fixture);
	let submitted = false;
	t.$('#f').addEventListener('submit', () => { submitted = true; });
	await t.openSection('News');
	t.card('news.example.com').click();
	await t.settle();
	const input = t.$('.mf-value-input');
	t.type(input, 'changed.example.com');
	await t.settle();
	t.key(input, 'Escape');
	await t.settle();
	assert.equal(t.$('.mf-editor'), null);
	assert.equal(t.code(), fixture, 'Escape discarded the change');
	t.card('news.example.com').click();
	await t.settle();
	const ev = new t.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
	t.$('.mf-value-input').dispatchEvent(ev);
	assert.equal(ev.defaultPrevented, true, 'Enter must not reach the page form');
	assert.equal(submitted, false);
});

test('changing the field to Subject switches to "contains"', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.card('news.example.com').click();
	await t.settle();
	t.choose(t.$('.mf-field-select'), 'Subject');
	await t.settle();
	assert.equal(t.$('.mf-match-select').value, 'contains');
	assert.deepEqual(t.$$('.mf-match-select option').map((o) => o.value), ['contains', 'regex']);
	t.type(t.$('.mf-value-input'), 'Daily news (today)');
	await t.settle();
	t.$('.mf-done').click();
	await t.settle();
	assert.equal(t.code(), fixture.replace('if (/^From:.*@.*\\.news\\.example\\.com/)', 'if (/^Subject:.*Daily news \\(today\\)/)'));
});

test('two conditions joined by "any"', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.card('news.example.com').click();
	await t.settle();
	t.$('.mf-add-test').click();
	await t.settle();
	const values = t.$$('.mf-value-input');
	t.type(values[1], 'news.example.net');
	t.choose(t.$('.mf-op-select'), 'or');
	await t.settle();
	t.$('.mf-done').click();
	await t.settle();
	assert.ok(t.code().includes('if (/^From:.*@.*\\.news\\.example\\.com/ || /^From:.*@news\\.example\\.net/)\n'), t.code().slice(0, 900));
});

test('adding a rule to a section', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.addRuleIn('News').click();
	await t.settle();
	// Straight to the form, matching and action chosen separately.
	assert.equal(t.$('.mf-picker'), null, 'no template list');
	assert.equal(t.$('.mf-field-select').value, 'From');
	assert.equal(t.$('.mf-match-select').value, 'domain');
	assert.equal(t.$('.mf-action-select').value, 'folder');
	t.choose(t.$('.mf-match-select'), 'domainOrSub');
	t.type(t.$('.mf-value-input'), 'telegraph.co.uk');
	t.type(t.$('.mf-folder-input'), 'News/Telegraph');
	await t.settle();
	t.$('.mf-done').click();
	await t.settle();
	const want = 'to "Maildir/.News.New York Times"\n}\n\n' +
		'if (/^From:.*@(.*\\.)?telegraph\\.co\\.uk/)\n{\n  to "Maildir/.News.Telegraph"\n}\n\n# Shopping';
	assert.ok(t.code().includes(want), t.code());
	assert.ok(t.card('telegraph.co.uk'), 'shown in the News section');
});

test('a new rule must be complete before it is added', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.addRuleIn('News').click();
	await t.settle();
	t.$('.mf-done').click();
	await t.settle();
	assert.equal(t.$$('.mf-problem').length, 2, 'domain and folder both required');
	t.$('.mf-cancel').click();
	await t.settle();
	assert.equal(t.code(), fixture);
});

test('adding a sub-rule to a rule turns its action into "otherwise"', async () => {
	const t = load(fixture);
	await t.openSection('News');
	const row = t.card('news.example.com');
	t.$$('.mf-tool', row).find((b) => b.getAttribute('aria-label') === 'Add a sub-rule').click();
	await t.settle();
	t.choose(t.$('.mf-field-select'), 'Subject');
	await t.settle();
	t.type(t.$('.mf-value-input'), 'Breaking');
	t.type(t.$('.mf-folder-input'), 'News/Breaking');
	await t.settle();
	t.$('.mf-done').click();
	await t.settle();
	assert.ok(t.code().includes(
		'if (/^From:.*@.*\\.news\\.example\\.com/)\n{\n  if (/^Subject:.*Breaking/)\n  {\n    to "Maildir/.News.Breaking"\n  }\n\n  to "Maildir/.News.Daily"\n}',
	), t.code());
	assert.ok(t.$$('.mf-action-row').some((r) => r.textContent.includes('otherwise')));
});

test('"Sort further with sub-rules" goes on to add the first sub-rule', async () => {
	const t = load(fixture);
	await t.openSection('Work');
	t.addRuleIn('Work').click();
	await t.settle();
	t.type(t.$('.mf-value-input'), 'corp.example.com');
	t.type(t.$('.mf-folder-input'), 'Work/Corp');
	await t.settle();
	// What was typed as the folder becomes the "otherwise".
	t.choose(t.$('.mf-action-select'), 'subrules');
	await t.settle();
	const selects = t.$$('.mf-action-select');
	assert.equal(selects.length, 2, 'Then and Otherwise');
	assert.equal(selects[1].value, 'folder');
	assert.equal(t.$('.mf-folder-input').value, 'Work/Corp');
	t.$('.mf-done').click();
	await t.settle();
	assert.ok(t.code().includes('if (/^From:.*@corp\\.example\\.com/)\n{\n  to "Maildir/.Work.Corp"\n}\n'));
	// A form for the first sub-rule is open inside the new rule.
	const form = t.$('.mf-editor');
	assert.ok(form, 'sub-rule form open');
	assert.ok(form.closest('li.mf-rule').textContent.includes('corp.example.com'), 'inside the new rule');
	t.choose(t.$('.mf-field-select', form), 'Subject');
	await t.settle();
	t.type(t.$('.mf-value-input', form), 'Invoice');
	t.type(t.$('.mf-folder-input', form), 'Work/Corp/Invoices');
	await t.settle();
	t.$('.mf-done', form).click();
	await t.settle();
	assert.ok(t.code().includes('if (/^From:.*@corp\\.example\\.com/)\n{\n  if (/^Subject:.*Invoice/)\n  {\n    to "Maildir/.Work.Corp.Invoices"\n  }\n\n  to "Maildir/.Work.Corp"\n}\n'), t.code());
});

test('sub-rules with "carry on" add a rule with no action of its own', async () => {
	const t = load(fixture);
	await t.openSection('Work');
	t.addRuleIn('Work').click();
	await t.settle();
	t.type(t.$('.mf-value-input'), 'corp.example.com');
	t.choose(t.$('.mf-action-select'), 'subrules');
	await t.settle();
	t.choose(t.$$('.mf-action-select')[1], 'none');
	await t.settle();
	t.$('.mf-done').click();
	await t.settle();
	assert.ok(t.code().endsWith('if (/^From:.*@corp\\.example\\.com/)\n{\n}\n'), t.code().slice(-80));
	t.$('.mf-cancel').click(); // skip adding the first sub-rule
	await t.settle();
	assert.ok(t.card('corp.example.com').textContent.includes('Does nothing'));
});

test('editing an existing rule does not offer sub-rules as its action', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.card('news.example.com').click();
	await t.settle();
	const values = t.$$('.mf-action-select option').map((o) => o.value);
	assert.deepEqual(values, ['folder', 'forward', 'discard']);
});

test('deleting a rule, then undo and redo', async () => {
	const t = load(fixture);
	await t.openSection('Shopping');
	const row = t.card('wine.example.com');
	t.$$('.mf-tool', row).find((b) => b.getAttribute('aria-label') === 'Delete rule').click();
	await t.settle();
	assert.ok(!t.code().includes('wine'), 'removed from the text');
	assert.equal(t.card('wine.example.com'), undefined);
	t.$('.mf-undo').click();
	await t.settle();
	assert.equal(t.code(), fixture, 'undo restores it exactly');
	assert.ok(t.card('wine.example.com'));
	t.$('.mf-redo').click();
	await t.settle();
	assert.ok(!t.code().includes('wine'));
});

test('Ctrl+Z in the visual view undoes', async () => {
	const t = load(fixture);
	await t.openSection('Shopping');
	t.$$('.mf-tool', t.card('wine.example.com')).find((b) => b.getAttribute('aria-label') === 'Delete rule').click();
	await t.settle();
	t.key(t.$('.mf-sections'), 'z', { ctrlKey: true });
	await t.settle();
	assert.equal(t.code(), fixture);
});

test('editing an action under sub-rules', async () => {
	const t = load(fixture);
	await t.openSection('Shopping');
	const row = t.$$('.mf-action-row').find((r) => r.textContent.includes('otherwise'));
	row.click();
	await t.settle();
	t.choose(t.$('.mf-action-select'), 'discard');
	await t.settle();
	t.$('.mf-done').click();
	await t.settle();
	assert.equal(t.code(), fixture.replace('  to "Maildir/.Shopping.Shop"', '  exit'));
});

test('adding and renaming a section', async () => {
	const t = load(fixture);
	t.$('.mf-new-section').click();
	await t.settle();
	t.type(t.$('.mf-comment-editor textarea'), 'Holidays');
	await t.settle();
	t.$('.mf-comment-editor .mf-done').click();
	await t.settle();
	assert.equal(t.code(), fixture + '\n# Holidays\n');
	const titles = t.$$('.mf-section-title').map((e) => e.textContent);
	assert.equal(titles[titles.length - 1], 'Holidays');

	await t.openSection('News');
	const heading = t.$$('.mf-section-heading').find((h) => h.textContent.includes('News'));
	t.$$('.mf-tool', heading).find((b) => b.getAttribute('aria-label') === 'Edit section heading').click();
	await t.settle();
	t.type(t.$('.mf-comment-editor textarea'), 'News and magazines');
	await t.settle();
	t.$('.mf-comment-editor .mf-done').click();
	await t.settle();
	assert.ok(t.code().includes('\n# News and magazines\n\nif'));
	const toggle = t.$$('.mf-section-toggle').find((b) => b.textContent.includes('News and magazines'));
	assert.equal(toggle.getAttribute('aria-expanded'), 'true', 'still open after renaming');
});

test('deleting a section heading keeps its rules', async () => {
	const t = load(fixture);
	const heading = t.$$('.mf-section-heading').find((h) => h.textContent.includes('Work'));
	t.$$('.mf-tool', heading).find((b) => b.getAttribute('aria-label').startsWith('Delete section heading')).click();
	await t.settle();
	assert.ok(!t.code().includes('# Work'));
	assert.ok(t.code().includes('if (/^From:.*@work\\.example\\.com/)'));
	assert.ok(!t.$$('.mf-section-title').some((e) => e.textContent === 'Work'));
});

test('only one form at a time', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.card('news.example.com').click();
	await t.settle();
	t.card('paper.example.co.uk').click();
	await t.settle();
	assert.equal(t.$$('.mf-editor').length, 1);
	assert.equal(t.$('.mf-value-input').value, 'news.example.com', 'the first form stays open');
});

test('an empty file offers to add the first rule', async () => {
	const t = load('');
	t.$('.mf-add-first').click();
	await t.settle();
	t.type(t.$('.mf-value-input'), 'example.com');
	t.type(t.$('.mf-folder-input'), 'Inbox');
	await t.settle();
	t.$('.mf-done').click();
	await t.settle();
	assert.equal(t.code(), 'if (/^From:.*@example\\.com/)\n{\n  to "Maildir"\n}\n');
});

test('code edits after a visual edit are picked up', async () => {
	const t = load(fixture);
	await t.openSection('Shopping');
	t.$$('.mf-tool', t.card('wine.example.com')).find((b) => b.getAttribute('aria-label') === 'Delete rule').click();
	await t.settle();
	t.ed.showTab('code');
	t.ed.view.dispatch({ changes: { from: 0, insert: '# Top\n\n' } });
	t.ed.showTab('visual');
	await t.settle();
	assert.equal(t.$$('.mf-section-title')[0].textContent, 'Top');
	assert.ok(!t.code().includes('wine'));
});
