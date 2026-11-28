// Tests of moving things in the visual view (built bundle, in jsdom):
// drag and drop, Move up/down, Move to section, and moving sections.
//
// jsdom has no layout, so real drag gestures can't run. drag() instead does
// what SortableJS does during a drag (moves the element in the DOM), then
// calls SortableJS's own onStart/onEnd handlers, which apply the move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { readVisual, printVisual, moveSection, sections, plain } from '../js/visual/model.js';
import { check } from '../js/maildrop-syntax.js';

const bundle = readFileSync(new URL('../editor.min.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');

function load(text) {
	const dom = new JSDOM('<form><textarea id="t"></textarea></form>', { runScripts: 'outside-only', pretendToBeVisual: true });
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
	const code = () => ed.view.state.doc.toString();
	const section = (title) => $$('.mf-section').find((s) => $('.mf-section-title', s)?.textContent === title);
	const openSection = async (title) => {
		const b = $('.mf-section-toggle', section(title));
		if (b.getAttribute('aria-expanded') === 'false') b.click();
		await settle();
	};
	const rule = (text) => $$('li.mf-rule').find((li) => $('.mf-rule-row', li).textContent.includes(text));
	const tool = (li, label) => $$('.mf-tool', li).find((b) => b.getAttribute('aria-label').startsWith(label));
	// The SortableJS instance on a list element.
	const sortable = (el) => el[Object.keys(el).find((k) => k.startsWith('Sortable'))];
	const drag = async (el, toList, beforeEl) => {
		const from = el.parentNode;
		const s = sortable(from);
		assert.ok(s, 'list is sortable');
		s.options.onStart({ from, item: el });
		toList.insertBefore(el, beforeEl ?? null);
		s.options.onEnd({ from, to: toList, item: el });
		await settle();
	};
	return { window, ed, $, $$, settle, code, section, openSection, rule, tool, drag, sortable };
}

const valid = (text) => assert.ok(check(text).ok, text);

// --- Model -------------------------------------------------------------------

test('moveSection moves a heading with its rules, keeping headings apart', () => {
	const doc = readVisual(fixture).doc;
	const secs = sections(doc);
	const ids = (s) => [...s.heading, ...s.items].map((i) => i.id);
	// Shopping before News.
	moveSection(doc, ids(secs[4]), secs[3].heading[0].id);
	let text = printVisual(doc);
	valid(text);
	assert.deepEqual(sections(readVisual(text).doc).map((s) => s.heading[0]?.text),
		['# Via web UI', "# Definite spam  - don't even bother archiving this stuff", '# Filter email', '# Shopping', '# News', '# Work']);
	// Work to the very top.
	const doc2 = readVisual(fixture).doc;
	const s2 = sections(doc2);
	moveSection(doc2, ids(s2[5]), doc2.items[0].id);
	text = printVisual(doc2);
	valid(text);
	assert.ok(text.startsWith('# Work\n\nif'), text.slice(0, 30));
	assert.deepEqual(sections(readVisual(text).doc).map((s) => s.heading[0]?.text)[1], '# Via web UI', 'next heading stays separate');
	// An empty section (one comment) moved next to another heading stays separate.
	const doc3 = readVisual(fixture).doc;
	const s3 = sections(doc3);
	moveSection(doc3, ids(s3[2]), null); // "Filter email" to the end
	text = printVisual(doc3);
	assert.ok(text.endsWith('}\n\n# Filter email\n'), text.slice(-40));
	assert.equal(sections(readVisual(text).doc).length, 6);
});

// --- Move up / down ------------------------------------------------------------

test('Move down within a section', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.tool(t.rule('news.example.com'), 'Move down').click();
	await t.settle();
	const text = t.code();
	valid(text);
	assert.ok(text.indexOf('paper\\.example') < text.indexOf('news\\.example\\.com'));
	assert.equal(plain(readVisual(text).doc).length, plain(readVisual(fixture).doc).length);
	assert.equal(t.window.document.activeElement, t.$('.mf-card', t.rule('news.example.com')), 'focus follows the rule');
	assert.equal(t.$('.mf-status').textContent, 'Moved down.');
});

test('Move up from the top of a section goes to the end of the one above', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.tool(t.rule('news.example.com'), 'Move up').click();
	await t.settle();
	const text = t.code();
	valid(text);
	// News's first rule now ends the empty "Filter email" section.
	assert.ok(text.includes('# Filter email\n\nif (/^From:.*@.*\\.news\\.example\\.com/)\n{\n  to "Maildir/.News.Daily"\n}\n\n# News\n\nif (/^From:.*@.*paper'), text);
	assert.match(t.$('.mf-status').textContent, /end of Filter email/);
});

test('Move down from the end of a section goes to the start of the next', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.tool(t.rule('relay123@relay.example.com'), 'Move down').click();
	await t.settle();
	const text = t.code();
	valid(text);
	assert.ok(text.includes('# Shopping\n\nif ( hasaddr("relay123@relay.example.com") )'), text);
});

test('the first heading of a multi-line heading is never split', async () => {
	const text = '# A\n\nexit\n\n# B1\n# B2\n\nif (/x/)\n{\n  exit\n}\n';
	const t = load(text);
	await t.openSection('A');
	// "exit" is the only item in A; Move down -> start of B, after both heading lines.
	t.tool(t.$('li.mf-draggable', t.section('A')), 'Move down').click();
	await t.settle();
	assert.equal(t.code(), '# A\n\n# B1\n# B2\n\nexit\n\nif (/x/)\n{\n  exit\n}\n');
});

test('Alt+Down on a focused card moves it', async () => {
	const t = load(fixture);
	await t.openSection('News');
	const card = t.$('.mf-card', t.rule('news.example.com'));
	card.focus();
	card.dispatchEvent(new t.window.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
	await t.settle();
	assert.ok(t.code().indexOf('paper\\.example') < t.code().indexOf('news\\.example\\.com'));
});

test('moving a sub-rule only moves it among its siblings', async () => {
	const t = load(fixture);
	await t.openSection('Shopping');
	const sub = t.rule('Beer52');
	t.tool(sub, 'Move down').click();
	await t.settle();
	const text = t.code();
	valid(text);
	assert.ok(text.includes('{\n  to "Maildir/.Shopping.Shop"\n\n  if (/^Subject:.*Beer52/)\n  {\n    to "Maildir/.Shopping.Beer 52"\n  }\n}'), text);
	// It's now after the action, so it can never run.
	assert.ok(t.$('.mf-unreachable', t.rule('Beer52')), 'flagged as never reached');
	t.tool(t.rule('Beer52'), 'Move down').click();
	await t.settle();
	assert.equal(t.$('.mf-status').textContent, 'Already at the bottom.');
});

// --- Move to section ---------------------------------------------------------------

test('Move to section…', async () => {
	const t = load(fixture);
	await t.openSection('News');
	t.tool(t.rule('news.example.com'), 'Move to section').click();
	await t.settle();
	const items = t.$$('.mf-section-menu .mf-picker-item').map((b) => b.textContent);
	assert.deepEqual(items, ['Via web UI / Exclude me', "Definite spam  - don't even bother archiving this stuff", 'Filter email', 'News', 'Shopping', 'Work']);
	t.$$('.mf-section-menu .mf-picker-item').find((b) => b.textContent === 'Work').click();
	await t.settle();
	const text = t.code();
	valid(text);
	assert.ok(text.endsWith('  to "Maildir/.Junk"\n}\n\nif (/^From:.*@.*\\.news\\.example\\.com/)\n{\n  to "Maildir/.News.Daily"\n}\n'), text.slice(-200));
	assert.equal(t.$('.mf-section-toggle', t.section('Work')).getAttribute('aria-expanded'), 'true', 'target section opened');
});

test('a nested rule moved to a section is re-indented', async () => {
	const t = load(fixture);
	await t.openSection('Shopping');
	t.tool(t.rule('Beer52'), 'Move to section').click();
	await t.settle();
	t.$$('.mf-section-menu .mf-picker-item').find((b) => b.textContent === 'News').click();
	await t.settle();
	const text = t.code();
	valid(text);
	assert.ok(text.includes('to "Maildir/.News.New York Times"\n}\n\nif (/^Subject:.*Beer52/)\n{\n  to "Maildir/.Shopping.Beer 52"\n}\n\n# Shopping'), text);
});

// --- Sections --------------------------------------------------------------------------

test('Move section up and down', async () => {
	const t = load(fixture);
	t.tool(t.$('.mf-section-heading', t.section('Shopping')), 'Move section up').click();
	await t.settle();
	assert.deepEqual(t.$$('.mf-section-title').map((e) => e.textContent).slice(3, 5), ['Shopping', 'News']);
	valid(t.code());
	assert.equal(t.window.document.activeElement, t.$('.mf-section-toggle', t.section('Shopping')), 'focus follows the section');
	t.tool(t.$('.mf-section-heading', t.section('Work')), 'Move section down').click();
	await t.settle();
	assert.equal(t.$('.mf-status').textContent, 'Already at the bottom.');
});

test('the untitled top section stays on top', async () => {
	const text = 'exit\n\n# A\n\nif (/a/)\n{\n  exit\n}\n';
	const t = load(text);
	t.tool(t.$('.mf-section-heading', t.section('A')), 'Move section up').click();
	await t.settle();
	assert.equal(t.code(), text);
	assert.equal(t.$('.mf-status').textContent, 'Already at the top.');
});

// --- Drag and drop -----------------------------------------------------------------------

test('drag a rule within a section', async () => {
	const t = load(fixture);
	await t.openSection('News');
	const list = t.$('ul.mf-items', t.section('News'));
	await t.drag(t.rule('relay123'), list, t.rule('news.example.com'));
	const text = t.code();
	valid(text);
	assert.ok(text.indexOf('relay123') < text.indexOf('news\\.example\\.com'));
	assert.ok(text.includes('# News\n\nif ( hasaddr("relay123@relay.example.com") )\n{\n  to "Maildir/.News.New York Times"\n}\n\nif (/^From:.*@.*\\.news'), 'moved text is unchanged');
});

test('a drop where it started changes nothing', async () => {
	const t = load(fixture);
	await t.openSection('News');
	const li = t.rule('paper.example');
	await t.drag(li, li.parentNode, li.nextElementSibling);
	assert.equal(t.code(), fixture);
});

test('drag a rule into another section', async () => {
	const t = load(fixture);
	await t.openSection('News');
	await t.openSection('Work');
	await t.drag(t.rule('relay123'), t.$('ul.mf-items', t.section('Work')), null);
	const text = t.code();
	valid(text);
	assert.ok(text.endsWith('if ( hasaddr("relay123@relay.example.com") )\n{\n  to "Maildir/.News.New York Times"\n}\n'), text.slice(-120));
});

test('drag a rule onto a collapsed section', async () => {
	const t = load(fixture);
	await t.openSection('News');
	const zone = t.$('ul.mf-drop-zone', t.section('Work'));
	assert.ok(zone, 'collapsed section has a drop zone');
	await t.drag(t.rule('relay123'), zone, null);
	assert.ok(t.code().endsWith('to "Maildir/.News.New York Times"\n}\n'));
	assert.equal(t.$('.mf-section-toggle', t.section('Work')).getAttribute('aria-expanded'), 'true');
});

test('drag a rule into a rule without sub-rules', async () => {
	const t = load(fixture);
	await t.openSection('News');
	const target = t.rule('news.example.com');
	await t.drag(t.rule('paper.example'), t.$('ul.mf-drop-zone', target), null);
	const text = t.code();
	valid(text);
	assert.ok(text.includes('if (/^From:.*@.*\\.news\\.example\\.com/)\n{\n  if (/^From:.*@.*paper\\.example\\.co\\.uk/)\n  {\n    to "Maildir/.News.Paper"\n  }\n\n  to "Maildir/.News.Daily"\n}'), text);
});

test('drag a sub-rule out to the top level', async () => {
	const t = load(fixture);
	await t.openSection('Shopping');
	const list = t.$('ul.mf-items', t.section('Shopping'));
	await t.drag(t.rule('Beer52'), list, t.rule('wine.example.com'));
	const text = t.code();
	valid(text);
	assert.ok(text.includes('{\n  to "Maildir/.Shopping.Shop"\n}\n\nif (/^Subject:.*Beer52/)\n{\n  to "Maildir/.Shopping.Beer 52"\n}\n\nif (/^From:.*@(.*\\.)?wine'), text);
});

test('drag a section by its heading', async () => {
	const t = load(fixture);
	await t.settle();
	await t.drag(t.section('Work'), t.$('.mf-sections'), t.section('News'));
	const text = t.code();
	valid(text);
	assert.deepEqual(t.$$('.mf-section-title').map((e) => e.textContent).slice(3), ['Work', 'News', 'Shopping']);
});

test('dragging is off while filtering or editing', async () => {
	const t = load(fixture);
	await t.openSection('News');
	const list = t.$('ul.mf-items', t.section('News'));
	t.rule('news.example.com').querySelector('.mf-rule-row').click();
	await t.settle();
	assert.equal(t.sortable(list).options.disabled, true);
	t.$('.mf-cancel').click();
	await t.settle();
	assert.equal(t.sortable(list).options.disabled, false);
});

test('undo reverses a move', async () => {
	const t = load(fixture);
	await t.openSection('News');
	await t.drag(t.rule('relay123'), t.$('ul.mf-items', t.section('News')), t.rule('news.example.com'));
	assert.notEqual(t.code(), fixture);
	t.$('.mf-undo').click();
	await t.settle();
	assert.equal(t.code(), fixture);
});
