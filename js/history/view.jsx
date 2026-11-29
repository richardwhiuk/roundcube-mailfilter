// The History tab: the saved versions of the rules (the current file and
// the backups bin/mailfilter-rules keeps), what each save changed or how a
// version differs from the rules in the editor now, and Restore.
//
// api.list(): Promise of the versions, newest first (see history_action
//   in mailfilter.php): [{ name, current, time, size, date, full }].
// api.load(name): Promise of a version's text.
// api.currentText(): the rules in the editor now (unsaved edits included).
// api.restore(text, version): puts a version into the editor.

import { render } from 'preact';
import { useState, useEffect, useMemo, useRef } from 'preact/hooks';
import { diffLines, hunks, diffStats, splitRows } from './diff.js';
import { compareVersions, summaryText } from './summary.js';
import { testParts, joinWord, actionParts } from '../visual/labels.js';

/** Diffs longer than this many lines are shown in part until asked. */
export const SHOW_LINES = 1500;

/** Each kind of change lists this many rules before "and N more". */
export const SHOW_RULES = 10;

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// A version's file name for Download: mailfilter-20261129T120930Z.txt.
export function downloadName(version) {
	const stamp = version.current
		? new Date(version.time * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
		: version.name.replace(/^\.mailfilter\./, '');
	return `mailfilter-${stamp}.txt`;
}

function download(text, name) {
	const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
	const a = document.createElement('a');
	a.href = url;
	a.download = name;
	a.style.display = 'none';
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One line for the list: what a save changed, by rule if possible. */
function changeLine(before, after) {
	const c = compareVersions(before, after);
	if (c) return summaryText(c) || (before === after ? 'No changes' : 'Comments or layout only');
	const s = diffStats(diffLines(before, after));
	return `+${s.added} −${s.removed} lines`;
}

// A rule as the visual view shows it (field in bold, values in
// monospace, the action as a chip), boxed so it's clear where it ends.
function RuleText({ entry, title }) {
	const { rule, depth } = entry;
	const out = [];
	rule.condition.tests.forEach((t, n) => {
		if (n) out.push(<span class="mf-join"> {joinWord(rule.condition)} </span>);
		testParts(t).forEach((p, k) => {
			if (k) out.push(' ');
			out.push(<span class={'mf-' + p.role}>{p.text}</span>);
		});
	});
	const actions = rule.children.filter((c) => c.kind === 'action');
	return (
		<span class="mf-change-rule" title={title ?? entry.words}>
			{depth > 0 && <span class="mf-match">sub-rule: </span>}
			<span class="mf-condition">{out}</span>
			{actions.map((c, i) => {
				const p = actionParts(c.action);
				return (
					<span key={i}>
						{' '}
						<span class={'mf-action-chip mf-action-' + p.kind}>
							<span class="mf-verb">{p.kind === 'discard' ? p.verb : '→ '}</span>
							{p.kind === 'forward' && <span class="mf-verb">forward to </span>}
							{p.target && <span class="mf-target">{p.target}</span>}
						</span>
					</span>
				);
			})}
			{!actions.length && rule.children.some((c) => c.kind === 'rule') && <span class="mf-match"> → sub-rules</span>}
		</span>
	);
}

// The changes, rule by rule.
export function Changes({ before, after }) {
	const c = useMemo(() => compareVersions(before, after), [before, after]);
	if (!c) return null;
	const where = (section) => (section ? <span class="mf-change-where"> in {section}</span> : null);
	const groups = [
		['Added', 'mf-change-added', c.added.map((e) => <><RuleText entry={e} />{where(e.section)}</>)],
		['Removed', 'mf-change-removed', c.removed.map((e) => <><RuleText entry={e} />{where(e.section)}</>)],
		['Changed', 'mf-change-changed', c.changed.map(({ before: b, after: a }) => (
			<><RuleText entry={b} /> <span class="mf-change-arrow">became</span> <RuleText entry={a} />{where(a.section)}</>
		))],
		['Combined', 'mf-change-changed', c.combined.map(({ from, into }) => (
			<>
				<span class="mf-change-arrow">{from.length} rules combined into</span>{' '}
				<RuleText entry={into} title={'Combined from:\n' + from.map((e) => e.words).join('\n')} />
				{where(into.section)}
			</>
		))],
		['Moved', 'mf-change-moved', c.moved.map((m) => (
			<><RuleText entry={m.entry} /><span class="mf-change-where"> from {m.from ?? 'the start'} to {m.to ?? 'the start'}</span></>
		))],
		['Sections added', 'mf-change-added', c.sectionsAdded.map((t) => <>{t}</>)],
		['Sections removed', 'mf-change-removed', c.sectionsRemoved.map((t) => <>{t}</>)],
		['Sections renamed', 'mf-change-changed', c.sectionsRenamed.map((r) => <>{r.from} <span class="mf-change-arrow">became</span> {r.to}</>)],
	].filter((g) => g[2].length);
	if (!groups.length) return null;
	return (
		<div class="mf-changes">
			{groups.map(([label, cls, items]) => (
				<div class={`mf-change-group ${cls}`} key={label}>
					<div class="mf-change-label">{label} ({items.length})</div>
					<ul>
						{items.slice(0, SHOW_RULES).map((x, i) => <li key={i}>{x}</li>)}
						{items.length > SHOW_RULES && <li class="mf-change-more">and {items.length - SHOW_RULES} more</li>}
					</ul>
				</div>
			))}
		</div>
	);
}

// Unified or split (side by side): remembered in the browser, falling
// back to this page if storage isn't allowed.
const LAYOUT_KEY = 'mailfilter.diffLayout';
let layoutPref = null;
function readLayout() {
	if (layoutPref) return layoutPref;
	try {
		layoutPref = window.localStorage.getItem(LAYOUT_KEY) === 'split' ? 'split' : 'unified';
	} catch (e) {
		layoutPref = 'unified';
	}
	return layoutPref;
}
function writeLayout(layout) {
	layoutPref = layout;
	try {
		window.localStorage.setItem(LAYOUT_KEY, layout);
	} catch (e) {
		// Remembered for this page only.
	}
}

const sign = (l) => (l.type === 'add' ? '+' : l.type === 'del' ? '−' : '');
const signLabel = (l) => (l.type === 'add' ? 'added' : l.type === 'del' ? 'removed' : undefined);

function UnifiedLines({ lines }) {
	return (
		<table class="mf-diff-lines">
			<tbody>
				{lines.map((l, j) => (
					<tr class={`mf-diff-${l.type}`} key={j}>
						<td class="mf-diff-num">{l.a ?? ''}</td>
						<td class="mf-diff-num">{l.b ?? ''}</td>
						<td class="mf-diff-sign" aria-label={signLabel(l)}>{sign(l)}</td>
						<td class="mf-diff-text">{l.text}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

// One side of a split row: the line's number, sign and text, or empty
// cells where that side has no line.
function Side({ line, num }) {
	if (!line) {
		return <><td class="mf-diff-num mf-diff-empty" /><td class="mf-diff-sign mf-diff-empty" /><td class="mf-diff-text mf-diff-empty" /></>;
	}
	const cls = `mf-diff-${line.type}`;
	return (
		<>
			<td class={`mf-diff-num ${cls}`}>{line[num]}</td>
			<td class={`mf-diff-sign ${cls}`} aria-label={signLabel(line)}>{sign(line)}</td>
			<td class={`mf-diff-text ${cls}`}>{line.text}</td>
		</>
	);
}

function SplitLines({ lines }) {
	return (
		<table class="mf-diff-lines mf-diff-split">
			<colgroup>
				<col class="mf-diff-col-num" /><col class="mf-diff-col-sign" /><col />
				<col class="mf-diff-col-num" /><col class="mf-diff-col-sign" /><col />
			</colgroup>
			<tbody>
				{splitRows(lines).map((r, j) => (
					<tr key={j}>
						<Side line={r.left} num="a" />
						<Side line={r.right} num="b" />
					</tr>
				))}
			</tbody>
		</table>
	);
}

export function Diff({ before, after, empty }) {
	const [all, setAll] = useState(false);
	const [layout, setLayout] = useState(readLayout);
	const choose = (l) => {
		writeLayout(l);
		setLayout(l);
	};
	const { parts, stats } = useMemo(() => {
		const d = diffLines(before, after);
		return { parts: hunks(d), stats: diffStats(d) };
	}, [before, after]);
	useEffect(() => setAll(false), [before, after]);

	if (!parts.length) return <p class="mf-history-note">{empty}</p>;
	let budget = all ? Infinity : SHOW_LINES;
	const shown = [];
	for (const h of parts) {
		if (budget <= 0) break;
		shown.push(budget >= h.lines.length ? h : { ...h, lines: h.lines.slice(0, budget), cut: true });
		budget -= h.lines.length;
	}
	const total = parts.reduce((n, h) => n + h.lines.length, 0);
	return (
		<div class="mf-diff">
			<div class="mf-diff-stats">
				<span>
					<span class="mf-diff-added">{plural(stats.added, 'line', 'lines')} added</span>
					{', '}
					<span class="mf-diff-removed">{plural(stats.removed, 'line', 'lines')} removed</span>
				</span>
				<span class="mf-diff-layout" role="group" aria-label="Diff layout">
					{[['unified', 'Unified'], ['split', 'Split']].map(([value, label]) => (
						<button
							type="button"
							key={value}
							class={`mf-diff-layout-${value}${layout === value ? ' selected' : ''}`}
							aria-pressed={layout === value ? 'true' : 'false'}
							onClick={() => choose(value)}
						>
							{label}
						</button>
					))}
				</span>
			</div>
			{shown.map((h, i) => {
				const first = h.lines.find((l) => l.b !== null) ?? h.lines[0];
				return (
					<div class="mf-hunk" key={i}>
						<div class="mf-hunk-head">
							{h.section ? <>In <strong>{h.section}</strong></> : 'At the start'}
							<span class="mf-hunk-where">{first.b !== null ? `line ${first.b}` : `old line ${first.a}`}</span>
						</div>
						{layout === 'split' ? <SplitLines lines={h.lines} /> : <UnifiedLines lines={h.lines} />}
					</div>
				);
			})}
			{total > SHOW_LINES && !all && (
				<p class="mf-history-note">
					Showing {SHOW_LINES} of {total} lines.{' '}
					<button type="button" class="btn btn-secondary button mf-diff-all" onClick={() => setAll(true)}>Show all</button>
				</p>
			)}
		</div>
	);
}

function HistoryView({ api, shown }) {
	const [versions, setVersions] = useState({ state: 'loading' });
	const [selected, setSelected] = useState(null);
	const [mode, setMode] = useState('save');
	// Loaded texts, by name: { text } or { error }. Versions don't change,
	// except the current file, which is loaded again each time.
	const [texts, setTexts] = useState({});
	const asked = useRef(new Set());
	const listRef = useRef(null);

	// The list, again each time the tab is shown (a save elsewhere may
	// have added a version).
	useEffect(() => {
		let live = true;
		asked.current.delete('.mailfilter');
		setTexts((t) => {
			const { '.mailfilter': _, ...rest } = t;
			return rest;
		});
		api.list().then(
			(list) => {
				if (!live) return;
				setVersions({ state: 'ok', list });
				setSelected((s) => (list.some((v) => v.name === s) ? s : list[0]?.name ?? null));
			},
			(e) => live && setVersions({ state: 'error', message: e.message }),
		);
		return () => { live = false; };
	}, [shown]);

	const list = versions.state === 'ok' ? versions.list : [];
	const index = list.findIndex((v) => v.name === selected);
	const version = list[index] ?? null;
	const earlier = index >= 0 ? list[index + 1] ?? null : null;

	// Load the texts the diff needs straight away, then the rest one at a
	// time, newest first, for the summaries in the list.
	const needed = version ? (mode === 'save' ? [version, earlier] : [version]).filter(Boolean) : [];
	const inFlight = useRef(0);
	const fetchText = (v) => {
		asked.current.add(v.name);
		inFlight.current++;
		const done = (value) => {
			inFlight.current--;
			setTexts((t) => ({ ...t, [v.name]: value }));
		};
		api.load(v.name).then((text) => done({ text }), (e) => done({ error: e.message }));
	};
	useEffect(() => {
		for (const v of needed) {
			if (!asked.current.has(v.name)) fetchText(v);
		}
		if (inFlight.current === 0) {
			const next = list.find((v) => !asked.current.has(v.name));
			if (next) fetchText(next);
		}
	});

	// What each save changed, for the list, worked out once per pair.
	const summaries = useRef(new Map());
	const changeOf = (i) => {
		const v = list[i];
		const prev = list[i + 1];
		const after = v && texts[v.name]?.text;
		const before = prev && texts[prev.name]?.text;
		if (after === undefined || before === undefined) return null;
		const key = `${prev.name}|${v.name}|${v.current ? shown : ''}`;
		if (!summaries.current.has(key)) summaries.current.set(key, changeLine(before, after));
		return summaries.current.get(key);
	};

	const select = (i) => {
		const v = list[Math.max(0, Math.min(list.length - 1, i))];
		if (!v) return;
		setSelected(v.name);
		listRef.current?.querySelector(`[data-name="${v.name}"]`)?.focus();
	};
	const onListKey = (e) => {
		if (e.key === 'ArrowDown') select(index + 1);
		else if (e.key === 'ArrowUp') select(index - 1);
		else if (e.key === 'Home') select(0);
		else if (e.key === 'End') select(list.length - 1);
		else return;
		e.preventDefault();
	};

	if (versions.state === 'loading') return <div class="mf-history"><p class="mf-history-note">Loading the saved versions…</p></div>;
	if (versions.state === 'error') return <div class="mf-history"><p class="mf-error">{versions.message}</p></div>;
	if (!list.length) return <div class="mf-history"><p class="mf-history-note">There are no saved versions yet.</p></div>;

	const now = api.currentText();
	const textOf = (v) => texts[v.name];
	const failed = needed.map(textOf).find((t) => t && t.error);
	const ready = needed.every((v) => textOf(v) && 'text' in textOf(v));
	const own = version && textOf(version)?.text;
	const same = own !== undefined && own === now;

	let body;
	if (failed) {
		body = <p class="mf-error">{failed.error}</p>;
	} else if (mode === 'save' && !earlier) {
		body = (
			<p class="mf-history-note">
				{list.length === 1
					? 'No earlier versions are kept yet. One is kept each time you save.'
					: 'This is the oldest version kept, so there is nothing earlier to compare it with.'}
			</p>
		);
	} else if (!ready) {
		body = <p class="mf-history-note">Loading…</p>;
	} else if (mode === 'save') {
		body = (
			<>
				<Changes before={textOf(earlier).text} after={own} />
				<Diff before={textOf(earlier).text} after={own} empty="This save didn't change anything." />
			</>
		);
	} else {
		body = (
			<>
				<Changes before={own} after={now} />
				<Diff
					before={own}
					after={now}
					empty={version.current ? 'There are no unsaved changes.' : 'This version is the same as your rules now.'}
				/>
			</>
		);
	}

	return (
		<div class="mf-history">
			<ul class="mf-history-list" ref={listRef} aria-label="Saved versions" onKeyDown={onListKey}>
				{list.map((v, i) => {
					const change = changeOf(i);
					return (
					<li key={v.name}>
						<button
							type="button"
							class={`mf-history-item${v.name === selected ? ' selected' : ''}`}
							aria-current={v.name === selected ? 'true' : undefined}
							tabindex={v.name === selected ? 0 : -1}
							data-name={v.name}
							title={v.full}
							onClick={() => setSelected(v.name)}
						>
							<span class="mf-history-date">{v.current ? 'Current version' : v.date}</span>
							<span class="mf-history-meta">{v.current ? `${v.date} · ${kb(v.size)}` : kb(v.size)}</span>
							{change && <span class="mf-history-change">{change}</span>}
						</button>
					</li>
					);
				})}
			</ul>
			<div class="mf-history-main">
				<div class="mf-history-bar">
					<span class="mf-history-title">
						{version.current ? 'Current version, saved ' : 'Saved '}{version.full}
					</span>
					<span class="mf-history-modes" role="radiogroup" aria-label="Compare">
						<label>
							<input type="radio" name="mf-history-mode" checked={mode === 'save'} onChange={() => setMode('save')} />
							What this save changed
						</label>
						<label>
							<input type="radio" name="mf-history-mode" checked={mode === 'now'} onChange={() => setMode('now')} />
							Compared with your rules now
						</label>
					</span>
					<span class="mf-history-actions">
					<button
						type="button"
						class="btn btn-secondary button mf-history-download"
						disabled={own === undefined}
						title={`Save this version as a file (${downloadName(version)})`}
						onClick={() => download(own, downloadName(version))}
					>
						Download
					</button>
					{!version.current && (
						<button
							type="button"
							class="btn btn-primary button mainaction mf-history-restore"
							disabled={own === undefined || same}
							title={same ? 'This version is the same as your rules now.' : 'Put this version in the editor. It isn’t saved until you press Save.'}
							onClick={() => api.restore(own, version)}
						>
							Restore this version
						</button>
					)}
					</span>
				</div>
				<div class="mf-history-body">{body}</div>
			</div>
		</div>
	);
}

export function mountHistory(el, api) {
	let shown = 0;
	return {
		/** Renders the tab, reloading the list of versions. */
		show() {
			shown++;
			render(<HistoryView api={api} shown={shown} />, el);
		},
	};
}
