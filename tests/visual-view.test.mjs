// Tests of the Visual/Code tabs and the visual view, using the built bundle
// (editor.min.js) in jsdom, plus the label helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { folderLabel, testParts, actionParts } from '../js/visual/labels.js';

const bundle = readFileSync(new URL('../editor.min.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');

function load(text, options) {
	const dom = new JSDOM('<form><textarea id="t"></textarea></form>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	window.eval(bundle);
	const textarea = window.document.getElementById('t');
	textarea.value = text;
	const ed = window.MailfilterEditor.attach(textarea, options);
	const $ = (s) => window.document.querySelector(s);
	const $$ = (s) => [...window.document.querySelectorAll(s)];
	return { window, textarea, ed, $, $$ };
}

// Visible text, without the decorative chevrons and "</>" buttons.
// Leaves out the card tool buttons and "+ Add rule" buttons.
const words = (el) => {
	const copy = el.cloneNode(true);
	for (const e of copy.querySelectorAll('.mf-tools, .mf-add-rule, .mf-chevron, .mf-handle')) e.parentNode.removeChild(e);
	return copy.textContent.replace(/\s+/g, ' ').trim();
};

// Preact re-renders asynchronously.
const settle = (window, ms = 0) => new Promise((r) => window.setTimeout(r, ms));

test('opens on the visual tab for a supported file', () => {
	const { $, ed } = load(fixture);
	assert.equal(ed.currentTab(), 'visual');
	assert.equal($('#mailfilter-tab-visual').getAttribute('aria-selected'), 'true');
	assert.equal($('#mailfilter-panel-visual').hidden, false);
	assert.equal($('#mailfilter-panel-code').hidden, true);
});

test('shows sections, collapsed, with rule counts', async () => {
	const { $$, window } = load(fixture);
	const titles = $$('.mf-section-title').map((e) => e.textContent);
	assert.deepEqual(titles, ['Via web UIExclude me', "Definite spam  - don't even bother archiving this stuff", 'Filter email', 'News', 'Shopping', 'Work']);
	assert.deepEqual($$('.mf-count').map((e) => e.textContent), ['1 rule', '2 rules', 'empty', '3 rules', '4 rules', '3 rules']);
	assert.equal($$('.mf-rule').length, 0, 'sections start collapsed');
	assert.ok($$('.mf-section-toggle').every((b) => b.getAttribute('aria-expanded') === 'false'));

	$$('.mf-section-toggle')[4].click(); // Shopping
	await settle(window);
	assert.equal($$('.mf-section-toggle')[4].getAttribute('aria-expanded'), 'true');
	const rows = $$('.mf-rule-row').map(words);
	assert.deepEqual(rows, [
		'If From domain is shop.example.com',
		'If Subject contains Beer52 → Shopping › Beer 52',
		'If From domain or subdomain of wine.example.com → Shopping › Wine',
		'If From matches pattern @.*[Hh]otel\\.example\\.com → Travel › Hotels',
		'If List-Id contains <list.example.org> → Lists › Example',
	]);
	// The nested rule's fall-through action reads "otherwise".
	assert.equal(words($$('.mf-action-row')[0]), 'otherwise → Shopping › Shop');
});

test('puts the action underneath the condition', async () => {
	const { $, window } = load('if (/^From:.*@a\\.com/)\n{\n  to "Maildir/.A"\n}\n');
	await settle(window);
	const card = $('.mf-rule-row');
	assert.equal(words(card.querySelector('.mf-rule-line')), 'If From domain is a.com');
	assert.equal(card.querySelector('.mf-rule-line .mf-action-chip'), null, 'not on the If line');
	assert.equal(words(card.querySelector('.mf-rule-then')), '→ A');
	assert.equal(card.lastElementChild.className, 'mf-rule-then', 'after the If line');
});

test('collapses a rule with nested rules', async () => {
	const { $, $$, window } = load(fixture);
	$$('.mf-section-toggle')[4].click();
	await settle(window);
	const toggle = $('.mf-toggle');
	assert.equal(toggle.getAttribute('aria-expanded'), 'true');
	toggle.click();
	await settle(window);
	assert.equal($('.mf-toggle').getAttribute('aria-expanded'), 'false');
	assert.ok($('.mf-hidden-count').textContent.includes('2 inside'));
});

test('shows negation, forwarding, discards and raw patterns', async () => {
	const { $, $$, window } = load(fixture);
	$('.mf-expand-all').click();
	await settle(window);
	const text = words($('.mf-sections'));
	assert.ok(text.includes('If not From address is boss@work.example.com → forward to someone@example.org'), text);
	assert.ok(text.includes('If Sent to leaked@example.com Discard'));
	assert.ok(text.includes('If Headers match TVD_PH_BODY_ACCOUNTS_PRE → Junk'));
	assert.ok(text.includes('→ Inbox'));
	assert.equal($$('.mf-not').length, 1);
});

test('filters rules, opening matching sections', async () => {
	const { $, $$, window } = load(fixture);
	const input = $('.mf-filter');
	input.value = 'beer';
	input.dispatchEvent(new window.Event('input', { bubbles: true }));
	await settle(window, 250);
	assert.deepEqual($$('.mf-section-title').map((e) => e.textContent), ['Shopping']);
	assert.equal($$('.mf-rule').filter((r) => r.parentElement.parentElement.classList.contains('mf-section')).length, 1);
	assert.equal($('.mf-summary').textContent, '1 of 13 rules match');

	input.value = 'zzz';
	input.dispatchEvent(new window.Event('input', { bubbles: true }));
	await settle(window, 250);
	assert.ok($('.mf-empty').textContent.includes('No rules match'));
});

test('"show in code" switches tabs and moves the cursor to the rule', async () => {
	const { $, $$, ed, window } = load(fixture);
	$$('.mf-section-toggle')[3].click(); // News
	await settle(window);
	$('.mf-rule .mf-show-code').click();
	assert.equal(ed.currentTab(), 'code');
	const head = ed.view.state.selection.main.head;
	assert.ok(fixture.slice(head).startsWith('if (/^From:.*@.*\\.news\\.example\\.com/)'), fixture.slice(head, head + 40));
});

test('code edits show up when switching back to the visual tab', async () => {
	const { $, $$, ed, window } = load(fixture);
	ed.showTab('code');
	ed.view.dispatch({ changes: { from: 0, insert: '# Brand new\n\nif (/^From:.*@new\\.example/)\n{\n  exit\n}\n\n' } });
	ed.showTab('visual');
	await settle(window);
	assert.equal($$('.mf-section-title')[0].textContent, 'Brand new');
	assert.equal($$('.mf-count')[0].textContent, '1 rule');
});

test('keeps sections open across tab switches', async () => {
	const { $$, ed, window } = load(fixture);
	$$('.mf-section-toggle')[3].click();
	await settle(window);
	ed.showTab('code');
	ed.view.dispatch({ changes: { from: fixture.length, insert: '\n# Extra\n' } });
	ed.showTab('visual');
	await settle(window);
	assert.equal($$('.mf-section-toggle')[3].getAttribute('aria-expanded'), 'true');
});

test('unsupported files open on the code tab, and the visual tab says why', async () => {
	const text = 'if (/a/)\n  exit\nelse\n  to "Maildir/.X"\n';
	const { $, ed, window } = load(text);
	assert.equal(ed.currentTab(), 'code');
	assert.ok($('#mailfilter-tab-visual').classList.contains('mailfilter-tab-unavailable'));
	ed.showTab('visual');
	await settle(window);
	assert.ok($('.mf-unsupported').textContent.includes("doesn't support else"));
	$('.mf-unsupported button').click();
	assert.equal(ed.currentTab(), 'code');
	assert.equal(ed.view.state.selection.main.head, text.indexOf('else'));
});

test('server errors open the code tab', () => {
	const { ed } = load(fixture, { serverErrors: [{ line: 1, message: 'nope' }] });
	assert.equal(ed.currentTab(), 'code');
});

test('arrow keys move between tabs', () => {
	const { $, ed, window } = load(fixture);
	$('#mailfilter-tab-visual').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
	assert.equal(ed.currentTab(), 'code');
	assert.equal(window.document.activeElement, $('#mailfilter-tab-code'));
});

test('focusFirstError switches to the code tab', () => {
	const { ed } = load('exit\n');
	ed.view.dispatch({ changes: { from: 0, insert: 'if (/a/) {\n}\n' } });
	ed.showTab('visual');
	ed.focusFirstError();
	assert.equal(ed.currentTab(), 'code');
});

test('labels', () => {
	assert.equal(folderLabel(''), 'Inbox');
	assert.equal(folderLabel('Shopping.Beer 52'), 'Shopping › Beer 52');
	const text = (t) => testParts(t).map((p) => p.text).join(' ');
	assert.equal(text({ type: 'header', header: 'From', match: 'domainOrSub', value: 'x.com', negate: true }), 'not From domain or subdomain of x.com');
	assert.equal(text({ type: 'sentTo', address: 'a@b.c', negate: false }), 'Sent to a@b.c');
	assert.equal(text({ type: 'pattern', pattern: 'x', flags: 'b', negate: false }), 'Body matches x');
	assert.equal(text({ type: 'pattern', pattern: 'x', flags: 'hbD', negate: false }), 'Headers or body matches x (case-sensitive)');
	assert.deepEqual(actionParts({ type: 'discard' }), { verb: 'Discard', target: '', kind: 'discard' });
});
