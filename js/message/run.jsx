// The "Run rules" dialog's content: checks the messages in a folder (or
// the selected ones) against the rules, and shows what the rules would do
// with them, grouped. Nothing is changed.
//
// mail.js puts this in a Roundcube dialog and talks to the server: `host`
// provides scan() (the folder's messages and the rules), headers(uids,
// fields) (a batch of messages), selection (the selected UIDs), mboxName
// and rulesUrl (see index.js).

import { render, Fragment } from 'preact';
import { useState, useLayoutEffect, useRef, useMemo } from 'preact/hooks';
import { readVisual } from '../visual/model.js';
import { folderLabel } from '../visual/labels.js';
import { setFolders, folderExists, foldersKnown } from '../visual/folders.js';
import { neededHeaders, addToGroups, sortedGroups, batches } from './scan.js';

/** Messages fetched per request (the server's limit, SCAN_BATCH). */
export const BATCH = 200;

const SHOW_MAX = 50;

const count = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function Run({ host, api }) {
	const [data, setData] = useState(null);
	const [loadError, setLoadError] = useState(null);
	const selection = host.selection || [];
	const [scope, setScope] = useState(selection.length > 1 ? 'selection' : 'folder');
	// state: 'scanning', 'stopped', 'done' or 'error'
	const [progress, setProgress] = useState({ state: 'scanning', done: 0, total: 0, error: null });
	const [groups, setGroups] = useState(new Map());
	const [shown, setShown] = useState({});
	// Bumped to stop a scan (Stop, a new scope, or closing the dialog).
	const run = useRef(0);

	// Layout effects: these start work straight after rendering, rather
	// than after the next frame.
	useLayoutEffect(() => {
		host.scan().then((d) => {
			setFolders(d.folders || null);
			setData(d);
		}, (e) => setLoadError(e.message));
		return () => { run.current++; };
	}, []);
	api.stop = () => { run.current++; };

	const parsed = useMemo(() => (data ? readVisual(data.rules) : null), [data]);

	// Scans when the data arrives and whenever the scope changes.
	useLayoutEffect(() => {
		if (!parsed || !parsed.ok) return;
		const token = ++run.current;
		const doc = parsed.doc;
		const fields = neededHeaders(doc);
		const uids = scope === 'selection' ? selection.map(String) : data.uids.map(String);
		const found = new Map();
		setGroups(new Map());
		setShown({});
		setProgress({ state: 'scanning', done: 0, total: uids.length, error: null });
		(async () => {
			let done = 0;
			for (const batch of batches(uids, BATCH)) {
				let res;
				try {
					res = await host.headers(batch, fields);
				} catch (e) {
					if (token === run.current) setProgress({ state: 'error', done, total: uids.length, error: e.message });
					return;
				}
				if (token !== run.current) return; // stopped
				addToGroups(found, doc, res.messages, data.folder);
				done += batch.length;
				setGroups(new Map(found));
				setProgress({ state: done < uids.length ? 'scanning' : 'done', done, total: uids.length, error: null });
			}
			if (!uids.length) setProgress({ state: 'done', done: 0, total: 0, error: null });
		})();
	}, [parsed, scope]);

	const stop = () => {
		run.current++;
		setProgress((p) => ({ ...p, state: 'stopped' }));
	};

	if (loadError) return <div class="mf-dialog-error" role="alert">{loadError}</div>;
	if (!data) return <p class="mf-dialog-loading">Loading…</p>;
	if (!parsed.ok) {
		return (
			<div class="mf-dialog-unsupported" role="alert">
				<p>Your rules can't be run here. {parsed.reason}</p>
				<p><a href={host.rulesUrl}>Open your mail filter rules</a></p>
			</div>
		);
	}

	const where = data.folder != null ? folderLabel(data.folder) : host.mboxName;
	const list = sortedGroups(groups);
	const moving = list.filter((g) => g.outcome.kind === 'move').reduce((n, g) => n + g.messages.length, 0);
	const { state, done, total } = progress;

	return (
		<div class="mf-run">
			{selection.length > 1 && (
				<fieldset class="mf-run-scope" disabled={state === 'scanning'}>
					<legend class="mf-dialog-label">Check</legend>
					<label>
						<input type="radio" name="mf-run-scope" checked={scope === 'selection'} onChange={() => setScope('selection')} />
						{' '}the {count(selection.length, 'selected message', 'selected messages')}
					</label>
					<label>
						<input type="radio" name="mf-run-scope" checked={scope === 'folder'} onChange={() => setScope('folder')} />
						{' '}all {count(data.uids.length, 'message', 'messages')} in {where}
					</label>
				</fieldset>
			)}

			<div class="mf-run-progress" role="status">
				{state === 'scanning' && (
					<>
						<progress max={total || 1} value={done} />
						<span>Checked {done.toLocaleString()} of {count(total, 'message', 'messages')}…</span>
						<button type="button" class="btn btn-secondary button mf-run-stop" onClick={stop}>Stop</button>
					</>
				)}
				{state === 'stopped' && <span>Stopped after checking {done.toLocaleString()} of {count(total, 'message', 'messages')}.</span>}
				{state === 'done' && (
					<span>
						Checked {count(total, 'message', 'messages')} in {scope === 'selection' ? 'the selection' : where}.{' '}
						{moving ? `Your rules would move ${moving.toLocaleString()} of them.` : 'Your rules would move none of them.'}
					</span>
				)}
				{state === 'error' && <span class="mf-dialog-error">{progress.error}</span>}
			</div>

			{list.length > 0 && (
				<table class="mf-run-groups">
					<tbody>
						{list.map((g) => {
							const key = g.outcome.kind === 'move' ? 'move:' + g.outcome.folder : g.outcome.kind;
							const open = !!shown[key];
							return (
								<Fragment key={key}>
									<tr class={'mf-run-group mf-run-' + g.outcome.kind}>
										<td class="mf-run-what">
											<GroupLabel outcome={g.outcome} where={where} />
										</td>
										<td class="mf-run-count">{g.messages.length.toLocaleString()}</td>
										<td class="mf-run-show">
											<button type="button" class="mf-run-toggle" aria-expanded={open ? 'true' : 'false'}
												onClick={() => setShown({ ...shown, [key]: !open })}>
												{open ? 'Hide' : 'Show'}
											</button>
										</td>
									</tr>
									{open && (
										<tr class="mf-run-messages">
											<td colSpan={3}><Messages messages={g.messages} /></td>
										</tr>
									)}
								</Fragment>
							);
						})}
					</tbody>
				</table>
			)}
		</div>
	);
}

function GroupLabel({ outcome, where }) {
	switch (outcome.kind) {
	case 'move':
		return (
			<>
				Move to {folderLabel(outcome.folder)}
				{foldersKnown() && !folderExists(outcome.folder) && <span class="mf-run-note"> (this folder doesn't exist)</span>}
			</>
		);
	case 'here': return <>Already in {where}, where the rules put them</>;
	case 'none': return <>No rule moves them: they stay in {where}</>;
	case 'forward': return <>A rule forwards them: left alone</>;
	case 'discard': return <>A rule discards them: left alone</>;
	default: return <>Can't be checked here (an earlier rule needs the message body): left alone</>;
	}
}

function formatDate(raw) {
	const d = new Date(raw);
	return Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString();
}

function Messages({ messages }) {
	const some = messages.slice(0, SHOW_MAX);
	return (
		<ul class="mf-run-list">
			{some.map((m) => (
				<li>
					<span class="mf-run-date">{formatDate(m.date)}</span>
					<span class="mf-run-from">{m.from}</span>
					<span class="mf-run-subject">{m.subject || '(no subject)'}</span>
				</li>
			))}
			{messages.length > SHOW_MAX && <li class="mf-run-more">and {(messages.length - SHOW_MAX).toLocaleString()} more</li>}
		</ul>
	);
}

/** Shows the dialog's content in el. Returns { stop(), destroy() }. */
export function mountRun(el, host) {
	const api = {};
	render(<Run host={host} api={api} />, el);
	return {
		stop: () => api.stop && api.stop(),
		destroy: () => render(null, el),
	};
}
