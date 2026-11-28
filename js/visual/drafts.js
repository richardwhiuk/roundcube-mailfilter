// Editing support for the visual editor: the fields and matches offered in
// the rule form, the templates for new rules, and folder input.

import { testProblem, actionProblem, patternFor } from './model.js';
import { encodeMUTF7, decodeMUTF7 } from './utf7.js';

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

// Folder names are stored in modified UTF-7 (as Dovecot names them on
// disk), and shown and typed as ordinary text.
export function folderToInput(folder) {
	return folder === '' ? 'Inbox' : folder.split('.').map(decodeMUTF7).join('/');
}

export function folderFromInput(text) {
	const t = text.trim();
	if (/^inbox$/i.test(t)) return '';
	return t.split('/').map((s) => encodeMUTF7(s.trim())).join('.');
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

/** Why a draft action is invalid, or null ('none' is always fine). */
export function draftActionProblem(a) {
	if (a.type === 'none') return null;
	if (a.type === 'folder') return folderInputProblem(a.folderInput);
	return actionProblem(actionFromDraft(a));
}

/**
 * Problems in a draft: { tests: (string|null)[], action: string|null, any }.
 * For a new rule sorted further by sub-rules (action type 'subrules'), the
 * action problem is that of its "otherwise" action.
 */
export function draftProblems(draft) {
	const tests = draft.tests.map((t) => testProblem(trimTest(t)));
	let action = null;
	if (draft.action) {
		action = draftActionProblem(draft.action.type === 'subrules' ? draft.action.otherwise : draft.action);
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
// New rules

/**
 * A blank draft for a new rule: "From domain is …", "Move to folder …".
 * What to match and what to do are chosen separately in the form.
 */
export function blankDraft() {
	return { tests: [blankTest('From', 'domain')], op: 'and', action: { type: 'folder', folderInput: '' } };
}

/**
 * The draft action for "Sort further with sub-rules": the new rule gets no
 * action of its own except an optional "otherwise", for mail none of its
 * sub-rules match ('none': carry on with the rules below).
 */
export function subrulesAction(previous) {
	const otherwise = previous && previous.type !== 'subrules' ? previous : { type: 'none' };
	return { type: 'subrules', otherwise };
}
