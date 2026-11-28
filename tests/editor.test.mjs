// Smoke test of the built editor bundle (editor.min.js) in jsdom: it must
// attach to the textarea, keep it in sync, and report syntax errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

function load(text) {
	const dom = new JSDOM(
		`<form id="f"><textarea id="t" name="_rules"></textarea></form>`,
		{ runScripts: 'outside-only', pretendToBeVisual: true },
	);
	const { window } = dom;
	// jsdom does no layout; give CodeMirror the measuring APIs it expects.
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	window.eval(readFileSync(new URL('../editor.min.js', import.meta.url), 'utf8'));
	const textarea = window.document.getElementById('t');
	textarea.value = text;
	return { window, textarea };
}

test('attaches, hides the textarea and keeps it in sync', () => {
	const { window, textarea } = load('if (/a/)\n{\n  exit\n}\n');
	const ed = window.MailfilterEditor.attach(textarea);
	assert.equal(textarea.style.display, 'none');
	assert.ok(window.document.querySelector('.mailfilter-editor .cm-content'));
	assert.equal(ed.hasErrors(), false);

	ed.view.dispatch({ changes: { from: 0, insert: '# hello\n' } });
	assert.equal(textarea.value, '# hello\nif (/a/)\n{\n  exit\n}\n');
});

test('keeps its class (and so its styling) when focused', async () => {
	const { window, textarea } = load('exit\n');
	const ed = window.MailfilterEditor.attach(textarea);
	ed.view.focus();
	ed.view.contentDOM.dispatchEvent(new window.FocusEvent('focus'));
	await new Promise((r) => window.setTimeout(r, 50));
	// Force an update in which CodeMirror re-applies its attributes.
	ed.view.dispatch({ changes: { from: 0, insert: ' ' } });
	assert.ok(ed.view.dom.classList.contains('mailfilter-editor'), `class is "${ed.view.dom.className}"`);
});

test('reports errors as the text changes', () => {
	const { window, textarea } = load('exit\n');
	const ed = window.MailfilterEditor.attach(textarea);
	assert.equal(ed.hasErrors(), false);
	ed.view.dispatch({ changes: { from: 0, to: ed.view.state.doc.length, insert: 'if (/a/) {\n}\n' } });
	assert.equal(ed.hasErrors(), true);
	ed.focusFirstError();
	assert.equal(ed.view.state.selection.main.head, 9); // at the {
});

test('highlights tokens', () => {
	const { window, textarea } = load('# c\nif (/a/)\n  to "x"\n');
	window.MailfilterEditor.attach(textarea);
	const cls = (c) => window.document.querySelectorAll('.mailfilter-editor .mf-' + c).length;
	assert.ok(cls('comment') >= 1, 'comment');
	assert.ok(cls('keyword') >= 2, 'keywords');
	assert.ok(cls('regexp') >= 1, 'regexp');
	assert.ok(cls('string') >= 1, 'string');
});
