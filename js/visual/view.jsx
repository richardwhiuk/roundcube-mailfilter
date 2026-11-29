// The visual view of a .mailfilter file: collapsible sections made from
// top-level comments, rules as cards with their nested rules, a filter box,
// editing (forms for rules, actions and comments; adding from templates;
// deleting) and moving (drag and drop, Move up/down, Move to section).
//
// The model (doc) is edited in place with the operations from model.js;
// after each change the new text goes to the code editor (api.onChange).

import { render } from 'preact';
import Sortable from 'sortablejs';
import { useState, useMemo, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import {
	sections as makeSections, printVisual, printVisualWithPositions, conditionText, actionText, readVisual,
	insertItem, removeItem, updateItem, makeItem, moveItem, moveSection, findItem,
} from './model.js';
import { testParts, joinWord, actionParts, searchText, commentText } from './labels.js';
import { shadowedRules } from './tidy.js';
import { diffLines } from '../history/diff.js';
import {
	FIELDS, fieldOf, matchOptions, changeField, blankTest, blankDraft, subrulesAction, draftActionProblem,
	draftFromRule, draftAction, actionFromDraft, draftProblems, conditionFromDraft, folderToInput,
	folderFromInput, folderInputProblem,
} from './drafts.js';
import {
	foldersKnown, folderExists, folderNames, onFoldersChange, canCreateFolders, createFolder,
} from './folders.js';

// Keys that survive re-reading the text (item ids don't): the heading text,
// numbered if several sections share it.
function sectionKeys(sections) {
	const seen = new Map();
	return sections.map((s) => {
		const text = s.heading.map((c) => c.text).join('\n') || '(top)';
		const n = (seen.get(text) ?? 0) + 1;
		seen.set(text, n);
		return n === 1 ? text : `${text}#${n}`;
	});
}

const ruleCount = (items) => items.filter((i) => i.kind === 'rule').length;

// What a section contains, ignoring layout: its comments, rules and
// actions, in order. Two sections with the same fingerprint do the same.
function itemPrint(item) {
	switch (item.kind) {
	case 'comment': return '#' + item.text;
	case 'action': return actionText(item.action);
	case 'rule': return `if (${conditionText(item.condition)}) {${item.children.map(itemPrint).join('\n')}}`;
	}
	return '';
}
const sectionPrint = (section) => section.items.map(itemPrint).join('\n');

// One item on its own, for lining up a list of items with the saved one:
// a rule's condition and its own actions (not its sub-rules, which are
// lined up in their own list), an action, or a comment. On one line.
function itemFingerprint(item) {
	let s;
	if (item.kind === 'rule') {
		s = 'R ' + conditionText(item.condition) + ' => '
			+ item.children.filter((c) => c.kind === 'action').map((c) => actionText(c.action)).join('; ');
	} else if (item.kind === 'action') {
		s = 'A ' + actionText(item.action);
	} else {
		s = 'C ' + item.text;
	}
	return s.replace(/\n/g, ' ');
}

// Every list of items in a document (a section's items, or a rule's
// children), by a key that survives re-reading: the section's key, then
// the conditions of the rules it is inside. Calls fn(key, items).
function eachList(sectionsOf, keysOf, fn) {
	sectionsOf.forEach((s, n) => {
		const walk = (key, items) => {
			fn(key, items);
			for (const i of items) {
				if (i.kind === 'rule') walk(key + '\u0000' + conditionText(i.condition), i.children);
			}
		};
		walk(keysOf[n], s.items);
	});
}

// The saved file, to compare with: each section's fingerprint by section
// key, and each list's item fingerprints by list key. Null if the saved
// file isn't known or the visual editor can't read it.
function savedPrints(text) {
	if (text == null) return null;
	const r = readVisual(text);
	if (!r.ok) return null;
	const all = makeSections(r.doc);
	const keys = sectionKeys(all);
	const lists = new Map();
	eachList(all, keys, (key, items) => lists.set(key, items.map(itemFingerprint)));
	return { sections: new Map(all.map((s, n) => [keys[n], sectionPrint(s)])), lists };
}

// The ids of items that aren't as saved: in each list, the items that
// don't line up with the saved list's (new, edited, or moved, including
// within the list). Also the ids of rules with such items inside them.
function changedItems(saved, allSections, keys) {
	const changed = new Set();
	const inside = new Set();
	if (!saved) return { changed, inside };
	eachList(allSections, keys, (key, items) => {
		const was = saved.lists.get(key) ?? [];
		const now = items.map(itemFingerprint);
		const d = diffLines(was.length ? was.join('\n') + '\n' : '', now.length ? now.join('\n') + '\n' : '');
		for (const line of d) {
			if (line.type === 'add') changed.add(items[line.b - 1].id);
		}
	});
	const mark = (item) => {
		if (item.kind !== 'rule') return changed.has(item.id);
		let any = false;
		for (const c of item.children) any = mark(c) || any;
		if (any) inside.add(item.id);
		return any || changed.has(item.id);
	};
	allSections.forEach((s) => s.items.forEach(mark));
	return { changed, inside };
}

// The "● Unsaved" mark on an item's card.
function UnsavedMark({ ctx, id, collapsed }) {
	if (ctx.changed.has(id)) return <span class="mf-item-dirty" title="This has unsaved changes.">● Unsaved</span>;
	if (collapsed && ctx.changedInside.has(id)) {
		return <span class="mf-item-dirty" title="Something inside this rule has unsaved changes.">● Unsaved inside</span>;
	}
	return null;
}

// The card's tint: red for a problem with it, else amber for unsaved changes.
function tint(ctx, id, problem) {
	if (problem) return ' mf-tint-problem';
	return ctx.changed.has(id) ? ' mf-tint-unsaved' : '';
}
const stop = (fn) => (e) => {
	e.stopPropagation();
	fn(e);
};

function Chevron({ open }) {
	return <span class={'mf-chevron' + (open ? ' mf-open' : '')} aria-hidden="true">▸</span>;
}

// Small icon buttons on cards, shown on hover or keyboard focus.
function Tools({ children }) {
	return <span class="mf-tools">{children}</span>;
}

function Tool({ label, icon, onClick, cls = '' }) {
	return (
		<button type="button" class={'mf-tool ' + cls} title={label} aria-label={label} onClick={stop(onClick)}>
			<span aria-hidden="true">{icon}</span>
		</button>
	);
}

function Condition({ condition }) {
	const out = [];
	condition.tests.forEach((t, n) => {
		if (n) out.push(<span class="mf-join"> {joinWord(condition)} </span>);
		testParts(t).forEach((p, k) => {
			if (k) out.push(' ');
			out.push(<span class={'mf-' + p.role}>{p.text}</span>);
		});
	});
	return <span class="mf-condition">{out}</span>;
}

function Action({ action, otherwise }) {
	const p = actionParts(action);
	return (
		<>
			<span class={'mf-action-chip mf-action-' + p.kind}>
				{otherwise && <span class="mf-otherwise">otherwise </span>}
				<span class="mf-verb">{p.kind === 'discard' ? p.verb : '→ '}</span>
				{p.kind === 'forward' && <span class="mf-verb">forward to </span>}
				{p.target && <span class="mf-target">{p.target}</span>}
			</span>
			{action.type === 'folder' && !folderExists(action.folder) && (
				<>
					{' '}
					<span class="mf-missing" title={MISSING_FOLDER}>no such folder</span>
				</>
			)}
		</>
	);
}

const MISSING_FOLDER = "maildrop doesn't create folders: mail for a folder that doesn't exist ends up in a file that isn't shown as a folder.";

// Under the folder field: a warning, with a button to create the folder.
function MissingFolder({ name }) {
	const [state, setState] = useState(null); // null, 'creating', or an error message
	if (!foldersKnown() || folderExists(name)) return null;
	const create = () => {
		setState('creating');
		createFolder(name).then(() => setState(null), (e) => setState(e?.message || 'The folder could not be created.'));
	};
	return (
		<div class="mf-warning" role="status">
			<span>There's no folder “{folderToInput(name)}”. {MISSING_FOLDER}</span>
			{canCreateFolders() && (
				<button type="button" class="btn btn-secondary button mf-create-folder" disabled={state === 'creating'} onClick={create}>
					{state === 'creating' ? 'Creating…' : 'Create folder'}
				</button>
			)}
			{state && state !== 'creating' && <div class="mf-problem">{state}</div>}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Forms

// Enter confirms and Escape cancels, inside any form. Enter must not reach
// Roundcube's own <form>, which would submit the page.
function formKeys(onDone, onCancel) {
	return (e) => {
		if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') {
			e.preventDefault();
			onDone();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			onCancel();
		}
	};
}

function useAutofocus() {
	const ref = useRef(null);
	useEffect(() => {
		const el = ref.current?.querySelector('input:not([type=checkbox]), textarea, select');
		if (el) {
			el.focus();
			if (el.select) el.select();
		}
	}, []);
	return ref;
}

let uid = 0;
const useId = () => useMemo(() => 'mf-f' + ++uid, []);

function Problem({ id, text }) {
	return text ? <div class="mf-problem" id={id} role="alert">{text}</div> : null;
}

function TestRow({ test, problem, showProblem, onChange, onRemove, canRemove, first, op }) {
	const id = useId();
	const field = fieldOf(test);
	// onChange takes an update function, applied to the latest state (two
	// changes before a re-render must not undo each other).
	const set = (fields) => onChange((t) => ({ ...t, ...fields }));
	const valueLabel = test.type === 'sentTo' ? 'Email address'
		: test.type === 'pattern' || test.match === 'regex' ? 'Pattern' : 'Value';
	const placeholder = test.type === 'sentTo' || test.match === 'address' ? 'name@example.com'
		: ['domain', 'domainOrSub', 'subdomain', 'endsWith'].includes(test.match) ? 'example.com'
			: test.type === 'pattern' || test.match === 'regex' ? 'regular expression' : 'text';
	const value = test.type === 'sentTo' ? test.address : test.type === 'pattern' ? test.pattern : test.value;
	const setValue = (v) => onChange((t) => ({
		...t, ...(t.type === 'sentTo' ? { address: v } : t.type === 'pattern' ? { pattern: v } : { value: v }),
	}));
	const bad = showProblem && problem;
	return (
		<div class="mf-test-row">
			<span class="mf-test-lead">{first ? 'If' : op === 'or' ? 'or' : 'and'}</span>
			<label class="mf-not-toggle">
				<input type="checkbox" checked={test.negate} onChange={(e) => set({ negate: e.currentTarget.checked })} />
				not
			</label>
			<select class="form-control custom-select mf-field-select" aria-label="Field" value={field}
				onChange={(e) => {
					const v = e.currentTarget.value;
					onChange((t) => changeField(t, v));
				}}>
				{FIELDS.map((f) => <option value={f.id}>{f.label}</option>)}
			</select>
			{field === '@other' && (
				<input class="form-control mf-header-input" aria-label="Header name" placeholder="Header-Name"
					value={test.header} onInput={(e) => set({ header: e.currentTarget.value })} />
			)}
			{test.type === 'header' && (
				<select class="form-control custom-select mf-match-select" aria-label="Match" value={test.match}
					onChange={(e) => set({ match: e.currentTarget.value })}>
					{matchOptions(test).map(([v, l]) => <option value={v}>{l}</option>)}
				</select>
			)}
			{test.type === 'pattern' && (
				<select class="form-control custom-select mf-flags-select" aria-label="Look in" value={test.flags}
					onChange={(e) => set({ flags: e.currentTarget.value })}>
					<option value="">headers</option>
					<option value="b">body</option>
					<option value="hb">headers and body</option>
					{!['', 'b', 'hb'].includes(test.flags) && <option value={test.flags}>flags :{test.flags}</option>}
				</select>
			)}
			<input class={'form-control mf-value-input' + (bad ? ' is-invalid' : '')} aria-label={valueLabel}
				placeholder={placeholder} value={value} aria-invalid={bad ? 'true' : 'false'}
				aria-describedby={bad ? id : undefined} spellcheck="false"
				onInput={(e) => setValue(e.currentTarget.value)} />
			{canRemove && <Tool label="Remove this condition" icon="✕" onClick={onRemove} />}
			{bad && <Problem id={id} text={problem} />}
		</div>
	);
}

// What to do with matching mail. allowSubrules offers "Sort further with
// sub-rules" (new rules); allowNone offers "Carry on with the rules below"
// (the "otherwise" of a rule with sub-rules).
function ActionFields({ action, problem, showProblem, onChange, lead = 'Then', label = 'Action', allowSubrules, allowNone }) {
	const id = useId();
	const bad = showProblem && problem;
	return (
		<div class="mf-action-fields">
			<span class="mf-test-lead">{lead}</span>
			<select class="form-control custom-select mf-action-select" aria-label={label} value={action.type}
				onChange={(e) => {
					const type = e.currentTarget.value;
					onChange((prev) => (type === 'subrules' ? subrulesAction(prev)
						: type === 'folder' ? { type, folderInput: '' }
							: type === 'forward' ? { type, address: '' } : { type }));
				}}>
				{allowNone && <option value="none">Carry on with the rules below</option>}
				<option value="folder">Move to folder</option>
				<option value="forward">Forward to</option>
				<option value="discard">Discard</option>
				{allowSubrules && <option value="subrules">Sort further with sub-rules</option>}
			</select>
			{action.type === 'folder' && (
				<input class={'form-control mf-folder-input' + (bad ? ' is-invalid' : '')} aria-label="Folder"
					list="mf-folders" placeholder="Folder/Subfolder" value={action.folderInput}
					aria-invalid={bad ? 'true' : 'false'} aria-describedby={bad ? id : undefined}
					onInput={(e) => {
						const v = e.currentTarget.value;
						onChange((a) => ({ ...a, folderInput: v }));
					}} />
			)}
			{action.type === 'folder' && !folderInputProblem(action.folderInput) && (
				<MissingFolder name={folderFromInput(action.folderInput)} />
			)}
			{action.type === 'forward' && (
				<input class={'form-control mf-address-input' + (bad ? ' is-invalid' : '')} aria-label="Forward to address"
					placeholder="name@example.com" value={action.address} aria-invalid={bad ? 'true' : 'false'}
					aria-describedby={bad ? id : undefined}
					onInput={(e) => {
						const v = e.currentTarget.value;
						onChange((a) => ({ ...a, address: v }));
					}} />
			)}
			{bad && <Problem id={id} text={problem} />}
		</div>
	);
}

function Buttons({ onDone, onCancel, doneLabel = 'Done', onDelete }) {
	return (
		<div class="mf-form-buttons">
			<button type="button" class="btn btn-primary button mainaction mf-done" onClick={onDone}>{doneLabel}</button>
			<button type="button" class="btn btn-secondary button mf-cancel" onClick={onCancel}>Cancel</button>
			{onDelete && <button type="button" class="btn btn-danger button mf-delete" onClick={onDelete}>Delete</button>}
		</div>
	);
}

function RuleEditor({ initial, isNew, onDone, onCancel }) {
	const [d, setD] = useState(initial);
	const [submitted, setSubmitted] = useState(false);
	const ref = useAutofocus();
	const problems = draftProblems(d);
	const done = () => {
		setSubmitted(true);
		if (!problems.any) onDone(d);
	};
	// All updates are functions of the latest state (see TestRow).
	const setTest = (n, fn) => setD((p) => ({ ...p, tests: p.tests.map((x, k) => (k === n ? fn(x) : x)) }));
	return (
		<div class="mf-editor" role="group" aria-label={isNew ? 'New rule' : 'Edit rule'} ref={ref}
			onKeyDown={formKeys(done, onCancel)}>
			{d.tests.map((t, n) => (
				<TestRow test={t} first={n === 0} op={d.op} problem={problems.tests[n]} showProblem={submitted}
					canRemove={d.tests.length > 1} onChange={(fn) => setTest(n, fn)}
					onRemove={() => setD((p) => ({ ...p, tests: p.tests.filter((_, k) => k !== n) }))} />
			))}
			<div class="mf-test-add">
				<button type="button" class="btn btn-secondary button mf-add-test"
					onClick={() => setD((p) => ({ ...p, tests: [...p.tests, blankTest('From', 'domain')] }))}>
					+ Add condition
				</button>
				{d.tests.length > 1 && (
					<select class="form-control custom-select mf-op-select" aria-label="Combine conditions" value={d.op}
						onChange={(e) => {
							const v = e.currentTarget.value;
							setD((p) => ({ ...p, op: v }));
						}}>
						<option value="and">All conditions must match</option>
						<option value="or">Any condition may match</option>
					</select>
				)}
			</div>
			{d.action && (
				<ActionFields action={d.action} problem={d.action.type === 'subrules' ? null : problems.action}
					showProblem={submitted} allowSubrules={isNew}
					onChange={(fn) => setD((p) => ({ ...p, action: fn(p.action) }))} />
			)}
			{d.action?.type === 'subrules' && (
				<>
					<ActionFields action={d.action.otherwise} problem={problems.action} showProblem={submitted}
						lead="Otherwise" label="Otherwise" allowNone
						onChange={(fn) => setD((p) => ({ ...p, action: { ...p.action, otherwise: fn(p.action.otherwise) } }))} />
					<p class="mf-hint">After adding this rule, you'll add its sub-rules. “Otherwise” is for mail none of them match.</p>
				</>
			)}
			<Buttons onDone={done} onCancel={onCancel} doneLabel={isNew ? 'Add rule' : 'Done'} />
		</div>
	);
}

function ActionEditor({ initial, onDone, onCancel }) {
	const [a, setA] = useState(initial);
	const [submitted, setSubmitted] = useState(false);
	const ref = useAutofocus();
	const problem = draftActionProblem(a);
	const done = () => {
		setSubmitted(true);
		if (!problem) onDone(a);
	};
	return (
		<div class="mf-editor" role="group" aria-label="Edit action" ref={ref} onKeyDown={formKeys(done, onCancel)}>
			<ActionFields action={a} problem={problem} showProblem={submitted} onChange={(fn) => setA((p) => fn(p))} />
			<Buttons onDone={done} onCancel={onCancel} />
		</div>
	);
}

// Edits one comment line, or a section heading (several lines).
function CommentEditor({ lines, multiline, onDone, onCancel, label, isNew }) {
	const [text, setText] = useState(lines.join('\n'));
	const [submitted, setSubmitted] = useState(false);
	const ref = useAutofocus();
	const id = useId();
	const parts = text.split('\n').map((l) => l.trim()).filter(Boolean);
	const problem = parts.length === 0 ? 'Enter some text, or delete it instead.' : null;
	const done = () => {
		setSubmitted(true);
		if (!problem) onDone(parts);
	};
	const bad = submitted && problem;
	return (
		<div class="mf-editor mf-comment-editor" role="group" aria-label={label} ref={ref} onKeyDown={formKeys(done, onCancel)}>
			{multiline
				? (
					<textarea class="form-control" rows={Math.max(1, lines.length)} aria-label={label} value={text}
						aria-invalid={bad ? 'true' : 'false'} aria-describedby={bad ? id : undefined}
						onInput={(e) => setText(e.currentTarget.value)} />
				)
				: (
					<input class="form-control" aria-label={label} value={text} aria-invalid={bad ? 'true' : 'false'}
						aria-describedby={bad ? id : undefined} onInput={(e) => setText(e.currentTarget.value)} />
				)}
			{bad && <Problem id={id} text={problem} />}
			<Buttons onDone={done} onCancel={onCancel} doneLabel={isNew ? 'Add' : 'Done'} />
		</div>
	);
}

// ---------------------------------------------------------------------------
// Drag and drop

// Makes a list sortable by dragging (SortableJS). SortableJS moves DOM nodes
// itself, which Preact wouldn't expect, so when a drag ends the node is put
// back where it was and onDrop(itemEl, listEl, beforeEl) applies the move to
// the model instead; Preact then re-renders from the model.
function useSortable(el, { group, handle, draggable, disabled, onDrop }) {
	const drop = useRef(onDrop);
	drop.current = onDrop;
	const instance = useRef(null);
	// Layout effects, so a list is draggable as soon as it is shown.
	useLayoutEffect(() => {
		if (!el) return undefined;
		let origin = null;
		const root = () => el.closest('.mf-visual');
		const s = Sortable.create(el, {
			group,
			handle,
			draggable,
			disabled: !!disabled,
			animation: 150,
			fallbackOnBody: true,
			swapThreshold: 0.65,
			emptyInsertThreshold: 10,
			ghostClass: 'mf-drag-ghost',
			chosenClass: 'mf-drag-chosen',
			dragClass: 'mf-drag-moving',
			onStart(e) {
				origin = { parent: e.from, next: e.item.nextSibling };
				root()?.classList.add('mf-dragging');
			},
			onEnd(e) {
				root()?.classList.remove('mf-dragging');
				const item = e.item;
				const list = item.parentNode;
				let before = item.nextElementSibling;
				while (before && !before.dataset.id && !before.dataset.key) before = before.nextElementSibling;
				const moved = !(list === origin.parent && item.nextSibling === origin.next);
				origin.parent.insertBefore(item, origin.next);
				if (moved) drop.current(item, list, before);
			},
		});
		instance.current = s;
		return () => {
			s.destroy();
			instance.current = null;
		};
	}, [el]);
	useLayoutEffect(() => {
		instance.current?.option('disabled', !!disabled);
	});
}

// A list of items that rules, actions and comments can be dragged into.
// parentId: the rule it belongs to (null at the top level); sectionKey: the
// section (top level); zone: 'first' for the drop zone of a rule without
// sub-rules (drops become its first sub-rule), 'end' for a collapsed
// section's drop zone.
function ItemList({ cls, parentId, sectionKey, zone, ctx, children }) {
	const [el, setEl] = useState(null);
	useSortable(el, {
		group: 'mf-items',
		handle: '.mf-handle',
		draggable: '.mf-draggable',
		disabled: ctx.dragDisabled,
		onDrop: (item, list, before) => ctx.dropItem(item.dataset.id, list, before?.dataset.id ?? null),
	});
	return (
		<ul class={cls} ref={setEl} data-parent={parentId ?? ''} data-section={sectionKey ?? ''} data-zone={zone ?? ''}>
			{children}
		</ul>
	);
}

function Handle({ cls = 'mf-handle' }) {
	return <span class={cls} title="Drag to move" aria-hidden="true">⠿</span>;
}

// Keys on a card: Enter edits, Alt+Up/Down moves.
function cardKeys(ctx, item, onEdit) {
	return (e) => {
		if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
			e.preventDefault();
			e.stopPropagation();
			ctx.moveBy(item, e.key === 'ArrowUp' ? -1 : 1);
		} else if (e.key === 'Enter' && e.target === e.currentTarget) {
			e.preventDefault();
			onEdit();
		}
	};
}

function MoveTools({ ctx, item }) {
	return (
		<>
			<Tool label="Move up (Alt+↑)" icon="↑" onClick={() => ctx.moveBy(item, -1)} />
			<Tool label="Move down (Alt+↓)" icon="↓" onClick={() => ctx.moveBy(item, 1)} />
			<Tool label="Move to section…" icon="⇥" onClick={() => ctx.openMoveMenu(item.id)} />
		</>
	);
}

// A rule in words, for explanations: “From domain is example.com” → Move to Shopping.
function ruleInWords(rule) {
	const tests = rule.condition.tests.map((t) => testParts(t).map((p) => p.text).join(' ')).join(` ${joinWord(rule.condition)} `);
	const action = rule.children.find((c) => c.kind === 'action');
	const a = action ? actionParts(action.action) : null;
	return `“${tests}”` + (a ? ` → ${a.verb}${a.target ? ' ' + a.target : ''}` : '');
}

// Why an item never runs: after an action at the same level ("never
// reached"), or an earlier rule always catches its mail first ("duplicate"
// if that rule does the same, else "never runs").
function Unreachable({ ctx, id }) {
	if (ctx.unreachable.has(id)) {
		return (
			<span class="mf-unreachable"
				title="An earlier action at this level already delivers or discards the mail, so this never runs.">
				never reached
			</span>
		);
	}
	const s = ctx.shadowed.get(id);
	if (!s) return null;
	const by = s.by.map(ruleInWords).join('; ');
	const title = s.same
		? `Duplicate: an earlier rule already does this for all its mail, so this one never runs. ${by}`
		: `Never runs: an earlier rule catches all its mail first and does something else with it. ${by}`;
	return (
		<span class={'mf-unreachable mf-shadowed' + (s.same ? ' mf-duplicate' : '')} title={title} aria-label={title}>
			{s.same ? 'duplicate' : 'never runs'}
		</span>
	);
}

// Alerts (folders that don't exist, rules that never run) are counted for
// each item including everything inside it, so collapsed rules and
// sections can show what they hide.
const NO_ALERTS = { missing: 0, unreachable: 0, shadowed: 0, duplicate: 0 };
const addAlerts = (a, b) => ({
	missing: a.missing + b.missing,
	unreachable: a.unreachable + b.unreachable,
	shadowed: a.shadowed + b.shadowed,
	duplicate: a.duplicate + b.duplicate,
});
const alertTotal = (a) => a.missing + a.unreachable + a.shadowed + a.duplicate;

function describeAlerts(a) {
	const parts = [];
	if (a.missing) parts.push(`${a.missing} ${a.missing === 1 ? "folder that doesn't" : "folders that don't"} exist`);
	if (a.unreachable) parts.push(`${a.unreachable} ${a.unreachable === 1 ? 'rule that is' : 'rules that are'} never reached`);
	if (a.shadowed) parts.push(`${a.shadowed} ${a.shadowed === 1 ? 'rule that never runs' : 'rules that never run'} (an earlier rule catches their mail)`);
	if (a.duplicate) parts.push(`${a.duplicate} duplicate ${a.duplicate === 1 ? 'rule' : 'rules'}`);
	return parts.join(', ');
}

function AlertBadge({ alerts }) {
	if (!alertTotal(alerts)) return null;
	const text = describeAlerts(alerts);
	return <span class="mf-alert-count" title={text} aria-label={text}>⚠ {alertTotal(alerts)}</span>;
}

// "Move to section…": a list of the sections to move an item to.
function SectionMenu({ ctx, id }) {
	const ref = useAutofocus();
	return (
		<div class="mf-picker mf-section-menu" role="group" aria-label="Move to section" ref={ref}
			onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); ctx.closeMoveMenu(); } }}>
			<div class="mf-picker-title">Move to the end of section:</div>
			<ul>
				{ctx.sectionList.map(({ key, title }) => (
					<li><button type="button" class="mf-picker-item" onClick={() => ctx.moveToSection(id, key)}>{title}</button></li>
				))}
			</ul>
			<button type="button" class="btn btn-secondary button mf-cancel" onClick={ctx.closeMoveMenu}>Cancel</button>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Items

function Item({ item, ctx, otherwise }) {
	const editing = ctx.editing;
	const menu = ctx.moveMenu === item.id && <SectionMenu ctx={ctx} id={item.id} />;
	if (item.kind === 'comment') {
		if (editing?.kind === 'comment' && editing.id === item.id) {
			return (
				<li><CommentEditor lines={[commentText(item.text)]} label="Edit comment"
					onCancel={ctx.cancel} onDone={(lines) => ctx.saveComment(item, lines)} /></li>
			);
		}
		const edit = () => ctx.edit({ kind: 'comment', id: item.id });
		return (
			<li class="mf-draggable" data-id={item.id}>
				<div class={'mf-comment-row mf-card' + tint(ctx, item.id, false)} tabIndex={0} onClick={edit} onKeyDown={cardKeys(ctx, item, edit)}>
					<Handle />
					<span class="mf-comment-text">{commentText(item.text)}</span>
					<UnsavedMark ctx={ctx} id={item.id} />
					<Tools>
						<Tool label="Edit comment" icon="✎" onClick={edit} />
						<MoveTools ctx={ctx} item={item} />
						<Tool label="Delete comment" icon="🗑" cls="mf-tool-delete" onClick={() => ctx.remove(item.id)} />
					</Tools>
				</div>
				{menu}
			</li>
		);
	}
	if (item.kind === 'action') {
		if (editing?.kind === 'action' && editing.id === item.id) {
			return (
				<li><ActionEditor initial={draftAction(item.action)} onCancel={ctx.cancel}
					onDone={(a) => ctx.saveAction(item, a)} /></li>
			);
		}
		const edit = () => ctx.edit({ kind: 'action', id: item.id });
		return (
			<li class="mf-draggable" data-id={item.id}>
				<div class={'mf-action-row mf-card' + tint(ctx, item.id, alertTotal(ctx.alerts.get(item.id) ?? NO_ALERTS) > 0)}
					tabIndex={0} onClick={edit} onKeyDown={cardKeys(ctx, item, edit)}>
					<Handle />{' '}
					<Action action={item.action} otherwise={otherwise} />
					<Unreachable ctx={ctx} id={item.id} />
					<UnsavedMark ctx={ctx} id={item.id} />
					<Tools>
						<Tool label="Edit action" icon="✎" onClick={edit} />
						<MoveTools ctx={ctx} item={item} />
						<Tool label="Delete action" icon="🗑" cls="mf-tool-delete" onClick={() => ctx.remove(item.id)} />
						<Tool label="Show in the code editor" icon="</>" cls="mf-show-code" onClick={() => ctx.showCode(ctx.positions.get(item.id))} />
					</Tools>
				</div>
				{menu}
			</li>
		);
	}
	return <Rule item={item} ctx={ctx} />;
}

function Rule({ item, ctx }) {
	const { children } = item;
	const editing = ctx.editing;
	const inserting = ctx.insertionIn(item.id);
	const inline = children.length === 1 && children[0].kind === 'action' && !inserting;
	const open = !ctx.collapsedRules.has(item.id) || inserting;
	const isEditing = editing?.kind === 'rule' && editing.id === item.id;
	const edit = () => ctx.edit({ kind: 'rule', id: item.id });
	// A problem with the rule itself, or with the action shown on its card.
	const problem = ctx.unreachable.has(item.id) || ctx.shadowed.has(item.id)
		|| (inline && alertTotal(ctx.alerts.get(children[0].id) ?? NO_ALERTS) > 0);

	const card = isEditing
		? (
			<RuleEditor initial={draftFromRule(item)} onCancel={ctx.cancel}
				onDone={(d) => ctx.saveRule(item, d)} />
		)
		: (
			<div class={'mf-rule-row mf-card' + tint(ctx, item.id, problem)} tabIndex={0} onClick={edit} onKeyDown={cardKeys(ctx, item, edit)}>
				<div class="mf-rule-line">
					<Handle />
					{!inline && children.length > 0
						? (
							<button type="button" class="mf-toggle" aria-expanded={open ? 'true' : 'false'}
								aria-label={open ? 'Collapse rule' : 'Expand rule'} onClick={stop(() => ctx.toggleRule(item.id))}>
								<Chevron open={open} />
							</button>
						)
						: <span class="mf-spacer" />}
					<span class="mf-if">If</span>{' '}
					<Condition condition={item.condition} />
					{!inline && !open && <span class="mf-hidden-count">{children.length} inside</span>}
					{!inline && !open && (
						<AlertBadge alerts={children.map((c) => ctx.alerts.get(c.id) ?? NO_ALERTS).reduce(addAlerts, NO_ALERTS)} />
					)}
					<Unreachable ctx={ctx} id={item.id} />
					<UnsavedMark ctx={ctx} id={item.id} collapsed={!inline && !open} />
					<Tools>
						<Tool label="Edit rule" icon="✎" onClick={edit} />
						<Tool label="Add a sub-rule" icon="＋" onClick={() => ctx.addSubRule(item)} />
						<MoveTools ctx={ctx} item={item} />
						<Tool label="Delete rule" icon="🗑" cls="mf-tool-delete" onClick={() => ctx.remove(item.id)} />
						<Tool label="Show in the code editor" icon="</>" cls="mf-show-code" onClick={() => ctx.showCode(ctx.positions.get(item.id))} />
					</Tools>
				</div>
				{inline && ' '}
				{inline && (
					<div class="mf-rule-then">
						<Action action={children[0].action} />
					</div>
				)}
				{children.length === 0 && !inserting && <div class="mf-rule-then mf-no-action">Does nothing</div>}
			</div>
		);

	return (
		<li class="mf-rule mf-draggable" data-id={item.id}>
			{card}
			{ctx.moveMenu === item.id && <SectionMenu ctx={ctx} id={item.id} />}
			{!inline && open && (children.length > 0 || inserting) && (
				<ItemList cls="mf-items mf-children" parentId={item.id} ctx={ctx}>
					{ctx.list(children, item.id, (c, n) => (
						<Item key={c.id} item={c} ctx={ctx}
							otherwise={c.kind === 'action' && children.slice(0, n).some((x) => x.kind === 'rule')} />
					))}
				</ItemList>
			)}
			{/* A rule without sub-rules: a thin zone, just under the card, to
			    drop a rule into as its first sub-rule. */}
			{(inline || children.length === 0) && !inserting && !isEditing && (
				<ItemList cls="mf-drop-zone" parentId={item.id} zone="first" ctx={ctx} />
			)}
		</li>
	);
}

function Section({ section, sectionKey, open, onToggle, ctx, filtering }) {
	const { heading, items } = section;
	const n = ruleCount(items);
	const editing = ctx.editing;
	const editingHeading = editing?.kind === 'heading' && editing.key === sectionKey;
	const showItems = open || heading.length === 0;
	const sectionAlerts = items.map((i) => ctx.alerts.get(i.id) ?? NO_ALERTS).reduce(addAlerts, NO_ALERTS);
	const headingTint = alertTotal(sectionAlerts) > 0 ? ' mf-tint-problem'
		: ctx.changedSections.has(sectionKey) ? ' mf-tint-unsaved' : '';
	return (
		<section class={'mf-section' + (heading.length ? ' mf-section-movable' : '')} data-key={sectionKey}>
			{heading.length > 0 && (editingHeading
				? (
					<CommentEditor multiline lines={heading.map((c) => commentText(c.text))} label="Edit section heading"
						onCancel={ctx.cancel} onDone={(lines) => ctx.saveHeading(heading, lines, sectionKey)} />
				)
				: (
					<h3 class={'mf-section-heading' + headingTint}
						onKeyDown={(e) => {
							if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
								e.preventDefault();
								ctx.moveSectionBy(sectionKey, e.key === 'ArrowUp' ? -1 : 1);
							}
						}}>
						<Handle cls="mf-handle mf-section-handle" />
						<button type="button" class="mf-section-toggle" aria-expanded={open ? 'true' : 'false'} onClick={onToggle}>
							<Chevron open={open} />
							<span class="mf-section-title">
								{heading.map((c) => <span class="mf-section-line">{commentText(c.text)}</span>)}
							</span>
							<span class="mf-count">{n === 0 ? 'empty' : n === 1 ? '1 rule' : `${n} rules`}</span>
							{ctx.changedSections.has(sectionKey) && (
								<span class="mf-section-dirty" title="This section has unsaved changes.">● Unsaved</span>
							)}
							<AlertBadge alerts={sectionAlerts} />
						</button>
						<Tools>
							<Tool label="Edit section heading" icon="✎" onClick={() => ctx.edit({ kind: 'heading', key: sectionKey })} />
							<Tool label="Move section up (Alt+↑)" icon="↑" onClick={() => ctx.moveSectionBy(sectionKey, -1)} />
							<Tool label="Move section down (Alt+↓)" icon="↓" onClick={() => ctx.moveSectionBy(sectionKey, 1)} />
							<Tool label="Delete section heading (keeps its rules)" icon="🗑" cls="mf-tool-delete"
								onClick={() => ctx.removeAll(heading.map((c) => c.id))} />
							<Tool label="Show in the code editor" icon="</>" cls="mf-show-code" onClick={() => ctx.showCode(ctx.positions.get(heading[0].id))} />
						</Tools>
					</h3>
				))}
			{showItems
				? (
					<ItemList cls="mf-items" sectionKey={sectionKey} ctx={ctx}>
						{ctx.list(items, null, (item) => <Item key={item.id} item={item} ctx={ctx} />, sectionKey)}
					</ItemList>
				)
				// Collapsed: a thin zone under the heading, to drop items at
				// the end of the section.
				: <ItemList cls="mf-drop-zone" sectionKey={sectionKey} zone="end" ctx={ctx} />}
			{showItems && !filtering && !ctx.insertionAt(sectionKey) && (
				<button type="button" class="mf-add-rule" onClick={() => ctx.addRule(section, sectionKey)}>+ Add rule</button>
			)}
		</section>
	);
}

function Unsupported({ result, showCode }) {
	return (
		<div class="mf-unsupported" role="status">
			<p>{result.reason}</p>
			<p>The visual editor can't show these rules, so use the Code tab to edit them.</p>
			<button type="button" class="btn btn-secondary button" onClick={() => showCode(result.offset)}>
				Show line {result.line} in the code editor
			</button>
		</div>
	);
}

// ---------------------------------------------------------------------------
// The view

function VisualView({ result, api }) {
	const [query, setQuery] = useState('');
	const [filter, setFilter] = useState('');
	const [openSections, setOpenSections] = useState(() => new Set());
	const [collapsedRules, setCollapsedRules] = useState(() => new Set());
	// What is being edited: null, or { kind: 'rule'|'action'|'comment', id },
	// { kind: 'heading', key }, { kind: 'new', where, draft },
	// { kind: 'newSection' }. where = { parentId, index, sectionKey? }.
	const [editing, setEditing] = useState(null);
	const [version, setVersion] = useState(0);
	const [error, setError] = useState(null);
	const [moveMenu, setMoveMenu] = useState(null); // item id with "Move to section" open
	const [status, setStatus] = useState(''); // announced to screen readers
	const [problemsOnly, setProblemsOnly] = useState(false); // show only items with alerts
	const [focusAfter, setFocusAfter] = useState(null); // { id } or { key } to focus after a move
	const [sectionsEl, setSectionsEl] = useState(null);
	const viewRef = useRef(null);
	const timer = useRef(null);

	// Debounce the filter box: filtering ~800 rules on every key is wasteful.
	useEffect(() => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setFilter(query.trim().toLowerCase()), 150);
		return () => clearTimeout(timer.current);
	}, [query]);

	// A new reading of the text (code edits, undo) replaces the items, so any
	// open form refers to items that no longer exist.
	// (Not on first render: that would close a form opened straight away.)
	const shownResult = useRef(result);
	useLayoutEffect(() => {
		if (shownResult.current !== result) {
			shownResult.current = result;
			setEditing(null);
		}
	}, [result]);

	// Tell the page whether a form is open (Save waits for it).
	// A layout effect, so it is up to date as soon as the form shows.
	useLayoutEffect(() => api.setEditing(!!editing), [editing]);

	const doc = result.ok ? result.doc : null;
	const positions = useMemo(() => (doc ? printVisualWithPositions(doc).positions : new Map()), [doc, version]);
	const allSections = useMemo(() => (doc ? makeSections(doc) : []), [doc, version]);
	const keys = useMemo(() => sectionKeys(allSections), [allSections]);
	// Sections that differ from the saved file: changed, new, or renamed.
	const saved = useMemo(() => savedPrints(api.savedText), [api.savedText]);
	const changedSections = useMemo(() => new Set(saved
		? keys.filter((key, n) => saved.sections.get(key) !== sectionPrint(allSections[n]))
		: []), [saved, allSections, keys]);
	const { changed, inside: changedInside } = useMemo(() => changedItems(saved, allSections, keys), [saved, allSections, keys]);
	const index = useMemo(() => new Map(
		allSections.flatMap((s) => s.items.map((i) => [i.id, searchText(i).toLowerCase()])),
	), [allSections]);
	// Items after an action at the same level: the action delivers or
	// discards the mail and stops, so they never run.
	const unreachable = useMemo(() => {
		const out = new Set();
		const walk = (items) => {
			let stopped = false;
			for (const i of items) {
				if (stopped && i.kind !== 'comment') out.add(i.id);
				if (i.kind === 'action') stopped = true;
				if (i.kind === 'rule') walk(i.children);
			}
		};
		if (doc) walk(doc.items);
		return out;
	}, [doc, version]);
	// Rules an earlier rule always catches the mail of (see tidy.js).
	const shadowed = useMemo(() => (doc ? shadowedRules(doc) : new Map()), [doc, version]);
	// Alerts for each item, including everything inside it.
	const alerts = useMemo(() => {
		const map = new Map();
		const walk = (item) => {
			let a = {
				missing: item.kind === 'action' && item.action.type === 'folder' && !folderExists(item.action.folder) ? 1 : 0,
				unreachable: unreachable.has(item.id) ? 1 : 0,
				shadowed: shadowed.has(item.id) && !shadowed.get(item.id).same ? 1 : 0,
				duplicate: shadowed.has(item.id) && shadowed.get(item.id).same ? 1 : 0,
			};
			if (item.kind === 'rule') a = item.children.map(walk).reduce(addAlerts, a);
			map.set(item.id, a);
			return a;
		};
		if (doc) doc.items.forEach(walk);
		return map;
	}, [doc, version, unreachable, shadowed]);
	const allAlerts = doc ? doc.items.map((i) => alerts.get(i.id)).reduce(addAlerts, NO_ALERTS) : NO_ALERTS;

	// Redraw when the list of folders changes (e.g. one was created).
	useEffect(() => onFoldersChange(() => setVersion((v) => v + 1)), []);

	// Folder suggestions: the real folders if known, else those in the file.
	const folders = useMemo(() => {
		if (foldersKnown()) return folderNames().map(folderToInput);
		const set = new Set(['']);
		const walk = (items) => items.forEach((i) => {
			if (i.kind === 'action' && i.action.type === 'folder') set.add(i.action.folder);
			if (i.kind === 'rule') walk(i.children);
		});
		if (doc) walk(doc.items);
		return [...set].map(folderToInput).sort((a, b) => a.localeCompare(b));
	}, [doc, version]);

	useLayoutEffect(() => {
		if (!focusAfter || !viewRef.current) return;
		const el = focusAfter.id
			? viewRef.current.querySelector(`[data-id="${focusAfter.id}"] > .mf-card`)
			: [...viewRef.current.querySelectorAll('[data-key]')]
				.find((s) => s.dataset.key === focusAfter.key)?.querySelector('.mf-section-toggle');
		el?.focus();
		setFocusAfter(null);
	}, [focusAfter, version]);

	// Sections can be dragged by their headings.
	useSortable(sectionsEl, {
		group: 'mf-sections',
		handle: '.mf-section-handle',
		draggable: '.mf-section-movable',
		disabled: !!filter || problemsOnly || !!editing,
		onDrop: (el, list, before) => ctx.dropSection(el.dataset.key, before?.dataset.key ?? null),
	});

	if (!result.ok) return <Unsupported result={result} showCode={api.showCode} />;

	// Applies a change to the model, then sends the new text to the code
	// editor.
	const commit = (fn, after = null, { focus = null, say = '' } = {}) => {
		try {
			if (fn(doc) === false) {
				if (say) setStatus(say);
				return;
			}
		} catch (e) {
			setError(e.message);
			return;
		}
		setError(null);
		api.onChange(printVisual(doc));
		setVersion((v) => v + 1);
		setEditing(after);
		setMoveMenu(null);
		if (focus) setFocusAfter(focus);
		setStatus(say);
	};

	const titleOf = (n) => (allSections[n].heading.length ? allSections[n].heading.map((c) => commentText(c.text)).join(' / ') : 'Top of the file');

	// Moves an item into the list of parentId (a rule) or of a section
	// (parentId null), before the item beforeId, or at the end.
	const moveTo = (id, parentId, beforeId, sectionKey, say) => commit((d) => {
		const target = parentId ? findItem(d, parentId).item.children : d.items;
		const post = target.filter((i) => i.id !== id);
		let index;
		if (beforeId) {
			index = post.findIndex((i) => i.id === beforeId);
		} else if (parentId) {
			index = post.length;
		} else {
			const s = allSections[keys.indexOf(sectionKey)];
			const members = s ? [...s.heading, ...s.items].filter((i) => i.id !== id) : [];
			index = members.length ? post.indexOf(members[members.length - 1]) + 1 : 0;
		}
		moveItem(d, id, parentId, index);
		if (sectionKey && !openSections.has(sectionKey)) setOpenSections(new Set([...openSections, sectionKey]));
	}, null, { focus: { id }, say });

	const sectionIds = (s) => [...s.heading, ...s.items].map((i) => i.id);

	const sameCondition = (a, b) => conditionText(a) === conditionText(b);
	const sameAction = (a, b) => actionText(a) === actionText(b);

	// Where in doc.items a rule added to a section goes: after its last item.
	const sectionEnd = (section) => {
		const last = section.items.length ? section.items[section.items.length - 1] : section.heading[section.heading.length - 1];
		return last ? doc.items.indexOf(last) + 1 : 0;
	};

	const ctx = {
		changedSections,
		changed,
		changedInside,
		positions,
		showCode: api.showCode,
		collapsedRules,
		editing,
		unreachable,
		shadowed,
		moveMenu,
		dragDisabled: !!filter || problemsOnly || !!editing,
		alerts,
		sectionList: allSections.map((s, n) => ({ key: keys[n], title: titleOf(n) })),
		openMoveMenu: (id) => { if (!editing) setMoveMenu(id); },
		closeMoveMenu: () => setMoveMenu(null),
		moveToSection: (id, key) => moveTo(id, null, null, key, `Moved to ${titleOf(keys.indexOf(key))}.`),
		dropItem(id, list, beforeId) {
			const parentId = list.dataset.parent || null;
			const sectionKey = list.dataset.section || null;
			if (list.dataset.zone === 'first') {
				// Into a rule without sub-rules: before its action.
				const rule = findItem(doc, parentId).item;
				beforeId = rule.children.find((c) => c.id !== id)?.id ?? null;
			}
			moveTo(id, parentId, beforeId, sectionKey, 'Moved.');
		},
		// Move up (-1) or down (1). At the top level, an item at the edge of
		// a section moves into the next section along.
		moveBy(item, delta) {
			const f = findItem(doc, item.id);
			if (!f) return;
			const word = delta < 0 ? 'up' : 'down';
			if (f.parentId != null) {
				const sib = f.parent;
				const n = f.index + delta;
				if (n < 0 || n >= sib.length) {
					setStatus(`Already at the ${delta < 0 ? 'top' : 'bottom'}.`);
					return;
				}
				moveTo(item.id, f.parentId, delta < 0 ? sib[n].id : sib[n + 1]?.id ?? null, null, `Moved ${word}.`);
				return;
			}
			const s = allSections.findIndex((x) => x.items.includes(item));
			const p = allSections[s].items.indexOf(item);
			const items = allSections[s].items;
			if (delta < 0 && p > 0) moveTo(item.id, null, items[p - 1].id, keys[s], `Moved ${word}.`);
			else if (delta < 0 && s > 0) moveTo(item.id, null, null, keys[s - 1], `Moved up, to the end of ${titleOf(s - 1)}.`);
			else if (delta > 0 && p < items.length - 1) moveTo(item.id, null, items[p + 2]?.id ?? null, keys[s], `Moved ${word}.`);
			else if (delta > 0 && s < allSections.length - 1) {
				moveTo(item.id, null, allSections[s + 1].items[0]?.id ?? null, keys[s + 1], `Moved down, to the start of ${titleOf(s + 1)}.`);
			} else {
				setStatus(`Already at the ${delta < 0 ? 'top' : 'bottom'}.`);
			}
		},
		// Moves a section (heading and rules) before another, or to the end.
		// Nothing can go above the rules before the first heading.
		dropSection(key, beforeKey) {
			const s = keys.indexOf(key);
			let b = beforeKey == null ? -1 : keys.indexOf(beforeKey);
			if (b === 0 && !allSections[0].heading.length) b = 1;
			if (b === s || (b === -1 && s === allSections.length - 1)) return;
			commit((d) => moveSection(d, sectionIds(allSections[s]),
				b === -1 || b >= allSections.length ? null : allSections[b].heading[0]?.id ?? allSections[b].items[0].id),
			null, { focus: { key }, say: `Moved section ${titleOf(s)}.` });
		},
		moveSectionBy(key, delta) {
			const s = keys.indexOf(key);
			const first = allSections[0].heading.length ? 0 : 1;
			if (delta < 0 && s <= first) return setStatus('Already at the top.');
			if (delta > 0 && s >= allSections.length - 1) return setStatus('Already at the bottom.');
			ctx.dropSection(key, delta < 0 ? keys[s - 1] : keys[s + 2] ?? null);
		},
		cancel: () => setEditing(null),
		edit: (what) => {
			if (editing) return; // finish the open form first
			setEditing(what);
		},
		toggleRule(id) {
			const next = new Set(collapsedRules);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			setCollapsedRules(next);
		},
		remove: (id) => commit((d) => removeItem(d, id)),
		removeAll: (ids) => commit((d) => ids.forEach((id) => removeItem(d, id))),
		saveComment: (item, lines) => commit((d) => {
			if ('# ' + lines[0] !== item.text) updateItem(d, item.id, { text: '# ' + lines[0] });
		}),
		saveHeading: (heading, lines, key) => commit((d) => {
			// Keep the section open under its new heading.
			if (openSections.has(key)) setOpenSections(new Set([...openSections, lines.map((l) => '# ' + l).join('\n')]));
			lines.forEach((line, n) => {
				if (n < heading.length) {
					if ('# ' + line !== heading[n].text) updateItem(d, heading[n].id, { text: '# ' + line });
				} else {
					insertItem(d, null, d.items.indexOf(heading[heading.length - 1]) + (n - heading.length) + 1, makeItem({ kind: 'comment', text: '# ' + line }));
				}
			});
			heading.slice(lines.length).forEach((c) => removeItem(d, c.id));
		}),
		saveAction: (item, a) => commit((d) => {
			const action = actionFromDraft(a);
			if (!sameAction(action, item.action)) updateItem(d, item.id, { action });
		}),
		saveRule: (rule, draft) => commit((d) => {
			const condition = conditionFromDraft(draft);
			if (!sameCondition(condition, rule.condition)) updateItem(d, rule.id, { condition });
			if (draft.action) {
				const child = rule.children[0];
				const action = actionFromDraft(draft.action);
				if (!sameAction(action, child.action)) updateItem(d, child.id, { action });
			}
		}),
		addRule: (section, sectionKey) => {
			if (editing) return;
			setEditing({ kind: 'new', where: { parentId: null, index: sectionEnd(section), sectionKey }, draft: blankDraft() });
		},
		addSubRule: (rule) => {
			if (editing) return;
			// Sub-rules go after any existing sub-rules, before the actions
			// that catch everything else ("otherwise").
			let index = rule.children.length;
			while (index > 0 && rule.children[index - 1].kind === 'action') index--;
			const next = new Set(collapsedRules);
			next.delete(rule.id);
			setCollapsedRules(next);
			setEditing({ kind: 'new', where: { parentId: rule.id, index }, draft: blankDraft() });
		},
		insertionIn: (parentId) => !!editing && editing.kind === 'new' && editing.where.parentId === parentId,
		insertionAt: (sectionKey) => !!editing && editing.kind === 'new' && editing.where.sectionKey === sectionKey,
		// Renders a list of items, with the add-rule picker or form at its
		// place in the list if one is open there.
		list(items, parentId, renderItem, sectionKey) {
			const out = items.map((item, n) => renderItem(item, n));
			if (!editing || editing.kind !== 'new') return out;
			const w = editing.where;
			if (w.parentId !== parentId || (parentId == null && w.sectionKey !== sectionKey)) return out;
			// Position within this list: for the top level, items are a
			// slice of doc.items.
			const pos = parentId == null ? items.filter((i) => doc.items.indexOf(i) < w.index).length : w.index;
			const inserter = (
				<li key={'mf-inserter-' + (editing.seq ?? 0)}>
					<RuleEditor isNew initial={editing.draft} onCancel={() => setEditing(null)}
						onDone={(draft) => {
							// "Sort further with sub-rules": the rule's only action is its
							// "otherwise" (if any), and the first sub-rule is added next.
							const sub = draft.action?.type === 'subrules';
							const action = sub ? draft.action.otherwise : draft.action;
							let added = null;
							commit((d) => {
								added = insertItem(d, w.parentId, w.index, makeItem({
									kind: 'rule',
									condition: conditionFromDraft(draft),
									children: action && action.type !== 'none' ? [{ kind: 'action', action: actionFromDraft(action) }] : [],
								}));
							}, null);
							if (added && sub) {
								setEditing({ kind: 'new', seq: (editing.seq ?? 0) + 1, where: { parentId: added.id, index: 0 }, draft: blankDraft() });
							}
						}} />
				</li>
			);
			out.splice(pos, 0, inserter);
			return out;
		},
	};

	// With a filter, show matching items, in sections that are all open.
	let shown = allSections.map((s, n) => ({ section: s, key: keys[n] }));
	if (filter) {
		shown = shown.map(({ section, key }) => {
			const headingMatch = section.heading.some((c) => c.text.toLowerCase().includes(filter));
			const items = headingMatch ? section.items : section.items.filter((i) => index.get(i.id).includes(filter));
			return { section: { ...section, items }, key, match: headingMatch || items.length > 0 };
		}).filter((x) => x.match);
	}

	// "Needs attention": only items with alerts, in sections that are open.
	if (problemsOnly) {
		shown = shown.map(({ section, key }) => {
			const items = section.items.filter((i) => alertTotal(alerts.get(i.id) ?? NO_ALERTS) > 0);
			return { section: { ...section, items }, key, match: items.length > 0 };
		}).filter((x) => x.match);
	}
	const narrowed = !!filter || problemsOnly;

	const total = allSections.reduce((n, s) => n + ruleCount(s.items), 0);
	const matching = shown.reduce((n, x) => n + ruleCount(x.section.items), 0);
	const allOpen = () => setOpenSections(new Set(keys));
	const allClosed = () => setOpenSections(new Set());

	const onKeyDown = (e) => {
		const tag = e.target.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
		const k = e.key.toLowerCase();
		if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y')) {
			e.preventDefault();
			if (k === 'y' || e.shiftKey) api.redo();
			else api.undo();
		}
	};

	return (
		<div class="mf-visual" onKeyDown={onKeyDown} ref={viewRef}>
			<div class="mf-status" role="status" aria-live="polite">{status}</div>
			<div class="mf-toolbar">
				<input type="search" class="form-control mf-filter" placeholder="Filter rules…"
					aria-label="Filter rules" value={query} onInput={(e) => setQuery(e.currentTarget.value)}
					onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
				<button type="button" class="btn btn-secondary button mf-expand-all" onClick={allOpen}>Expand all</button>
				<button type="button" class="btn btn-secondary button mf-collapse-all" onClick={allClosed}>Collapse all</button>
				<button type="button" class="btn btn-secondary button mf-new-section"
					onClick={() => { if (!editing) setEditing({ kind: 'newSection' }); }}>+ New section</button>
				<span class="mf-undo-redo">
					<button type="button" class="btn btn-secondary button mf-undo" title="Undo (Ctrl+Z)" onClick={api.undo}>Undo</button>
					<button type="button" class="btn btn-secondary button mf-redo" title="Redo (Ctrl+Shift+Z)" onClick={api.redo}>Redo</button>
				</span>
				{(alertTotal(allAlerts) > 0 || problemsOnly) && (
					<button type="button" class={'btn btn-secondary button mf-problems' + (problemsOnly ? ' active' : '')}
						aria-pressed={problemsOnly ? 'true' : 'false'} title={describeAlerts(allAlerts) || 'Nothing needs attention'}
						onClick={() => setProblemsOnly(!problemsOnly)}>
						⚠ {alertTotal(allAlerts)} need{alertTotal(allAlerts) === 1 ? 's' : ''} attention
					</button>
				)}
				<span class="mf-summary" aria-live="polite">
					{narrowed
						? `${matching} of ${total} rules ${filter ? 'match' : 'shown'}`
						: `${total} rules in ${allSections.filter((s) => s.heading.length).length} sections`}
				</span>
			</div>
			{error && <div class="mf-error" role="alert">{error}</div>}
			<datalist id="mf-folders">{folders.map((f) => <option value={f} />)}</datalist>
			<div class="mf-sections" ref={setSectionsEl}>
				{shown.map(({ section, key }) => (
					<Section key={key} section={section} sectionKey={key} ctx={ctx} filtering={narrowed}
						open={narrowed || openSections.has(key) || ctx.insertionAt(key)}
						onToggle={() => {
							const next = new Set(openSections);
							if (next.has(key)) next.delete(key);
							else next.add(key);
							setOpenSections(next);
						}} />
				))}
				{editing?.kind === 'newSection' && (
					<CommentEditor multiline isNew lines={[]} label="New section heading" onCancel={() => setEditing(null)}
						onDone={(lines) => commit((d) => {
							lines.forEach((line, n) => {
								const item = makeItem({ kind: 'comment', text: '# ' + line });
								// A blank line before it, so it starts a new section.
								if (n === 0) item.leading = d.items.length ? '\n\n' : '';
								insertItem(d, null, d.items.length, item);
							});
						})} />
				)}
				{filter && shown.length === 0 && <p class="mf-empty">No rules match “{query.trim()}”.</p>}
				{!filter && problemsOnly && shown.length === 0 && <p class="mf-empty">Nothing needs attention.</p>}
				{!filter && allSections.length === 0 && !editing && (
					<div class="mf-empty">
						<p>There are no rules yet.</p>
						<button type="button" class="btn btn-secondary button mf-add-first"
							onClick={() => setEditing({ kind: 'new', where: { parentId: null, index: 0, sectionKey: '(top)' }, draft: blankDraft() })}>
							+ Add a rule
						</button>
					</div>
				)}
				{!filter && allSections.length === 0 && editing && editing.kind !== 'newSection' && (
					<ul class="mf-items">{ctx.list([], null, () => null, '(top)')}</ul>
				)}
			</div>
		</div>
	);
}

/**
 * Renders the visual view into el.
 *
 * api: {
 *   showCode(offset)  show a position in the code editor
 *   onChange(text)    the rules were edited; text is the new file
 *   undo(), redo()    undo/redo in the code editor's history
 *   setEditing(bool)  whether a form is open
 * }
 * Returns { update(result) } to show a new readVisual() result.
 */
export function mountVisual(el, api) {
	return {
		update(result) {
			render(<VisualView result={result} api={api} />, el);
		},
	};
}
