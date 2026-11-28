// CodeMirror editor for .mailfilter files, with highlighting and live syntax
// checking from maildrop-syntax.js. Built into editor.min.js (npm run build),
// which client.js uses when it is available. The original <textarea> stays
// in the form, hidden, and is kept in sync, so the form posts as before.

import { EditorState, StateField } from '@codemirror/state';
import {
	EditorView, ViewPlugin, Decoration, keymap, lineNumbers,
	highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars,
	drawSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { linter, lintGutter, lintKeymap, forceLinting } from '@codemirror/lint';
import { check, highlight } from './maildrop-syntax.js';

function analyse(text) {
	return { result: check(text), spans: highlight(text) };
}

// The latest analysis of the document.
const analysisField = StateField.define({
	create: (state) => analyse(state.doc.toString()),
	update: (value, tr) => (tr.docChanged ? analyse(tr.newDoc.toString()) : value),
});

// Errors the server reported for the submitted text; dropped on first edit.
function serverErrorsField(errors) {
	return StateField.define({
		create: () => errors,
		update: (value, tr) => (tr.docChanged ? [] : value),
	});
}

const marks = {};
const markFor = (category) =>
	(marks[category] ??= Decoration.mark({ class: 'mf-' + category }));

// Highlights the visible part of the document from the analysis spans.
const highlighter = ViewPlugin.fromClass(class {
	constructor(view) {
		this.decorations = this.build(view);
	}

	update(u) {
		if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view);
	}

	build(view) {
		const { spans } = view.state.field(analysisField);
		const ranges = [];
		// A linear pass is cheap even for a large file (tens of thousands of
		// spans), and handles spans that start above the viewport.
		for (const { from, to } of view.visibleRanges) {
			for (const s of spans) {
				if (s.from >= to) break;
				if (s.to > from) ranges.push(markFor(s.category).range(s.from, s.to));
			}
		}
		return Decoration.set(ranges, true);
	}
}, { decorations: (p) => p.decorations });

function diagnostics(view, serverField) {
	const { result } = view.state.field(analysisField);
	const doc = view.state.doc;
	const out = [];
	const clamp = (n) => Math.max(0, Math.min(n, doc.length));
	const span = (d) => {
		let from = clamp(d.from);
		let to = clamp(d.to);
		if (to <= from) {
			// Zero-width (e.g. end of file): mark the line's last character.
			const line = doc.lineAt(from);
			from = to === line.from ? from : from - 1;
			to = Math.max(to, Math.min(from + 1, line.to));
			from = clamp(from);
		}
		return { from, to };
	};
	for (const e of result.errors) {
		out.push({ ...span(e), severity: 'error', message: e.hint ? `${e.message} ${e.hint}` : e.message });
	}
	for (const w of result.warnings) {
		out.push({ ...span(w), severity: 'warning', message: w.message });
	}
	for (const e of view.state.field(serverField)) {
		if (e.line < 1 || e.line > doc.lines) continue;
		const line = doc.line(e.line);
		out.push({ from: line.from, to: Math.max(line.to, line.from), severity: 'error', message: e.message, source: 'server' });
	}
	return out;
}

/**
 * Replaces a textarea with the editor.
 *
 * options.serverErrors: [{ line, message }] from a rejected save.
 * Returns { view, hasErrors(), focusFirstError() }.
 */
export function attach(textarea, options = {}) {
	const serverField = serverErrorsField(options.serverErrors ?? []);

	const view = new EditorView({
		state: EditorState.create({
			doc: textarea.value,
			extensions: [
				lineNumbers(),
				highlightActiveLineGutter(),
				highlightSpecialChars(),
				history(),
				drawSelection(),
				highlightActiveLine(),
				highlightSelectionMatches(),
				EditorState.tabSize.of(2),
				analysisField,
				serverField,
				highlighter,
				linter((v) => diagnostics(v, serverField), { delay: 250 }),
				lintGutter(),
				keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap, ...lintKeymap]),
				// CodeMirror rewrites the outer element's class attribute
				// (e.g. on focus), so the class must be declared here, not
				// added with classList.
				EditorView.editorAttributes.of({ class: 'mailfilter-editor' }),
				EditorView.contentAttributes.of({
					'aria-label': textarea.getAttribute('aria-label') || 'Mail filter rules',
					spellcheck: 'false',
					autocorrect: 'off',
					autocapitalize: 'off',
				}),
				EditorView.updateListener.of((u) => {
					if (u.docChanged) textarea.value = u.state.doc.toString();
				}),
			],
		}),
	});

	textarea.parentNode.insertBefore(view.dom, textarea.nextSibling);
	textarea.style.display = 'none';
	forceLinting(view);

	const errors = () => view.state.field(analysisField).result.errors;

	return {
		view,
		hasErrors: () => errors().length > 0,
		focusFirstError() {
			const first = errors()[0];
			if (!first) return;
			const pos = Math.min(first.from, view.state.doc.length);
			view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
			view.focus();
		},
	};
}

window.MailfilterEditor = { attach, check };
