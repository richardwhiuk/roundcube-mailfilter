// Tests that the editor sizes itself to fill the space it is given. jsdom
// has no layout, so each test describes a page layout and reports the
// heights a browser would, given the editor's current height.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const bundle = readFileSync(new URL('../editor.min.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');

// A page in a 900px-tall window. Above the editor: 100px (header, tabs);
// below it: 60px (Save buttons, padding). `layout` says which element is
// limited to the window's height and so overflows when the content is too
// tall: 'area' (a form area that scrolls, like Elastic's), 'grows' (the
// area grows with its content, inside a fixed-height page: what made the
// first version shrink step by step), or 'page' (the page itself scrolls).
function load(layout, windowHeight = 900) {
	const dom = new JSDOM(`
		<div id="page"><div id="area">
			<h2>Mail filter rules</h2>
			<form><textarea id="t"></textarea></form>
		</div></div>`, { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	const doc = window.document;
	let innerHeight = windowHeight;
	Object.defineProperty(window, 'innerHeight', { get: () => innerHeight, configurable: true });
	window.eval(bundle);
	const textarea = doc.getElementById('t');
	textarea.value = fixture;

	// Heights as a browser would report them.
	const editor = () => parseInt(doc.querySelector('.mailfilter-wrap')?.style.getPropertyValue('--mf-height'), 10) || 300;
	const content = () => 100 + editor() + 60;
	const box = (el, client, scroll) => {
		Object.defineProperty(el, 'clientHeight', { get: client, configurable: true });
		Object.defineProperty(el, 'scrollHeight', { get: scroll, configurable: true });
	};
	const page = doc.getElementById('page');
	const area = doc.getElementById('area');
	const html = doc.documentElement;
	const body = doc.body;
	const fits = (h) => () => Math.max(h(), content()); // scrollHeight: at least clientHeight
	if (layout === 'area') {
		box(area, () => innerHeight, fits(() => innerHeight));
		for (const el of [page, body, html]) box(el, () => innerHeight, () => innerHeight);
	} else if (layout === 'grows') {
		box(area, content, content);
		box(page, () => innerHeight, fits(() => innerHeight));
		for (const el of [body, html]) box(el, () => innerHeight, () => innerHeight);
	} else {
		for (const el of [area, page, body]) box(el, content, content);
		box(html, () => innerHeight, fits(() => innerHeight));
	}

	const ed = window.MailfilterEditor.attach(textarea);
	return {
		window, ed, editor,
		resize: async (h) => {
			innerHeight = h;
			window.dispatchEvent(new window.Event('resize'));
			await new Promise((r) => window.setTimeout(r, 50));
		},
	};
}

for (const layout of ['area', 'grows', 'page']) {
	test(`fills the window, less what is above and below (${layout})`, () => {
		const t = load(layout);
		assert.equal(t.editor(), 900 - 100 - 60);
	});

	test(`stays the same when fitted again (${layout})`, async () => {
		const t = load(layout);
		for (let i = 0; i < 5; i++) await t.resize(900);
		assert.equal(t.editor(), 740, 'no shrinking step by step');
	});

	test(`follows the window when it is resized (${layout})`, async () => {
		const t = load(layout);
		await t.resize(600);
		assert.equal(t.editor(), 440);
		await t.resize(1200);
		assert.equal(t.editor(), 1040);
	});
}

test('the same height whichever tab is showing', () => {
	const t = load('area');
	t.ed.showTab('code');
	assert.equal(t.editor(), 740);
});

test('never too small to use', async () => {
	const t = load('area');
	await t.resize(300);
	assert.equal(t.editor(), 240);
});
