// Human-readable descriptions of visual model items, for the visual editor
// and its filter box.

import { decodeMUTF7 } from './utf7.js';

export const MATCH_LABELS = {
	domain: 'domain is',
	subdomain: 'subdomain of',
	domainOrSub: 'domain or subdomain of',
	endsWith: 'domain ends with',
	address: 'address is',
	contains: 'contains',
	regex: 'matches pattern',
};

/** "Shopping.Beer 52" -> "Shopping › Beer 52"; "" -> "Inbox". */
export function folderLabel(folder) {
	return folder === '' ? 'Inbox' : folder.split('.').map(decodeMUTF7).join(' › ');
}

// Where a raw /pattern/ looks, from its flags (see maildrop's Search::init).
function patternScope(flags) {
	const h = /[hH]/.test(flags);
	const b = flags.includes('b');
	if (b && h) return 'Headers or body';
	if (b) return 'Body';
	if (!h && flags.includes('w')) return 'Message';
	return 'Headers';
}

/**
 * Describes a Test as parts: [{ text, role }], role being one of
 * 'not', 'field', 'match', 'value', 'pattern'. Joined, the texts read as a
 * sentence ("From domain is example.com").
 */
export function testParts(t) {
	const parts = [];
	if (t.negate) parts.push({ text: 'not', role: 'not' });
	switch (t.type) {
	case 'header':
		parts.push({ text: t.header, role: 'field' });
		parts.push({ text: MATCH_LABELS[t.match], role: 'match' });
		parts.push({ text: t.value, role: t.match === 'regex' ? 'pattern' : 'value' });
		break;
	case 'sentTo':
		parts.push({ text: 'Sent to', role: 'field' });
		parts.push({ text: t.address, role: 'value' });
		break;
	case 'pattern': {
		const scope = patternScope(t.flags);
		parts.push({ text: scope, role: 'field' });
		parts.push({ text: scope === 'Headers' ? 'match' : 'matches', role: 'match' });
		parts.push({ text: t.pattern, role: 'pattern' });
		if (t.flags.includes('D')) parts.push({ text: '(case-sensitive)', role: 'match' });
		break;
	}
	}
	return parts;
}

/** The word joining a condition's tests. */
export function joinWord(condition) {
	return condition.op === 'or' ? 'or' : 'and';
}

/** Describes an Action as { verb, target }, e.g. { verb: 'Move to', target: 'News › Daily' }. */
export function actionParts(a) {
	switch (a.type) {
	case 'folder': return { verb: 'Move to', target: folderLabel(a.folder), kind: 'folder' };
	case 'forward': return { verb: 'Forward to', target: a.address, kind: 'forward' };
	case 'discard': return { verb: 'Discard', target: '', kind: 'discard' };
	}
	return { verb: '?', target: '', kind: 'unknown' };
}

/** Plain text describing an item and everything inside it (for filtering). */
export function searchText(item) {
	switch (item.kind) {
	case 'comment':
		return item.text;
	case 'action': {
		const p = actionParts(item.action);
		// Include the raw folder name so "Shopping.Beer" also matches.
		return `${p.verb} ${p.target} ${item.action.folder ?? ''}`;
	}
	case 'rule':
		return item.condition.tests.map((t) => testParts(t).map((p) => p.text).join(' ')).join(' ') +
			' ' + item.children.map(searchText).join(' ');
	}
	return '';
}

/** The text of a comment, without the leading "#" and space. */
export function commentText(text) {
	return text.replace(/^#\s?/, '');
}
