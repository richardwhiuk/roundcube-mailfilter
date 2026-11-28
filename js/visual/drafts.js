// Editing support for the visual editor: the fields and matches offered in
// the rule form, the templates for new rules, and folder input.

import { testProblem, actionProblem, patternFor } from './model.js';

// The fields a test can look at. Address headers offer the domain and
// address matches; the others only "contains" and "matches pattern".
export const FIELDS = [
	{ id: 'From', label: 'From', address: true },
	{ id: 'To', label: 'To', address: true },
	{ id: 'Cc', label: 'Cc', address: true },
	{ id: '@sentTo', label: 'Sent to (To or Cc)' },
	{ id: 'Reply-To', label: 'Reply-To', address: true },
	{ id: 'Sender', label: 'Sender', address: true },
	{ id: 'Subject', label: 'Subject' },
	{ id: 'List-Id', label: 'List-Id (mailing list)' },
	{ id: '@other', label: 'Other header…' },
	{ id: '@pattern', label: 'Pattern (advanced)' },
];

const ADDRESS_HEADERS = new Set(FIELDS.filter((f) => f.address).map((f) => f.id.toLowerCase()));
const NAMED = new Map(FIELDS.filter((f) => !f.id.startsWith('@')).map((f) => [f.id.toLowerCase(), f.id]));

/** Which entry of FIELDS a test uses. */
export function fieldOf(test) {
	if (test.type === 'sentTo') return '@sentTo';
	if (test.type === 'pattern') return '@pattern';
	return NAMED.get(test.header.toLowerCase()) ?? '@other';
}

const isAddressHeader = (name) => ADDRESS_HEADERS.has(name.toLowerCase());

const MATCH_OPTIONS_ADDRESS = [
	['domain', 'domain is'],
	['domainOrSub', 'domain or subdomain of'],
	['subdomain', 'subdomain of'],
	['address', 'address is'],
	['contains', 'contains'],
	['regex', 'matches pattern'],
];
const MATCH_OPTIONS_TEXT = [
	['contains', 'contains'],
	['regex', 'matches pattern'],
];

/**
 * The matches offered for a header test: [[value, label]]. "domain ends
 * with" (the loose form some old rules use) is only offered to a test that
 * already uses it; new rules get "domain or subdomain of".
 */
export function matchOptions(test) {
	if (test.type !== 'header') return [];
	const opts = isAddressHeader(test.header) ? [...MATCH_OPTIONS_ADDRESS] : [...MATCH_OPTIONS_TEXT];
	if (test.match === 'endsWith') opts.splice(1, 0, ['endsWith', 'domain ends with']);
	if (!opts.some(([m]) => m === test.match)) opts.push([test.match, test.match]);
	return opts;
}

/** The test after choosing a different field, keeping what still fits. */
export function changeField(test, fieldId) {
	const negate = test.negate;
	const value = test.type === 'header' ? test.value : test.type === 'sentTo' ? test.address : test.pattern;
	if (fieldId === '@sentTo') return { type: 'sentTo', address: value.includes('@') ? value : '', negate };
	if (fieldId === '@pattern') {
		const pattern = test.type === 'header' ? patternBody(test) : test.type === 'pattern' ? test.pattern : '';
		return { type: 'pattern', pattern, flags: '', negate };
	}
	const header = fieldId === '@other' ? (test.type === 'header' && !NAMED.has(test.header.toLowerCase()) ? test.header : '') : fieldId;
	let match = test.type === 'header' ? test.match : test.type === 'sentTo' ? 'address' : 'regex';
	if (!isAddressHeader(header) && !['contains', 'regex'].includes(match)) match = 'contains';
	return { type: 'header', header, match, value: test.type === 'pattern' ? test.pattern : value, negate };
}

// A header test as a raw pattern body with the same meaning (for switching
// to "Pattern"). Falls back to the header alone while the value is invalid.
function patternBody(t) {
	try {
		return patternFor(t).slice(1, -1);
	} catch {
		return `^${t.header}:.*`;
	}
}

/** A new blank test for a field. */
export function blankTest(fieldId = 'From', match = 'domain') {
	if (fieldId === '@sentTo') return { type: 'sentTo', address: '', negate: false };
	if (fieldId === '@pattern') return { type: 'pattern', pattern: '', flags: '', negate: false };
	return { type: 'header', header: fieldId === '@other' ? '' : fieldId, match, value: '', negate: false };
}

// ---------------------------------------------------------------------------
// Folders: shown and typed as "Shopping/Beer 52"; stored (Maildir++) as
// "Shopping.Beer 52". The inbox is "Inbox".

export function folderToInput(folder) {
	return folder === '' ? 'Inbox' : folder.split('.').join('/');
}

export function folderFromInput(text) {
	const t = text.trim();
	if (/^inbox$/i.test(t)) return '';
	return t.split('/').map((s) => s.trim()).join('.');
}

/** Why folder input is invalid, or null. */
export function folderInputProblem(text) {
	const t = text.trim();
	if (t === '') return 'Enter a folder, like Shopping/Offers, or Inbox.';
	if (t.includes('.')) return 'Folder names cannot contain a dot. Use / between folders, like Shopping/Offers.';
	const folder = folderFromInput(t);
	if (folder === '') return null; // the inbox
	if (folder.split('.').some((s) => s === '')) return 'Use / between folder names, like Shopping/Offers.';
	return actionProblem({ type: 'folder', folder });
}

// ---------------------------------------------------------------------------
// Drafts: what the rule form edits.
//
// { tests: Test[], op: 'and'|'or', action: Action|null }
// action is the rule's single action, when it has one (null for rules with
// sub-rules, whose actions are edited separately). For folder actions,
// draft.action.folderInput holds the text being typed.

export function draftFromRule(rule) {
	const single = rule.children.length === 1 && rule.children[0].kind === 'action';
	return {
		tests: rule.condition.tests.map((t) => ({ ...t })),
		op: rule.condition.op,
		action: single ? draftAction(rule.children[0].action) : null,
	};
}

export function draftAction(a) {
	if (a.type === 'folder') return { type: 'folder', folderInput: folderToInput(a.folder) };
	return { ...a };
}

/** The Action a draft action stands for. */
export function actionFromDraft(d) {
	if (d.type === 'folder') return { type: 'folder', folder: folderFromInput(d.folderInput) };
	if (d.type === 'forward') return { type: 'forward', address: d.address.trim() };
	return { type: 'discard' };
}

/** Problems in a draft: { tests: (string|null)[], action: string|null, any: boolean }. */
export function draftProblems(draft) {
	const tests = draft.tests.map((t) => testProblem(trimTest(t)));
	let action = null;
	if (draft.action) {
		action = draft.action.type === 'folder'
			? folderInputProblem(draft.action.folderInput)
			: actionProblem(actionFromDraft(draft.action));
	}
	return { tests, action, any: tests.some(Boolean) || !!action };
}

/** A test with surrounding spaces removed from typed values. */
export function trimTest(t) {
	if (t.type === 'sentTo') return { ...t, address: t.address.trim() };
	if (t.type === 'header') {
		// Spaces matter in "contains" text and patterns, not in domains,
		// addresses or header names.
		const keep = t.match === 'contains' || t.match === 'regex';
		return { ...t, header: t.header.trim(), value: keep ? t.value : t.value.trim() };
	}
	return t;
}

export function conditionFromDraft(draft) {
	return { op: draft.tests.length > 1 ? draft.op : 'and', tests: draft.tests.map(trimTest) };
}

// ---------------------------------------------------------------------------
// Templates for new rules (the common patterns in real filter files).

const folderAction = () => ({ type: 'folder', folderInput: '' });

export const TEMPLATES = [
	{ id: 'domain', label: 'Mail from a domain → folder', tests: [blankTest('From', 'domain')], action: folderAction },
	{ id: 'domainOrSub', label: 'Mail from a domain or its subdomains → folder', tests: [blankTest('From', 'domainOrSub')], action: folderAction },
	{ id: 'address', label: 'Mail from an address → folder', tests: [blankTest('From', 'address')], action: folderAction },
	{ id: 'sentTo', label: 'Mail sent to an address → folder', tests: [blankTest('@sentTo')], action: folderAction },
	{ id: 'subject', label: 'Subject contains … → folder', tests: [blankTest('Subject', 'contains')], action: folderAction },
	{ id: 'list', label: 'Mailing list (List-Id) → folder', tests: [blankTest('List-Id', 'contains')], action: folderAction },
	{ id: 'discard', label: 'Discard mail from a domain', tests: [blankTest('From', 'domain')], action: () => ({ type: 'discard' }) },
	{ id: 'forward', label: 'Forward mail from an address', tests: [blankTest('From', 'address')], action: () => ({ type: 'forward', address: '' }) },
	{ id: 'subrules', label: 'Mail from a domain, sorted further by sub-rules', tests: [blankTest('From', 'domain')], action: folderAction, subrules: true },
];

/** A fresh draft from a template. */
export function draftFromTemplate(tpl) {
	return { tests: tpl.tests.map((t) => ({ ...t })), op: 'and', action: tpl.action(), subrules: !!tpl.subrules };
}
