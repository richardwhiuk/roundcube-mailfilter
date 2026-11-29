// "Review your changes" before saving the rules page: what will change,
// rule by rule and line by line (as in the History tab), with Save and
// Cancel. A modal inside the settings page itself (not Roundcube's popup,
// which Elastic may open in the outer page, without this plugin's styles).

import { render } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { Changes, Diff } from './view.jsx';

function Review({ before, after, note, onSave, onCancel }) {
	const ref = useRef(null);
	const saveRef = useRef(null);
	useEffect(() => {
		saveRef.current?.focus();
	}, []);
	// Escape cancels; Tab stays inside the dialog.
	const onKeyDown = (e) => {
		if (e.key === 'Escape') {
			e.preventDefault();
			onCancel();
			return;
		}
		if (e.key !== 'Tab') return;
		const focusable = [...ref.current.querySelectorAll('button, input, [tabindex="0"]')].filter((x) => !x.disabled);
		if (!focusable.length) return;
		const first = focusable[0];
		const last = focusable[focusable.length - 1];
		const active = ref.current.ownerDocument.activeElement;
		if (e.shiftKey && active === first) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && active === last) {
			e.preventDefault();
			first.focus();
		}
	};
	return (
		<div class="mf-review-overlay">
			<div class="mf-review" role="dialog" aria-modal="true" aria-labelledby="mf-review-title" ref={ref} onKeyDown={onKeyDown}>
				<h2 class="mf-review-title" id="mf-review-title">Review your changes</h2>
				<div class="mf-review-body">
					{note && <p class="mf-history-note">{note}</p>}
					{before != null && (
						<>
							<Changes before={before} after={after} />
							<Diff before={before} after={after} empty="Nothing has changed." />
						</>
					)}
				</div>
				<div class="mf-review-buttons">
					<button type="button" class="btn btn-secondary button mf-review-cancel" onClick={onCancel}>Cancel</button>
					<button type="button" class="btn btn-primary button mainaction mf-review-save" ref={saveRef} onClick={onSave}>Save</button>
				</div>
			</div>
		</div>
	);
}

/**
 * Shows the review. before: the saved rules (null if they couldn't be
 * fetched; note then says why). Calls onSave or onCancel once, after
 * closing it.
 */
export function reviewChanges({ before, after, note, onSave, onCancel }) {
	const doc = document;
	const host = doc.createElement('div');
	host.className = 'mf-review-host';
	doc.body.appendChild(host);
	const returnFocus = doc.activeElement;
	let done = false;
	const close = (fn) => () => {
		if (done) return;
		done = true;
		render(null, host);
		host.remove();
		returnFocus?.focus?.();
		fn?.();
	};
	render(<Review before={before} after={after} note={note} onSave={close(onSave)} onCancel={close(onCancel)} />, host);
	return { cancel: close(onCancel) };
}
