// Tests of the warnings for rules that can never run because an earlier
// rule always catches their mail first ("duplicate" / "never runs"), in the
// visual view and the code view (built bundle, in jsdom).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const bundle = readFileSync(new URL('../editor.min.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');

const text = `# Shop

if (/^From:.*@(.*\\.)?example\\.com/)
{
  to "Maildir/.Shop"
}

if (/^From:.*@deals\\.example\\.com/)
{
  to "Maildir/.Deals"
}

if (/^From:.*@example\\.com/)
{
  to "Maildir/.Shop"
}

# Other

if (/^From:.*@other\\.com/)
{
  to "Maildir/.Junk"
}
`;

function page(rules) {
	const dom = new JSDOM('<form id="mailfilter-form"><textarea id="mailfilter-rules"></textarea></form>',
		{ runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	window.eval(bundle);
	const doc = window.document;
	const textarea = doc.getElementById('mailfilter-rules');
	textarea.value = rules;
	const ed = window.MailfilterEditor.attach(textarea, { folders: ['Shop', 'Deals', 'Junk'] });
	const $ = (s, root = doc) => root.querySelector(s);
	const $$ = (s, root = doc) => [...root.querySelectorAll(s)];
	const settle = (ms = 0) => new Promise((r) => window.setTimeout(r, ms));
	return { window, doc, ed, $, $$, settle };
}

test('visual view: "never runs" and "duplicate" badges, with the reason', async () => {
	const p = page(text);
	p.$('.mf-expand-all').click();
	await p.settle();
	const badge = (domain) => p.$$('li.mf-rule').find((r) => r.querySelector('.mf-rule-row').textContent.includes(domain))
		.querySelector('.mf-shadowed');
	assert.equal(badge('other.com'), null);
	assert.equal(badge('deals.example.com').textContent, 'never runs');
	assert.equal(badge('deals.example.com').title,
		'Never runs: an earlier rule catches all its mail first and does something else with it. '
		+ '“From domain or subdomain of example.com” → Move to Shop');
	const dup = p.$$('.mf-duplicate');
	assert.equal(dup.length, 1);
	assert.equal(dup[0].textContent, 'duplicate');
	assert.match(dup[0].title, /^Duplicate: an earlier rule already does this for all its mail, so this one never runs\./);
	assert.match(dup[0].closest('.mf-rule-row').textContent, /domain is example\.com/);
});

test('visual view: counted on sections and in the toolbar', async () => {
	const p = page(text);
	await p.settle();
	const section = p.$$('.mf-section').find((s) => s.querySelector('.mf-section-title').textContent === 'Shop');
	const count = section.querySelector('.mf-alert-count');
	assert.equal(count.textContent, '⚠ 2');
	assert.equal(count.title, '1 rule that never runs (an earlier rule catches their mail), 1 duplicate rule');
	assert.equal(p.$('.mf-problems').textContent.trim(), '⚠ 2 need attention');
	p.$('.mf-problems').click();
	await p.settle();
	assert.equal(p.$('.mf-summary').textContent, '2 of 4 rules shown');
});

test('visual view: fixing it clears the warning', async () => {
	const p = page(text);
	p.$('.mf-expand-all').click();
	await p.settle();
	// Undo by editing the text: the broad rule goes, nothing is caught.
	p.ed.view.dispatch({ changes: { from: 0, to: p.ed.view.state.doc.length, insert: text.replace('(.*\\.)?example', 'shop.example') } });
	p.ed.showTab('code');
	p.ed.showTab('visual');
	await p.settle();
	assert.equal(p.$$('.mf-shadowed').length, 0);
});

test('code view: a warning on the first line of each rule that never runs', async () => {
	const p = page(text);
	p.ed.showTab('code');
	await p.settle(400); // linting is debounced
	const ranges = p.$$('.cm-lintRange-warning').map((e) => e.textContent);
	assert.deepEqual(ranges, ['if (/^From:.*@deals\\.example\\.com/)', 'if (/^From:.*@example\\.com/)']);
	// The messages, in the lint panel (Ctrl-Shift-M).
	p.ed.view.focus();
	p.ed.view.contentDOM.dispatchEvent(new p.window.KeyboardEvent('keydown', { key: 'M', code: 'KeyM', keyCode: 77, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
	await p.settle();
	const messages = p.$$('.cm-panel-lint li').map((li) => li.textContent);
	assert.deepEqual(messages, [
		'This rule never runs: the rule on line 3 catches all of its mail first (Move to Shop).',
		'Duplicate: the rule on line 3 already does the same for all mail this rule matches (Move to Shop), so this rule never runs.',
	]);
});

test('no warnings for the sample rules', async () => {
	const p = page(fixture);
	p.$('.mf-expand-all').click();
	await p.settle();
	assert.equal(p.$$('.mf-shadowed').length, 0);
});
