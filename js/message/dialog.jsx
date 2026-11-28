// The "Create rule" dialog's content: a rule for mail like the selected
// message, added to the end of the user's rules.
//
// mail.js puts this in a Roundcube dialog, whose buttons call submit(), and
// talks to the server: `host` provides save(text, hash), reload() and
// setCanSubmit(bool) (see index.js).

import { render } from 'preact';
import { useState, useEffect, useLayoutEffect, useMemo } from 'preact/hooks';
import { readVisual, testProblem } from '../visual/model.js';
import { folderToInput, folderFromInput, folderInputProblem } from '../visual/drafts.js';
import { folderExists, foldersKnown, folderNames, createFolder, onFoldersChange, setFolders } from '../visual/folders.js';
import { addRule, domainOf, suggestedFolder } from './rule.js';

function Dialog({ host, api }) {
	const [data, setData] = useState(null); // from the server; null while loading
	const [loadError, setLoadError] = useState(null);
	const [domain, setDomain] = useState(null);
	const [folderInput, setFolderInput] = useState(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(null);
	const [notice, setNotice] = useState(null);
	const [touched, setTouched] = useState(false);
	const [, setFoldersVersion] = useState(0);
	useEffect(() => onFoldersChange(() => setFoldersVersion((v) => v + 1)), []);

	// New data from the server (when the dialog opens, and after a
	// conflict). The fields are only filled in the first time.
	api.load = (d) => {
		setFolders(d.folders || null);
		setData(d);
		setLoadError(null);
		const from = d.headers.from[0];
		setDomain((v) => v ?? domainOf(from && from.address));
		const folder = suggestedFolder(d.folder);
		setFolderInput((v) => v ?? (folder === null ? '' : folderToInput(folder)));
	};
	api.fail = (message) => setLoadError(message);

	const parsed = useMemo(() => (data ? readVisual(data.rules) : null), [data]);
	const test = { type: 'header', header: 'From', match: 'domain', value: (domain ?? '').trim(), negate: false };
	const domainProblem = domain === null ? null : testProblem(test);
	const folderProblem = folderInput === null ? null : folderInputProblem(folderInput);
	const folder = folderInput === null || folderProblem ? null : folderFromInput(folderInput);
	const ready = !!(parsed && parsed.ok);
	const canSubmit = ready && !domainProblem && !folderProblem && !busy;
	// The dialog's Add rule button (outside this view) follows straight away.
	useLayoutEffect(() => host.setCanSubmit(canSubmit), [canSubmit]);

	api.submit = async () => {
		setTouched(true);
		if (!canSubmit) return;
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			const text = addRule(data.rules, { op: 'and', tests: [test] }, { type: 'folder', folder });
			// maildrop doesn't create folders (see folders.js).
			if (!folderExists(folder)) await createFolder(folder);
			await host.save(text, data.hash);
			host.done();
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

	if (loadError) return <div class="mf-dialog-error" role="alert">{loadError}</div>;
	if (!data) return <p class="mf-dialog-loading">Loading…</p>;
	if (!parsed.ok) {
		return (
			<div class="mf-dialog-unsupported" role="alert">
				<p>Rules can't be added here, because this dialog can't read your rules: {parsed.reason}</p>
				<p><a href={host.rulesUrl}>Open your mail filter rules</a> to add a rule there.</p>
			</div>
		);
	}

	const showDomain = touched && domainProblem;
	const showFolder = touched && folderProblem;
	const missing = folder !== null && foldersKnown() && !folderExists(folder);
	return (
		<form class="mf-dialog-form" onSubmit={(e) => { e.preventDefault(); api.submit(); }}>
			<div class="mf-dialog-row">
				<label class="mf-dialog-label" for="mf-dialog-domain">If the sender's domain is</label>
				<input id="mf-dialog-domain" class={'form-control' + (showDomain ? ' is-invalid' : '')} value={domain}
					placeholder="example.com" aria-invalid={showDomain ? 'true' : 'false'} disabled={busy}
					onInput={(e) => setDomain(e.currentTarget.value)} />
				{showDomain && <div class="mf-dialog-problem">{domainProblem}</div>}
			</div>
			<div class="mf-dialog-row">
				<label class="mf-dialog-label" for="mf-dialog-folder">Move it to the folder</label>
				<input id="mf-dialog-folder" class={'form-control' + (showFolder ? ' is-invalid' : '')} value={folderInput}
					list="mf-dialog-folders" placeholder="Folder/Subfolder" aria-invalid={showFolder ? 'true' : 'false'}
					disabled={busy} onInput={(e) => setFolderInput(e.currentTarget.value)} />
				<datalist id="mf-dialog-folders">{folderNames().map((f) => <option value={folderToInput(f)} />)}</datalist>
				{showFolder && <div class="mf-dialog-problem">{folderProblem}</div>}
				{missing && <div class="mf-dialog-note">There's no folder “{folderInput.trim()}” yet. It will be created.</div>}
			</div>
			<p class="mf-dialog-hint">The rule is added at the end of your rules.</p>
			{notice && <div class="mf-dialog-notice" role="status">{notice}</div>}
			{error && <div class="mf-dialog-error" role="alert">{error}</div>}
			{/* Lets Enter submit the form; the visible buttons are the dialog's. */}
			<button type="submit" hidden tabIndex={-1} />
		</form>
	);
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
