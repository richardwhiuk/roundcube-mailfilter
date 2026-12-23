// The "Create rule" dialog's content: a rule for mail like the selected
// message. You tick the conditions to match (offered from its headers),
// choose a folder and a section, and Add rule saves it. It also says where
// the rules send the message now, and warns if an earlier rule would catch
// it before the new one (see matcher.js). Once the rule is added, it
// offers to move this message, and others the rule applies to (move.js).
//
// mail.js puts this in a Roundcube dialog, whose buttons call submit(), and
// talks to the server: `host` provides save(text, hash), reload(),
// openRules(handoff), setCanSubmit(bool) and done() (see index.js).

import { render } from 'preact';
import { useState, useEffect, useLayoutEffect, useMemo } from 'preact/hooks';
import { readVisual, testProblem } from '../visual/model.js';
import { folderToInput, folderFromInput, folderInputProblem } from '../visual/drafts.js';
import { folderExists, foldersKnown, folderNames, createFolder, onFoldersChange, setFolders } from '../visual/folders.js';
import { suggestions, suggestedFolder, rowTest, ruleText, ruleWords, conditionWords } from './rule.js';
import { sectionChoices, matchSection, suggestedSectionName, addRule, placeRule, sectionOf, sectionNameProblem } from './sections.js';
import { messageOf, deliver, conditionResult, topLevelOf } from './matcher.js';
import { actionParts, folderLabel } from '../visual/labels.js';
import { searchFor, movable } from './move.js';

const NEW = 'new';

const SECTION_REASONS = {
	folder: 'It already has rules for this folder.',
	related: 'It has rules for related folders.',
	name: 'Its heading matches the folder name.',
};

function Dialog({ host, api }) {
	const [data, setData] = useState(null); // from the server; null while loading
	const [loadError, setLoadError] = useState(null);
	// What's typed and chosen. null until the data arrives.
	const [form, setForm] = useState(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(null);
	const [notice, setNotice] = useState(null);
	const [touched, setTouched] = useState(false);
	// After the rule is saved: what can be moved (see afterSave), else null.
	const [saved, setSaved] = useState(null);
	const [, setFoldersVersion] = useState(0);
	useEffect(() => onFoldersChange(() => setFoldersVersion((v) => v + 1)), []);
	// Changes to the form: fields, or a function of the form giving them
	// (for changes based on it, which mustn't use a stale copy).
	const set = (fields) => setForm((f) => ({ ...f, ...(typeof fields === 'function' ? fields(f) : fields) }));

	// New data from the server (when the dialog opens, and after a
	// conflict). The form is only filled in the first time; after a
	// conflict the section is chosen again, as the sections may differ.
	api.load = (d) => {
		setFolders(d.folders || null);
		setData(d);
		setLoadError(null);
		setForm((f) => {
			if (f) return { ...f, section: null, before: null };
			const rows = suggestions(d.headers);
			const folder = suggestedFolder(d.folder);
			return {
				rows,
				ticked: Object.fromEntries(rows.map((r) => [r.key, r.ticked])),
				choice: Object.fromEntries(rows.map((r) => [r.key, r.choice])),
				subject: (rows.find((r) => r.key === 'subject') || {}).subject || '',
				op: 'and',
				folderInput: folder === null ? '' : folderToInput(folder),
				section: null, // null: chosen from the folder; else an index or NEW
				sectionName: null, // null: suggested from the folder
				before: null, // a top-level item index: just above it
			};
		});
	};
	api.fail = (message) => setLoadError(message);

	const parsed = useMemo(() => (data ? readVisual(data.rules) : null), [data]);
	const choices = useMemo(() => (parsed && parsed.ok ? sectionChoices(parsed.doc) : []), [parsed]);
	const ready = !!(parsed && parsed.ok);
	const msg = useMemo(() => (data ? messageOf(data.headers) : null), [data]);
	// Where the rules send the message now.
	const now = useMemo(() => (ready ? deliver(parsed.doc, msg) : null), [parsed, msg]);

	// The rule, and what's wrong with it.
	let rule = null;
	const problems = {};
	let folder = null;
	let match = { index: null, how: null };
	let section = NEW;
	let sectionName = '';
	if (form) {
		const tests = form.rows.filter((r) => form.ticked[r.key]).map((r) => rowTest(r, form.choice[r.key], form.subject));
		if (!tests.length) problems.tests = 'Tick at least one condition.';
		const subjectRow = form.rows.find((r) => r.key === 'subject');
		if (subjectRow && form.ticked.subject) problems.subject = testProblem(rowTest(subjectRow, 0, form.subject));
		problems.folder = folderInputProblem(form.folderInput);
		if (!problems.folder) folder = folderFromInput(form.folderInput);
		if (folder !== null && ready) match = matchSection(parsed.doc, folder);
		section = form.section ?? (match.index ?? NEW);
		sectionName = form.sectionName ?? (folder !== null ? suggestedSectionName(folder) : '');
		if (section === NEW && ready) problems.sectionName = sectionNameProblem(sectionName);
		if (!problems.tests && !problems.subject && folder !== null) {
			rule = {
				condition: { op: tests.length > 1 ? form.op : 'and', tests },
				action: { type: 'folder', folder },
			};
		}
	}
	let canSubmit = ready && !!rule && !problems.sectionName && !busy;
	if (saved) canSubmit = !busy && toMove(saved, data).length > 0;
	// The dialog's main button (outside this view) follows straight away.
	useLayoutEffect(() => host.setCanSubmit(canSubmit), [canSubmit]);

	const where = () => {
		if (form.before != null) return { section, before: form.before };
		return section === NEW ? { newSection: sectionName } : { section };
	};

	// Where the rules would send the message with the new rule added.
	const placedKey = rule && ready && !problems.sectionName ? JSON.stringify([rule, where()]) : null;
	const after = useMemo(() => {
		if (!placedKey) return null;
		const placed = placeRule(data.rules, rule.condition, rule.action, where());
		return { ...placed, result: deliver(placed.doc, msg), matches: conditionResult(rule.condition, msg) };
	}, [data, placedKey]);

	// The rule is saved: offer to move this message (unless it's already
	// in the rule's folder) and others in its folder the rule applies to.
	const afterSave = (placed) => {
		const inTarget = data.folder != null && data.folder === folder;
		const offerThis = !!data.mbox && !inTarget;
		const search = offerThis ? searchFor(rule.condition) : null;
		if (!offerThis) {
			host.done({ moved: 0 });
			return;
		}
		setSaved({ folder, tickThis: true, tickOthers: true, others: search ? { state: 'loading' } : null });
		host.setStep('move');
		if (search) {
			host.candidates(data.mbox, data.uid, search).then(
				(res) => setSaved((s) => ({ ...s, others: {
					state: 'done', uids: movable(placed.doc, placed.item, res.messages), total: res.total, checked: res.messages.length,
				} })),
				(e) => setSaved((s) => ({ ...s, others: { state: 'error', error: e.message } })),
			);
		}
	};

	api.submit = async () => {
		if (saved) {
			const uids = toMove(saved, data);
			if (!uids.length || busy) return;
			setBusy(true);
			setError(null);
			try {
				await host.move(data.mbox, uids, saved.folder);
				host.done({ moved: uids.length, current: saved.tickThis });
			} catch (e) {
				setError((e && e.message) || 'The messages could not be moved.');
			} finally {
				setBusy(false);
			}
			return;
		}
		setTouched(true);
		if (!canSubmit) return;
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			const placed = placeRule(data.rules, rule.condition, rule.action, where());
			const { text } = addRule(data.rules, rule.condition, rule.action, where());
			// maildrop doesn't create folders (see folders.js).
			if (!folderExists(folder)) await createFolder(folder);
			await host.save(text, data.hash);
			afterSave(placed);
		} catch (e) {
			if (e && e.conflict) {
				// The rules changed since the dialog opened: start again from
				// the current ones, keeping what was typed.
				try {
					api.load(await host.reload());
					setNotice(e.message);
				} catch (e2) {
					setError(e2.message);
				}
			} else {
				setError((e && e.message) || 'The rule could not be added.');
			}
		} finally {
			setBusy(false);
		}
	};

	// To the rules page, with the rule added there as an unsaved change: in
	// its place if the rules page finds the file unchanged, else at the end.
	const openRules = () => {
		setTouched(true);
		if (!rule) return;
		const handoff = { rule: ruleText(rule.condition, rule.action) };
		if (ready && section === NEW && !problems.sectionName) handoff.rule = `# ${sectionName.trim()}\n\n${handoff.rule}`;
		if (ready && !problems.sectionName) {
			const added = addRule(data.rules, rule.condition, rule.action, where());
			Object.assign(handoff, { text: added.text, offset: added.offset, hash: data.hash });
		}
		host.openRules(handoff);
	};

	if (loadError) return <div class="mf-dialog-error" role="alert">{loadError}</div>;
	if (!data || !form) return <p class="mf-dialog-loading">Loading…</p>;
	if (saved) {
		return (
			<Moving saved={saved} source={data.folder != null ? folderLabel(data.folder) : data.mbox} busy={busy} error={error}
				onChange={(fields) => setSaved((s) => ({ ...s, ...fields }))} />
		);
	}

	const show = (key) => (touched && problems[key]) || null;
	const missing = folder !== null && foldersKnown() && !folderExists(folder);
	const ticked = form.rows.filter((r) => form.ticked[r.key]).length;
	let sectionNote = null;
	if (section === NEW) {
		sectionNote = form.section === null && folder !== null
			? 'No section matches this folder, so a new one is added at the end.'
			: 'The new section is added at the end of your rules.';
	} else if (form.before != null) {
		sectionNote = 'Above the earlier rule that would catch this message first.';
	} else if (form.section === null && match.how) {
		sectionNote = SECTION_REASONS[match.how];
	}
	const sectionLabel = (doc, item) => {
		const i = sectionOf(doc, item);
		return i >= 0 ? sectionChoices(doc)[i].label : null;
	};

	return (
		<form class="mf-dialog-form" onSubmit={(e) => { e.preventDefault(); api.submit(); }}>
			{now && <Now result={now} section={now.action ? sectionLabel(parsed.doc, topLevelOf(now)) : null} />}
			<fieldset class="mf-dialog-group" disabled={busy}>
				<legend class="mf-dialog-label">
					Match mail with{' '}
					{ticked > 1
						? (
							<select class="form-control custom-select mf-dialog-op" aria-label="Match all or any" value={form.op}
								onChange={(e) => set({ op: e.currentTarget.value })}>
								<option value="and">all</option>
								<option value="or">any</option>
							</select>
						)
						: 'all'}
					{' '}of these
				</legend>
				{form.rows.length === 0 && <p class="mf-dialog-hint">This message has no headers to match.</p>}
				{form.rows.map((row) => (
					<ConditionRow key={row.key} row={row} form={form} set={set} problem={row.key === 'subject' ? show('subject') : null} />
				))}
				{show('tests') && <div class="mf-dialog-problem">{problems.tests}</div>}
			</fieldset>

			<div class="mf-dialog-row">
				<label class="mf-dialog-label" for="mf-dialog-folder">Move it to the folder</label>
				<input id="mf-dialog-folder" class={'form-control' + (show('folder') ? ' is-invalid' : '')} value={form.folderInput}
					list="mf-dialog-folders" placeholder="Folder/Subfolder" aria-invalid={show('folder') ? 'true' : 'false'}
					disabled={busy} onInput={(e) => set({ folderInput: e.currentTarget.value, before: null })} />
				<datalist id="mf-dialog-folders">{folderNames().map((f) => <option value={folderToInput(f)} />)}</datalist>
				{show('folder') && <div class="mf-dialog-problem">{problems.folder}</div>}
				{missing && <div class="mf-dialog-note">There's no folder “{form.folderInput.trim()}” yet. It will be created.</div>}
			</div>

			{ready && (
				<div class="mf-dialog-row">
					<label class="mf-dialog-label" for="mf-dialog-section">In the section</label>
					<select id="mf-dialog-section" class="form-control custom-select" disabled={busy} value={String(section)}
						onChange={(e) => {
							const v = e.currentTarget.value;
							set({ section: v === NEW ? NEW : Number(v), before: null });
						}}>
						{choices.map((c, i) => <option value={String(i)}>{c.label}</option>)}
						<option value={NEW}>New section…</option>
					</select>
					{section === NEW && (
						<input class={'form-control mf-dialog-section-name' + (show('sectionName') ? ' is-invalid' : '')}
							aria-label="New section name" placeholder="Section name" value={sectionName} disabled={busy}
							onInput={(e) => set({ sectionName: e.currentTarget.value })} />
					)}
					{show('sectionName') && <div class="mf-dialog-problem">{problems.sectionName}</div>}
					{sectionNote && <div class="mf-dialog-note mf-dialog-section-note">{sectionNote}</div>}
				</div>
			)}

			{!ready && (
				<div class="mf-dialog-unsupported" role="status">
					<p>This dialog can't place rules in your file. {parsed.reason}</p>
					<p>
						Use <strong>Open in rules editor</strong>: the rule is added at the end there, for you to check and save.
					</p>
				</div>
			)}

			{rule && (
				<div class="mf-dialog-preview">
					<div class="mf-dialog-words">{ruleWords(rule.condition, rule.action)}</div>
					<details>
						<summary>Show code</summary>
						<pre class="mf-dialog-code">{ruleText(rule.condition, rule.action)}</pre>
					</details>
				</div>
			)}

			{after && (
				<Shadow after={after} sectionLabel={sectionLabel} disabled={busy}
					onMoveAbove={(item) => set({ section: sectionOf(after.doc, item), before: after.doc.items.indexOf(item) })} />
			)}

			<div class="mf-dialog-actions">
				<button type="button" class="btn btn-secondary button mf-dialog-open-rules" disabled={busy} onClick={openRules}>
					Open in rules editor
				</button>
			</div>

			{notice && <div class="mf-dialog-notice" role="status">{notice}</div>}
			{error && <div class="mf-dialog-error" role="alert">{error}</div>}
			{/* Lets Enter submit the form; the visible buttons are the dialog's.
			    Hidden by a class too: skins style buttons with a display that
			    overrides the hidden attribute. */}
			<button type="submit" class="mf-implicit-submit" hidden tabIndex={-1} aria-hidden="true" />
		</form>
	);
}

// One condition: a checkbox, and what to match (a choice, a fixed value,
// or the subject text). Changing what to match ticks it.
function ConditionRow({ row, form, set, problem }) {
	const id = `mf-dialog-${row.key}`;
	const key = row.key;
	const ticked = (f, v) => ({ ...f.ticked, [key]: v });
	let what;
	if (row.key === 'subject') {
		what = (
			<input class={'form-control mf-dialog-subject' + (problem ? ' is-invalid' : '')} aria-label="Subject text"
				value={form.subject}
				onInput={(e) => {
					const subject = e.currentTarget.value;
					set((f) => ({ subject, ticked: ticked(f, true) }));
				}} />
		);
	} else if (row.options.length > 1) {
		what = (
			<select class="form-control custom-select mf-dialog-choice" aria-label={row.label} value={String(form.choice[row.key])}
				onChange={(e) => {
					const n = Number(e.currentTarget.value);
					set((f) => ({ choice: { ...f.choice, [key]: n }, ticked: ticked(f, true) }));
				}}>
				{row.options.map((o, i) => <option value={String(i)}>{o.label}</option>)}
			</select>
		);
	} else {
		what = <span class="mf-dialog-value">{row.options[0].label}</span>;
	}
	return (
		<div class={'mf-dialog-condition mf-dialog-condition-' + row.key}>
			<input type="checkbox" id={id} checked={!!form.ticked[row.key]}
				onChange={(e) => {
					const on = e.currentTarget.checked;
					set((f) => ({ ticked: ticked(f, on) }));
				}} />
			<label for={id} class="mf-dialog-condition-label">{row.label}</label>
			{what}
			{problem && <div class="mf-dialog-problem">{problem}</div>}
		</div>
	);
}

// The messages to move: this one and/or the others found, as ticked.
function toMove(saved, data) {
	const uids = saved.tickThis ? [String(data.uid)] : [];
	if (saved.tickOthers && saved.others && saved.others.state === 'done') uids.push(...saved.others.uids);
	return uids;
}

// "Also move the other message in Inbox that matches this rule".
const alsoMove = (n, source) => (n === 1
	? `Also move the other message in ${source} that matches this rule`
	: `Also move the ${n} other messages in ${source} that match this rule`);

// After the rule is added: moving this message, and others like it.
function Moving({ saved, source, busy, error, onChange }) {
	const target = folderLabel(saved.folder);
	const others = saved.others;
	let found = null;
	if (others && others.state === 'loading') {
		found = <p class="mf-dialog-hint">Looking for other messages in {source} that this rule applies to…</p>;
	} else if (others && others.state === 'error') {
		found = <p class="mf-dialog-hint">{others.error}</p>;
	} else if (others && others.uids.length === 0) {
		found = <p class="mf-dialog-hint">No other messages in {source} match this rule.</p>;
	} else if (others) {
		found = (
			<div class="mf-dialog-move-option">
				<input type="checkbox" id="mf-dialog-move-others" checked={saved.tickOthers} disabled={busy}
					onChange={(e) => onChange({ tickOthers: e.currentTarget.checked })} />
				<label for="mf-dialog-move-others">{alsoMove(others.uids.length, source)}</label>
				{others.total > others.checked && (
					<div class="mf-dialog-hint">Only the newest {others.checked} of {others.total} possible matches were checked.</div>
				)}
			</div>
		);
	}
	return (
		<div class="mf-dialog-moving">
			<p class="mf-dialog-done" role="status">Rule added.</p>
			<div class="mf-dialog-move-option">
				<input type="checkbox" id="mf-dialog-move-this" checked={saved.tickThis} disabled={busy}
					onChange={(e) => onChange({ tickThis: e.currentTarget.checked })} />
				<label for="mf-dialog-move-this">Move this message to {target}</label>
			</div>
			{found}
			{error && <div class="mf-dialog-error" role="alert">{error}</div>}
		</div>
	);
}

// A rule (and the rules it is inside) in words, in quotes.
const quoted = (rules) => rules.map((r) => `“${conditionWords(r.condition)}”`).join(' › ');

const ruleCount = (n) => (n === 1 ? '1 rule' : `${n} rules`);

// "move this message to Shopping › Shop", "discard this message".
function doing(action, what) {
	const a = actionParts(action);
	if (a.kind === 'discard') return `discard ${what}`;
	return `${a.kind === 'forward' ? 'forward' : 'move'} ${what} to ${a.target}`;
}

// Where the rules send the message now.
function Now({ result, section }) {
	const where = section ? ` (section ${section})` : '';
	let text;
	if (!result.action) {
		text = 'No rule matches this message, so it stays in your Inbox.';
	} else if (!result.rules.length) {
		text = `Your rules ${doing(result.action.action, 'all mail that gets this far, including this message')}${where}.`;
	} else {
		text = `Your rules ${doing(result.action.action, 'this message')}, with the rule ${quoted(result.rules)}${where}.`;
	}
	const unknown = result.unknown;
	return (
		<div class="mf-dialog-now" role="status">
			<div>{text}</div>
			{unknown.length > 0 && (
				<div class="mf-dialog-hint" title={unknown.map((r) => conditionWords(r.condition)).join('\n')}>
					{ruleCount(unknown.length)} before that can't be checked here, and might match first.
				</div>
			)}
		</div>
	);
}

// Whether the new rule would decide where the message goes: a warning if
// an earlier rule catches it first, with a way to move the new rule above.
function Shadow({ after, sectionLabel, disabled, onMoveAbove }) {
	const { result, item, doc, matches } = after;
	if (matches === false) {
		return <div class="mf-dialog-warning" role="status">This rule doesn't match this message itself.</div>;
	}
	const decider = topLevelOf(result);
	if (decider && decider !== item && doc.items.indexOf(decider) < doc.items.indexOf(item)) {
		const section = sectionLabel(doc, decider);
		const by = result.rules.length ? `the rule ${quoted(result.rules)}` : 'an action that applies to all mail';
		return (
			<div class="mf-dialog-warning" role="status">
				<p>
					An earlier rule would still catch this message first: {by}
					{section ? ` (section ${section})` : ''} would {doing(result.action.action, 'it')}.
					The new rule would never see mail like it.
				</p>
				<button type="button" class="btn btn-secondary button mf-dialog-move-above" disabled={disabled}
					onClick={() => onMoveAbove(decider)}>
					Put the new rule above it
				</button>
			</div>
		);
	}
	const unknown = result.unknown.filter((r) => doc.items.indexOf(r) < doc.items.indexOf(item));
	if (unknown.length) {
		return (
			<div class="mf-dialog-hint mf-dialog-shadow-unknown" title={unknown.map((r) => conditionWords(r.condition)).join('\n')}>
				{ruleCount(unknown.length)} before the new rule can't be checked here, and might catch this message first.
			</div>
		);
	}
	return null;
}

/**
 * Shows the dialog's content in el. Returns { load(data), fail(message),
 * submit(), destroy() }.
 */
export function mount(el, host) {
	const api = {};
	render(<Dialog host={host} api={api} />, el);
	return {
		load: (d) => api.load(d),
		fail: (message) => api.fail(message),
		submit: () => api.submit(),
		destroy: () => render(null, el),
	};
}
