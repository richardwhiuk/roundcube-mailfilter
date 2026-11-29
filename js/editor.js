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
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, undo, redo } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { linter, lintGutter, lintKeymap, forceLinting } from '@codemirror/lint';
import { check, highlight, Lexer } from './maildrop-syntax.js';
import { setFolders, setFolderCreator, foldersKnown, folderExists, onFoldersChange } from './visual/folders.js';
import { folderToInput } from './visual/drafts.js';
import { readVisual, printVisual, printVisualWithPositions } from './visual/model.js';
import { shadowedRules, unreachableRules, combinableRuns, tidy } from './visual/tidy.js';
import { actionParts } from './visual/labels.js';
import { mountVisual } from './visual/view.jsx';
import { mountHistory } from './history/view.jsx';
import { reviewChanges } from './history/review.jsx';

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
	out.push(...missingFolders(doc.toString()));
	if (result.ok) out.push(...shadowedWarnings(doc));
	return out;
}

// Warnings for rules that can never run because an earlier rule always
// catches their mail first (see tidy.js), on the rule's first line.
function shadowedWarnings(doc) {
	const read = readVisual(doc.toString());
	if (!read.ok) return [];
	const shadowed = shadowedRules(read.doc);
	if (!shadowed.size) return [];
	const { positions } = printVisualWithPositions(read.doc);
	const lineOf = (rule) => doc.lineAt(positions.get(rule.id)).number;
	const out = [];
	for (const [id, s] of shadowed) {
		const from = positions.get(id);
		if (from == null || from > doc.length) continue;
		const line = doc.lineAt(from);
		const lines = s.by.map(lineOf);
		const where = lines.length === 1 ? `the rule on line ${lines[0]}` : `the rules on lines ${lines.join(', ')}`;
		const action = s.by[0].children.find((c) => c.kind === 'action');
		const what = action ? actionParts(action.action) : null;
		const does = what ? ` (${what.verb}${what.target ? ' ' + what.target : ''})` : '';
		out.push({
			from,
			to: Math.max(line.to, from + 1),
			severity: 'warning',
			message: s.same
				? `Duplicate: ${where} already does the same for all mail this rule matches${does}, so this rule never runs.`
				: `This rule never runs: ${where} catches all of its mail first${does}.`,
		});
	}
	return out;
}

// Warnings for deliveries to Maildir folders that don't exist: maildrop
// would put the mail in a plain file of that name instead.
function missingFolders(text) {
	if (!foldersKnown()) return [];
	const out = [];
	const lex = new Lexer(text);
	let prev = null;
	for (;;) {
		const t = lex.token();
		if (t.type === 'eof' || t.type === 'error') break;
		if ((prev?.type === 'tokento' || prev?.type === 'tokencc') && (t.type === 'qstring' || t.type === 'sqstring')) {
			const m = /^Maildir(?:\/\.([^/]+?))?\/?$/.exec(t.str);
			if (m && !(t.type === 'qstring' && t.str.includes('$')) && !folderExists(m[1] ?? '')) {
				out.push({
					from: t.from,
					to: t.to,
					severity: 'warning',
					message: `There's no folder “${folderToInput(m[1])}”. maildrop doesn't create folders: mail for it would end up in a file that isn't shown as a folder.`,
				});
			}
		}
		prev = t;
	}
	return out;
}

// Builds the Visual/Code (and History) tab strip and panels (WAI-ARIA tabs
// pattern). History sits at the right-hand end, with the unsaved-changes
// marker just before it.
function buildTabs(withHistory) {
	const el = (tag, attrs = {}, text) => {
		const e = document.createElement(tag);
		for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
		if (text) e.textContent = text;
		return e;
	};
	const wrap = el('div', { class: 'mailfilter-wrap' });
	const list = el('div', { class: 'mailfilter-tabs', role: 'tablist', 'aria-label': 'Editor view' });
	const tabs = {};
	const panels = {};
	const names = [['visual', 'Visual'], ['code', 'Code']];
	if (withHistory) names.push(['history', 'History']);
	for (const [name, label] of names) {
		tabs[name] = el('button', {
			type: 'button', role: 'tab', id: `mailfilter-tab-${name}`, class: `mailfilter-tab mailfilter-tab-${name}`,
			'aria-controls': `mailfilter-panel-${name}`, 'aria-selected': 'false', tabindex: '-1',
		}, label);
		panels[name] = el('div', {
			role: 'tabpanel', id: `mailfilter-panel-${name}`, class: `mailfilter-panel mailfilter-panel-${name}`,
			'aria-labelledby': `mailfilter-tab-${name}`,
		});
		panels[name].hidden = true;
		list.appendChild(tabs[name]);
	}
	// Shown while the rules differ from the saved file: in the tab strip,
	// before History, but hidden from screen readers there (a tablist may
	// only contain tabs). A hidden copy outside it announces the change.
	const mark = el('span', { class: 'mailfilter-dirty', 'aria-hidden': 'true' });
	list.insertBefore(mark, tabs.history ?? null);
	const live = el('span', { class: 'mailfilter-dirty-live', 'aria-live': 'polite' });
	const strip = el('div', { class: 'mailfilter-tabstrip' });
	strip.append(list, live);
	wrap.append(strip, ...Object.values(panels));
	const setDirtyText = (text) => {
		mark.textContent = text;
		live.textContent = text;
	};
	return { wrap, tabs, panels, setDirtyText };
}

/**
 * Replaces a textarea with the editor: a Visual tab (when the rules are
 * simple enough to show visually) and a Code tab.
 *
 * options.serverErrors: [{ line, message }] from a rejected save.
 * options.unsaved: the text shown isn't the saved file (a rejected save),
 *   so it counts as changed until saved.
 * options.onDirtyChange(dirty): called when the rules start or stop
 *   differing from the saved file.
 * options.folders: the folders that exist (Maildir++ names, e.g.
 *   "Shopping.Beer 52"), so missing ones can be flagged; omit if unknown.
 * options.createFolder(name): creates a folder, returning a Promise that
 *   resolves once setFolders() has been called with the new list.
 * options.onOptimizableChange(can): called when optimize() starts or stops
 *   having something to do.
 * options.history: { list(), load(name) } returning Promises of the saved
 *   versions and of one version's text (see js/history/view.jsx); adds the
 *   History tab.
 * options.onRestore(version): called after a version from the History tab
 *   is put in the editor.
 * Returns { view, hasErrors(), focusFirstError(), showTab(name), currentTab(),
 *   isEditing(), isDirty(), savedText(), discard(), replaceText(text, offset),
 *   canOptimize(), optimize() }.
 */
export function attach(textarea, options = {}) {
	const serverField = serverErrorsField(options.serverErrors ?? []);
	if (options.folders) setFolders(options.folders);
	if (options.createFolder) setFolderCreator(options.createFolder);
	const { wrap, tabs, panels, setDirtyText } = buildTabs(!!options.history);
	let docVersion = 0; // bumped on every edit, to know when to re-read

	// The saved text, to tell whether the rules have changed (null: the
	// text shown was never saved).
	const saved = options.unsaved ? null : textarea.value;
	let dirty = null;
	const updateDirty = (text) => {
		const now = saved === null || text !== saved;
		if (now === dirty) return;
		dirty = now;
		setDirtyText(now ? '● Unsaved changes' : '');
		options.onDirtyChange?.(now);
	};

	// Whether optimize() would change anything (see tidy.js): rules that
	// can never run, or neighbouring rules to combine. Checked a moment
	// after edits stop, as it reads the whole file.
	let optimizable = null;
	let optimizeTimer = null;
	const updateOptimizable = () => {
		optimizeTimer = null;
		const r = readVisual(textarea.value);
		const now = r.ok && (unreachableRules(r.doc).length > 0 || combinableRuns(r.doc).length > 0);
		if (now === optimizable) return;
		optimizable = now;
		options.onOptimizableChange?.(now);
	};
	const queueOptimizable = () => {
		clearTimeout(optimizeTimer);
		optimizeTimer = setTimeout(updateOptimizable, 300);
	};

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
					if (u.docChanged) {
						textarea.value = u.state.doc.toString();
						docVersion++;
						updateDirty(textarea.value);
						queueOptimizable();
					}
				}),
			],
		}),
	});

	panels.code.appendChild(view.dom);
	textarea.parentNode.insertBefore(wrap, textarea.nextSibling);
	textarea.style.display = 'none';
	forceLinting(view);
	// Re-check folder warnings when the list of folders changes.
	onFoldersChange(() => forceLinting(view));

	// Shows a position in the code editor.
	const showCode = (offset) => {
		showTab('code');
		const pos = Math.max(0, Math.min(offset ?? 0, view.state.doc.length));
		view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
		view.focus();
	};

	let visualVersion = -1;
	let visualResult = null;
	let visualEditing = false;

	// A visual edit: replace the text with the minimal change, as one undo
	// step. The visual view already shows the result, so don't re-read it.
	const applyVisualText = (text) => {
		const old = view.state.doc.toString();
		let a = 0;
		while (a < old.length && a < text.length && old[a] === text[a]) a++;
		let b = 0;
		while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++;
		if (a === old.length && a === text.length) return;
		view.dispatch({
			changes: { from: a, to: old.length - b, insert: text.slice(a, text.length - b) },
			annotations: isolateHistory.of('full'),
			userEvent: 'input.visual',
		});
		visualVersion = docVersion;
	};

	// Undo/redo from the visual view use the code editor's history, then
	// show the result.
	const historyCommand = (command) => () => {
		command(view);
		if (current === 'visual') refreshVisual();
	};

	const visual = mountVisual(panels.visual, {
		showCode,
		// To mark sections with unsaved changes (null: not known).
		savedText: saved,
		onChange: applyVisualText,
		undo: historyCommand(undo),
		redo: historyCommand(redo),
		setEditing: (on) => { visualEditing = on; },
	});
	const refreshVisual = () => {
		if (visualVersion === docVersion) return visualResult;
		visualResult = readVisual(view.state.doc.toString());
		visualVersion = docVersion;
		visual.update(visualResult);
		tabs.visual.classList.toggle('mailfilter-tab-unavailable', !visualResult.ok);
		tabs.visual.title = visualResult.ok ? '' : visualResult.reason;
		return visualResult;
	};

	// The History tab. Restoring a version is an edit like any other: one
	// undo step, not saved until Save. It shows in the tab used last.
	let lastEditTab = null;
	const historyView = options.history && mountHistory(panels.history, {
		list: options.history.list,
		load: options.history.load,
		currentText: () => view.state.doc.toString(),
		restore(text, version) {
			setText(text);
			showTab(lastEditTab === 'visual' && readVisual(text).ok ? 'visual' : 'code');
			options.onRestore?.(version);
		},
	});

	let current = null;
	function showTab(name, focusTab = false) {
		if (name === 'visual') refreshVisual();
		if (name === 'history' && current !== 'history') historyView.show();
		if (name !== 'history') lastEditTab = name;
		for (const n of Object.keys(tabs)) {
			const on = n === name;
			tabs[n].setAttribute('aria-selected', on ? 'true' : 'false');
			tabs[n].tabIndex = on ? 0 : -1;
			panels[n].hidden = !on;
		}
		current = name;
		// CodeMirror can't measure itself while hidden.
		if (name === 'code') view.requestMeasure();
		if (focusTab) tabs[name].focus();
		fit();
	}

	// Sizes the editor to fill the space it is given, so that only the
	// editor's own content scrolls, not the page around it as well.
	//
	// Skins lay pages out differently (Elastic's form area may or may not
	// have a fixed height), so rather than work out which element limits the
	// height, make the editor as tall as the window, see which enclosing
	// element now overflows and by how much, and take that off. Whatever is
	// above or below the editor (headings, the Save button, a list of
	// problems) is then still visible without scrolling.
	const MIN_HEIGHT = 240;

	function overflow() {
		for (let el = wrap.parentElement; el; el = el.parentElement) {
			const over = el.scrollHeight - el.clientHeight;
			if (over > 1) return over;
		}
		return 0;
	}

	function fit() {
		if (!wrap.isConnected) return;
		const tall = Math.max(MIN_HEIGHT, window.innerHeight);
		wrap.style.setProperty('--mf-height', tall + 'px');
		const height = Math.max(MIN_HEIGHT, tall - overflow());
		wrap.style.setProperty('--mf-height', height + 'px');
		if (current === 'code') view.requestMeasure();
	}

	// Only on events that come from outside: re-fitting whenever something
	// around the editor changes size would react to the editor's own size.
	let fitQueued = false;
	const queueFit = () => {
		if (fitQueued) return;
		fitQueued = true;
		requestAnimationFrame(() => {
			fitQueued = false;
			fit();
		});
	};
	window.addEventListener('resize', queueFit);
	// Fonts and the skin's own scripts can change the layout after this
	// runs; fit again once the page has finished loading.
	if (document.readyState !== 'complete') window.addEventListener('load', queueFit, { once: true });

	for (const name of Object.keys(tabs)) {
		tabs[name].addEventListener('click', () => showTab(name));
		tabs[name].addEventListener('keydown', (e) => {
			const names = Object.keys(tabs);
			let i = names.indexOf(name);
			if (e.key === 'ArrowRight') i = (i + 1) % names.length;
			else if (e.key === 'ArrowLeft') i = (i + names.length - 1) % names.length;
			else if (e.key === 'Home') i = 0;
			else if (e.key === 'End') i = names.length - 1;
			else return;
			e.preventDefault();
			showTab(names[i], true);
		});
	}

	// Start on the visual view if it can show the rules, unless the server
	// reported errors (they are marked in the code view).
	updateDirty(textarea.value);
	updateOptimizable();
	const initial = refreshVisual();
	showTab(initial.ok && !(options.serverErrors ?? []).length ? 'visual' : 'code');
	// Once more after the page has finished laying out.
	queueFit();

	const errors = () => view.state.field(analysisField).result.errors;

	// Replaces the rules as one undo step, and shows offset in the code
	// editor if given.
	function setText(text, offset) {
		applyVisualText(text);
		// The visual view hasn't shown this text yet.
		visualVersion = -1;
		if (current === 'visual') refreshVisual();
		// e.g. Optimize pressed while looking at the history.
		if (current === 'history') historyView.show();
		if (offset != null) showCode(offset);
	}

	return {
		view,
		showTab,
		currentTab: () => current,
		// Whether a form is open in the visual view (its changes aren't in
		// the text until it's confirmed).
		isEditing: () => current === 'visual' && visualEditing,
		isDirty: () => dirty,
		/** The saved rules, or null if not known here (after a rejected save). */
		savedText: () => saved,
		/**
		 * Puts back the saved rules, as one step that Undo can reverse.
		 * Returns false if the saved rules aren't known here (after a
		 * rejected save), when the page must be reloaded instead.
		 */
		discard() {
			if (saved === null) return false;
			view.dispatch({
				changes: { from: 0, to: view.state.doc.length, insert: saved },
				annotations: isolateHistory.of('full'),
				userEvent: 'delete.discard',
			});
			// Re-read, which also closes any open form in the visual view.
			if (current === 'visual') refreshVisual();
			return true;
		},
		/**
		 * Replaces the rules with text, as one step that Undo can reverse
		 * (e.g. a rule added from a message), and shows offset in the
		 * code editor if given.
		 */
		replaceText(text, offset) {
			setText(text, offset);
		},
		canOptimize: () => !!optimizable,
		/**
		 * Removes rules that can never run and combines neighbouring rules
		 * that do the same (see tidy.js), as one step that Undo can
		 * reverse. Returns { ok, message }.
		 */
		optimize() {
			const read = readVisual(view.state.doc.toString());
			if (!read.ok) return { ok: false, message: `The rules can't be optimized: ${read.reason}` };
			const { removed, combined } = tidy(read.doc);
			if (!removed.length && !combined.length) return { ok: true, message: 'There was nothing to optimize.' };
			const out = printVisual(read.doc);
			// The result must still be readable: a last check before using it.
			if (!check(out).ok || !readVisual(out).ok) return { ok: false, message: 'The rules could not be optimized.' };
			setText(out);
			clearTimeout(optimizeTimer);
			updateOptimizable();
			const parts = [];
			if (removed.length) {
				parts.push(`removed ${removed.length} ${removed.length === 1 ? 'rule that could' : 'rules that could'} never run`);
			}
			if (combined.length) {
				const n = combined.reduce((sum, c) => sum + c.rules.length, 0);
				parts.push(`combined ${n} neighbouring rules into ${combined.length}`);
			}
			const summary = parts.join(' and ');
			return {
				ok: true,
				message: `Optimized: ${summary}. Not saved yet: check the changes, then Save (Undo puts them back).`,
			};
		},
		hasErrors: () => errors().length > 0,
		focusFirstError() {
			const first = errors()[0];
			if (first) showCode(first.from);
		},
	};
}

window.MailfilterEditor = { attach, check, setFolders, reviewChanges };
