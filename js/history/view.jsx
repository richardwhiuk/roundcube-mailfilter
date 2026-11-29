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
import { diffLines, hunks, diffStats } from './diff.js';

/** Diffs longer than this many lines are shown in part until asked. */
export const SHOW_LINES = 1500;

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function Diff({ before, after, empty }) {
	const [all, setAll] = useState(false);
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
			<p class="mf-diff-stats">
				<span class="mf-diff-added">{plural(stats.added, 'line', 'lines')} added</span>
				{', '}
				<span class="mf-diff-removed">{plural(stats.removed, 'line', 'lines')} removed</span>
			</p>
			{shown.map((h, i) => {
				const first = h.lines.find((l) => l.b !== null) ?? h.lines[0];
				return (
					<div class="mf-hunk" key={i}>
						<div class="mf-hunk-head">
							{h.section ? <>In <strong>{h.section}</strong></> : 'At the start'}
							<span class="mf-hunk-where">{first.b !== null ? `line ${first.b}` : `old line ${first.a}`}</span>
						</div>
						<table class="mf-diff-lines">
							<tbody>
								{h.lines.map((l, j) => (
									<tr class={`mf-diff-${l.type}`} key={j}>
										<td class="mf-diff-num">{l.a ?? ''}</td>
										<td class="mf-diff-num">{l.b ?? ''}</td>
										<td class="mf-diff-sign" aria-label={l.type === 'add' ? 'added' : l.type === 'del' ? 'removed' : undefined}>
											{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ''}
										</td>
										<td class="mf-diff-text">{l.text}</td>
									</tr>
								))}
							</tbody>
						</table>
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

	// Load the texts the diff needs.
	const needed = version ? (mode === 'save' ? [version, earlier] : [version]).filter(Boolean) : [];
	useEffect(() => {
		for (const v of needed) {
			if (asked.current.has(v.name)) continue;
			asked.current.add(v.name);
			api.load(v.name).then(
				(text) => setTexts((t) => ({ ...t, [v.name]: { text } })),
				(e) => setTexts((t) => ({ ...t, [v.name]: { error: e.message } })),
			);
		}
	});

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
		body = <Diff before={textOf(earlier).text} after={own} empty="This save didn't change anything." />;
	} else {
		body = (
			<Diff
				before={own}
				after={now}
				empty={version.current ? 'There are no unsaved changes.' : 'This version is the same as your rules now.'}
			/>
		);
	}

	return (
		<div class="mf-history">
			<ul class="mf-history-list" ref={listRef} aria-label="Saved versions" onKeyDown={onListKey}>
				{list.map((v) => (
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
						</button>
					</li>
				))}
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
