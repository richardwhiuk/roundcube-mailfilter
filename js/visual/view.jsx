// The visual view of a .mailfilter file: collapsible sections made from
// top-level comments, rules as cards with their nested rules, a filter box,
// and editing (forms for rules, actions and comments; adding from
// templates; deleting).
//
// The model (doc) is edited in place with the operations from model.js;
// after each change the new text goes to the code editor (api.onChange).

import { render } from 'preact';
import { useState, useMemo, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import {
	sections as makeSections, printVisual, printVisualWithPositions, conditionText, actionText,
	insertItem, removeItem, updateItem, makeItem,
} from './model.js';
import { testParts, joinWord, actionParts, searchText, commentText } from './labels.js';
import {
	FIELDS, fieldOf, matchOptions, changeField, blankTest, TEMPLATES, draftFromTemplate,
	draftFromRule, draftAction, actionFromDraft, draftProblems, conditionFromDraft, folderToInput,
	folderInputProblem,
} from './drafts.js';
import { actionProblem } from './model.js';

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
		<span class={'mf-action-chip mf-action-' + p.kind}>
			{otherwise && <span class="mf-otherwise">otherwise </span>}
			<span class="mf-verb">{p.kind === 'discard' ? p.verb : '→ '}</span>
			{p.kind === 'forward' && <span class="mf-verb">forward to </span>}
			{p.target && <span class="mf-target">{p.target}</span>}
		</span>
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

function ActionFields({ action, problem, showProblem, onChange }) {
	const id = useId();
	const bad = showProblem && problem;
	return (
		<div class="mf-action-fields">
			<span class="mf-test-lead">Then</span>
			<select class="form-control custom-select mf-action-select" aria-label="Action" value={action.type}
				onChange={(e) => {
					const type = e.currentTarget.value;
					const next = type === 'folder' ? { type, folderInput: '' } : type === 'forward' ? { type, address: '' } : { type };
					onChange(() => next);
				}}>
				<option value="folder">Move to folder</option>
				<option value="forward">Forward to</option>
				<option value="discard">Discard</option>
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
				<ActionFields action={d.action} problem={problems.action} showProblem={submitted}
					onChange={(fn) => setD((p) => ({ ...p, action: fn(p.action) }))} />
			)}
			{d.subrules && <p class="mf-hint">After adding this rule, add its sub-rules. Mail none of them match goes to the folder above.</p>}
			<Buttons onDone={done} onCancel={onCancel} doneLabel={isNew ? 'Add rule' : 'Done'} />
		</div>
	);
}

function ActionEditor({ initial, onDone, onCancel }) {
	const [a, setA] = useState(initial);
	const [submitted, setSubmitted] = useState(false);
	const ref = useAutofocus();
	const problem = a.type === 'folder' ? folderInputProblem(a.folderInput) : actionProblem(actionFromDraft(a));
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

function TemplatePicker({ onPick, onCancel, nested }) {
	const ref = useAutofocus();
	return (
		<div class="mf-picker" role="group" aria-label={nested ? 'Add a sub-rule' : 'Add a rule'} ref={ref}
			onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }}>
			<div class="mf-picker-title">{nested ? 'Add a sub-rule:' : 'Add a rule:'}</div>
			<ul>
				{TEMPLATES.filter((t) => !(nested && t.subrules)).map((t) => (
					<li><button type="button" class="mf-picker-item" onClick={() => onPick(t)}>{t.label}</button></li>
				))}
			</ul>
			<button type="button" class="btn btn-secondary button mf-cancel" onClick={onCancel}>Cancel</button>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Items

function Item({ item, ctx, otherwise }) {
	const editing = ctx.editing;
	if (item.kind === 'comment') {
		if (editing?.kind === 'comment' && editing.id === item.id) {
			return (
				<li><CommentEditor lines={[commentText(item.text)]} label="Edit comment"
					onCancel={ctx.cancel} onDone={(lines) => ctx.saveComment(item, lines)} /></li>
			);
		}
		return (
			<li class="mf-comment-row" onClick={() => ctx.edit({ kind: 'comment', id: item.id })}>
				<span class="mf-comment-text">{commentText(item.text)}</span>
				<Tools>
					<Tool label="Edit comment" icon="✎" onClick={() => ctx.edit({ kind: 'comment', id: item.id })} />
					<Tool label="Delete comment" icon="🗑" cls="mf-tool-delete" onClick={() => ctx.remove(item.id)} />
				</Tools>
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
		return (
			<li class="mf-action-row" onClick={() => ctx.edit({ kind: 'action', id: item.id })}>
				<span class="mf-spacer" />{' '}
				<Action action={item.action} otherwise={otherwise} />
				<Tools>
					<Tool label="Edit action" icon="✎" onClick={() => ctx.edit({ kind: 'action', id: item.id })} />
					<Tool label="Delete action" icon="🗑" cls="mf-tool-delete" onClick={() => ctx.remove(item.id)} />
					<Tool label="Show in the code editor" icon="</>" cls="mf-show-code" onClick={() => ctx.showCode(ctx.positions.get(item.id))} />
				</Tools>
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

	const card = isEditing
		? (
			<RuleEditor initial={draftFromRule(item)} onCancel={ctx.cancel}
				onDone={(d) => ctx.saveRule(item, d)} />
		)
		: (
			<div class="mf-rule-row" onClick={() => ctx.edit({ kind: 'rule', id: item.id })}>
				<div class="mf-rule-line">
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
					<Tools>
						<Tool label="Edit rule" icon="✎" onClick={() => ctx.edit({ kind: 'rule', id: item.id })} />
						<Tool label="Add a sub-rule" icon="＋" onClick={() => ctx.addSubRule(item)} />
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
		<li class="mf-rule">
			{card}
			{!inline && open && (children.length > 0 || inserting) && (
				<ul class="mf-items mf-children">
					{ctx.list(children, item.id, (c, n) => (
						<Item key={c.id} item={c} ctx={ctx}
							otherwise={c.kind === 'action' && children.slice(0, n).some((x) => x.kind === 'rule')} />
					))}
				</ul>
			)}
		</li>
	);
}

function Section({ section, sectionKey, open, onToggle, ctx, filtering }) {
	const { heading, items } = section;
	const n = ruleCount(items);
	const editing = ctx.editing;
	const editingHeading = editing?.kind === 'heading' && editing.key === sectionKey;
	return (
		<section class="mf-section">
			{heading.length > 0 && (editingHeading
				? (
					<CommentEditor multiline lines={heading.map((c) => commentText(c.text))} label="Edit section heading"
						onCancel={ctx.cancel} onDone={(lines) => ctx.saveHeading(heading, lines, sectionKey)} />
				)
				: (
					<h3 class="mf-section-heading">
						<button type="button" class="mf-section-toggle" aria-expanded={open ? 'true' : 'false'} onClick={onToggle}>
							<Chevron open={open} />
							<span class="mf-section-title">
								{heading.map((c) => <span class="mf-section-line">{commentText(c.text)}</span>)}
							</span>
							<span class="mf-count">{n === 0 ? 'empty' : n === 1 ? '1 rule' : `${n} rules`}</span>
						</button>
						<Tools>
							<Tool label="Edit section heading" icon="✎" onClick={() => ctx.edit({ kind: 'heading', key: sectionKey })} />
							<Tool label="Delete section heading (keeps its rules)" icon="🗑" cls="mf-tool-delete"
								onClick={() => ctx.removeAll(heading.map((c) => c.id))} />
							<Tool label="Show in the code editor" icon="</>" cls="mf-show-code" onClick={() => ctx.showCode(ctx.positions.get(heading[0].id))} />
						</Tools>
					</h3>
				))}
			{(open || heading.length === 0) && (
				<ul class="mf-items">
					{ctx.list(items, null, (item) => <Item key={item.id} item={item} ctx={ctx} />, sectionKey)}
				</ul>
			)}
			{(open || heading.length === 0) && !filtering && !ctx.insertionAt(sectionKey) && (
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
	// { kind: 'heading', key }, { kind: 'pick', where }, { kind: 'new', where, draft },
	// { kind: 'newSection' }. where = { parentId, index, sectionKey? }.
	const [editing, setEditing] = useState(null);
	const [version, setVersion] = useState(0);
	const [error, setError] = useState(null);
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
	useLayoutEffect(() => api.setEditing(!!editing && editing.kind !== 'pick'), [editing]);

	const doc = result.ok ? result.doc : null;
	const positions = useMemo(() => (doc ? printVisualWithPositions(doc).positions : new Map()), [doc, version]);
	const allSections = useMemo(() => (doc ? makeSections(doc) : []), [doc, version]);
	const keys = useMemo(() => sectionKeys(allSections), [allSections]);
	const index = useMemo(() => new Map(
		allSections.flatMap((s) => s.items.map((i) => [i.id, searchText(i).toLowerCase()])),
	), [allSections]);
	const folders = useMemo(() => {
		const set = new Set(['']);
		const walk = (items) => items.forEach((i) => {
			if (i.kind === 'action' && i.action.type === 'folder') set.add(i.action.folder);
			if (i.kind === 'rule') walk(i.children);
		});
		if (doc) walk(doc.items);
		return [...set].map(folderToInput).sort((a, b) => a.localeCompare(b));
	}, [doc, version]);

	if (!result.ok) return <Unsupported result={result} showCode={api.showCode} />;

	// Applies a change to the model, then sends the new text to the code
	// editor.
	const commit = (fn, after = null) => {
		try {
			fn(doc);
		} catch (e) {
			setError(e.message);
			return;
		}
		setError(null);
		api.onChange(printVisual(doc));
		setVersion((v) => v + 1);
		setEditing(after);
	};

	const sameCondition = (a, b) => conditionText(a) === conditionText(b);
	const sameAction = (a, b) => actionText(a) === actionText(b);

	// Where in doc.items a rule added to a section goes: after its last item.
	const sectionEnd = (section) => {
		const last = section.items.length ? section.items[section.items.length - 1] : section.heading[section.heading.length - 1];
		return last ? doc.items.indexOf(last) + 1 : 0;
	};

	const ctx = {
		positions,
		showCode: api.showCode,
		collapsedRules,
		editing,
		cancel: () => setEditing(null),
		edit: (what) => {
			if (editing && editing.kind !== 'pick') return; // finish the open form first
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
			if (editing && editing.kind !== 'pick') return;
			setEditing({ kind: 'pick', where: { parentId: null, index: sectionEnd(section), sectionKey } });
		},
		addSubRule: (rule) => {
			if (editing && editing.kind !== 'pick') return;
			// Sub-rules go after any existing sub-rules, before the actions
			// that catch everything else ("otherwise").
			let index = rule.children.length;
			while (index > 0 && rule.children[index - 1].kind === 'action') index--;
			const next = new Set(collapsedRules);
			next.delete(rule.id);
			setCollapsedRules(next);
			setEditing({ kind: 'pick', where: { parentId: rule.id, index } });
		},
		insertionIn: (parentId) => !!editing && (editing.kind === 'pick' || editing.kind === 'new') && editing.where.parentId === parentId,
		insertionAt: (sectionKey) => !!editing && (editing.kind === 'pick' || editing.kind === 'new') && editing.where.sectionKey === sectionKey,
		// Renders a list of items, with the add-rule picker or form at its
		// place in the list if one is open there.
		list(items, parentId, renderItem, sectionKey) {
			const out = items.map((item, n) => renderItem(item, n));
			if (!editing || (editing.kind !== 'pick' && editing.kind !== 'new')) return out;
			const w = editing.where;
			if (w.parentId !== parentId || (parentId == null && w.sectionKey !== sectionKey)) return out;
			// Position within this list: for the top level, items are a
			// slice of doc.items.
			const pos = parentId == null ? items.filter((i) => doc.items.indexOf(i) < w.index).length : w.index;
			const inserter = editing.kind === 'pick'
				? (
					<li key="mf-inserter">
						<TemplatePicker nested={parentId != null} onCancel={() => setEditing(null)}
							onPick={(tpl) => setEditing({ kind: 'new', where: w, draft: draftFromTemplate(tpl) })} />
					</li>
				)
				: (
					<li key="mf-inserter">
						<RuleEditor isNew initial={editing.draft} onCancel={() => setEditing(null)}
							onDone={(draft) => {
								let added = null;
								commit((d) => {
									added = insertItem(d, w.parentId, w.index, makeItem({
										kind: 'rule',
										condition: conditionFromDraft(draft),
										children: draft.action ? [{ kind: 'action', action: actionFromDraft(draft.action) }] : [],
									}));
								}, null);
								// "Sorted further by sub-rules": go straight on to the first one.
								if (added && draft.subrules) setEditing({ kind: 'pick', where: { parentId: added.id, index: 0 } });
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
		<div class="mf-visual" onKeyDown={onKeyDown}>
			<div class="mf-toolbar">
				<input type="search" class="form-control mf-filter" placeholder="Filter rules…"
					aria-label="Filter rules" value={query} onInput={(e) => setQuery(e.currentTarget.value)}
					onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
				<button type="button" class="btn btn-secondary button mf-expand-all" onClick={allOpen}>Expand all</button>
				<button type="button" class="btn btn-secondary button mf-collapse-all" onClick={allClosed}>Collapse all</button>
				<button type="button" class="btn btn-secondary button mf-new-section"
					onClick={() => { if (!editing || editing.kind === 'pick') setEditing({ kind: 'newSection' }); }}>+ New section</button>
				<span class="mf-undo-redo">
					<button type="button" class="btn btn-secondary button mf-undo" title="Undo (Ctrl+Z)" onClick={api.undo}>Undo</button>
					<button type="button" class="btn btn-secondary button mf-redo" title="Redo (Ctrl+Shift+Z)" onClick={api.redo}>Redo</button>
				</span>
				<span class="mf-summary" aria-live="polite">
					{filter ? `${matching} of ${total} rules match` : `${total} rules in ${allSections.filter((s) => s.heading.length).length} sections`}
				</span>
			</div>
			{error && <div class="mf-error" role="alert">{error}</div>}
			<datalist id="mf-folders">{folders.map((f) => <option value={f} />)}</datalist>
			<div class="mf-sections">
				{shown.map(({ section, key }) => (
					<Section key={key} section={section} sectionKey={key} ctx={ctx} filtering={!!filter}
						open={!!filter || openSections.has(key) || ctx.insertionAt(key)}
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
				{!filter && allSections.length === 0 && !editing && (
					<div class="mf-empty">
						<p>There are no rules yet.</p>
						<button type="button" class="btn btn-secondary button mf-add-first"
							onClick={() => setEditing({ kind: 'pick', where: { parentId: null, index: 0, sectionKey: '(top)' } })}>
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
