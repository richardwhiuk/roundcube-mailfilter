// The "Run rules" dialog's content: checks the messages in a folder (or
// the selected ones) against the rules, shows what the rules would do with
// them, grouped, and moves the groups that are ticked.
//
// mail.js puts this in a Roundcube dialog, whose main button calls
// submit(), and talks to the server: `host` provides scan() (the folder's
// messages and the rules), headers(uids, fields) (a batch of messages),
// move(uids, folder), createFolder(name), refresh() (the message list),
// setSubmit({ enabled, text }) (the main button), selection (the selected
// UIDs), mboxName and rulesUrl (see index.js).

import { render, Fragment } from 'preact';
import { useState, useLayoutEffect, useRef, useMemo } from 'preact/hooks';
import { readVisual } from '../visual/model.js';
import { folderLabel } from '../visual/labels.js';
import { setFolders, folderExists, foldersKnown, createFolder } from '../visual/folders.js';
import { neededHeaders, addToGroups, sortedGroups, batches } from './scan.js';

/** Messages fetched per request (the server's limit, SCAN_BATCH). */
export const BATCH = 200;

/** Messages moved per request (the server's limit, MAX_MOVE, is 1000). */
export const MOVE_BATCH = 500;

const keyOf = (g) => (g.outcome.kind === 'move' ? 'move:' + g.outcome.folder : g.outcome.kind);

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
	// Groups unticked (moves are ticked unless unticked).
	const [unticked, setUnticked] = useState({});
	// Moving: state 'idle', 'moving', 'done', 'stopped' or 'error'.
	const idle = { state: 'idle', done: 0, total: 0, error: null };
	const [moving, setMoving] = useState(idle);
	// Bumped to stop a scan (Stop, a new scope, or closing the dialog).
	const run = useRef(0);
	// Bumped to stop moving.
	const moveRun = useRef(0);

	// Layout effects: these start work straight after rendering, rather
	// than after the next frame.
	useLayoutEffect(() => {
		host.scan().then((d) => {
			setFolders(d.folders || null);
			setData(d);
		}, (e) => setLoadError(e.message));
		return () => {
			run.current++;
			moveRun.current++;
		};
	}, []);
	api.stop = () => {
		run.current++;
		moveRun.current++;
	};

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
		setUnticked({});
		setMoving(idle);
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

	// The moves ticked: [{ key, folder, uids }].
	const ticked = sortedGroups(groups).filter((g) => g.outcome.kind === 'move' && !unticked[keyOf(g)])
		.map((g) => ({ key: keyOf(g), folder: g.outcome.folder, uids: g.messages.map((m) => m.uid) }));
	const tickedCount = ticked.reduce((n, j) => n + j.uids.length, 0);
	const scanned = progress.state === 'done' || progress.state === 'stopped';
	const canMove = scanned && moving.state !== 'moving' && tickedCount > 0;
	useLayoutEffect(() => {
		host.setSubmit({ enabled: canMove, text: tickedCount ? `Move ${count(tickedCount, 'message', 'messages')}` : 'Move' });
	}, [canMove, tickedCount]);

	// Messages moved leave their group, so what's listed is what's left.
	const removeMoved = (key, uids) => setGroups((prev) => {
		const next = new Map(prev);
		const g = next.get(key);
		if (!g) return prev;
		const gone = new Set(uids);
		const rest = g.messages.filter((m) => !gone.has(m.uid));
		if (rest.length) next.set(key, { ...g, messages: rest });
		else next.delete(key);
		return next;
	});

	api.submit = async () => {
		if (!canMove) return;
		const token = ++moveRun.current;
		const jobs = ticked;
		const total = tickedCount;
		let done = 0;
		setMoving({ state: 'moving', done, total, error: null });
		const finish = (state, error = null) => {
			setMoving({ state, done, total, error });
			if (done) host.refresh();
		};
		for (const job of jobs) {
			try {
				// maildrop doesn't create folders, and moving needs one.
				if (foldersKnown() && !folderExists(job.folder)) await createFolder(job.folder);
			} catch (e) {
				finish('error', e.message);
				return;
			}
			for (const batch of batches(job.uids, MOVE_BATCH)) {
				if (token !== moveRun.current) {
					finish('stopped');
					return;
				}
				try {
					await host.move(batch, job.folder);
				} catch (e) {
					finish('error', e.message);
					return;
				}
				done += batch.length;
				removeMoved(job.key, batch);
				setMoving({ state: 'moving', done, total, error: null });
			}
		}
		finish('done');
	};

	const stopMoving = () => { moveRun.current++; };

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
	const moveCount = list.filter((g) => g.outcome.kind === 'move').reduce((n, g) => n + g.messages.length, 0);
	const { state, done, total } = progress;

	return (
		<div class="mf-run">
			{selection.length > 1 && (
				<fieldset class="mf-run-scope" disabled={state === 'scanning' || moving.state === 'moving'}>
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

			{moving.state !== 'idle' && <MoveProgress moving={moving} onStop={stopMoving} />}

			<div class={'mf-run-progress' + (moving.state !== 'idle' ? ' mf-run-checked' : '')} role="status">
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
						{moveCount ? `Your rules would move ${moveCount.toLocaleString()} of them.` : 'Your rules would move none of them.'}
					</span>
				)}
				{state === 'error' && <span class="mf-dialog-error">{progress.error}</span>}
			</div>

			{list.length > 0 && (
				<table class="mf-run-groups">
					<tbody>
						{list.map((g) => {
							const key = keyOf(g);
							const open = !!shown[key];
							const tickId = 'mf-run-tick-' + key.replace(/[^A-Za-z0-9-]/g, '_');
							return (
								<Fragment key={key}>
									<tr class={'mf-run-group mf-run-' + g.outcome.kind}>
										<td class="mf-run-what">
											{g.outcome.kind === 'move'
												? (
													<label class="mf-run-tick" for={tickId}>
														<input type="checkbox" id={tickId} checked={!unticked[key]} disabled={moving.state === 'moving'}
															onChange={(e) => {
																const on = e.currentTarget.checked;
																setUnticked((u) => ({ ...u, [key]: !on }));
															}} />
														<span><GroupLabel outcome={g.outcome} where={where} /></span>
													</label>
												)
												: <GroupLabel outcome={g.outcome} where={where} />}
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

function MoveProgress({ moving, onStop }) {
	const { state, done, total, error } = moving;
	const of = `${done.toLocaleString()} of ${count(total, 'message', 'messages')}`;
	return (
		<div class={'mf-run-moving mf-run-moving-' + state} role="status">
			{state === 'moving' && (
				<>
					<progress max={total || 1} value={done} />
					<span>Moved {of}…</span>
					<button type="button" class="btn btn-secondary button mf-run-stop" onClick={onStop}>Stop</button>
				</>
			)}
			{state === 'done' && <span>Moved {count(done, 'message', 'messages')}.</span>}
			{state === 'stopped' && <span>Stopped after moving {of}. The rest are still listed below.</span>}
			{state === 'error' && (
				<span>
					{done ? `Moved ${of}, then: ` : ''}{error}{done ? ' The rest are still listed below.' : ''}
				</span>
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

/** Shows the dialog's content in el. Returns { submit(), stop(), destroy() }. */
export function mountRun(el, host) {
	const api = {};
	render(<Run host={host} api={api} />, el);
	return {
		submit: () => (api.submit ? api.submit() : Promise.resolve()),
		stop: () => api.stop && api.stop(),
		destroy: () => render(null, el),
	};
}
