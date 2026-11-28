// After a rule is added from a message: finding other messages it applies
// to, so they can be moved too.
//
// The server narrows a folder down with an IMAP search (a substring
// search, so it finds a superset); each message found is then checked
// against the whole set of rules (matcher.js). A message is moved only if
// the new rule is what would deliver it, with no rule before it that
// can't be checked.

import { deliver, messageOf, topLevelOf } from './matcher.js';

// Header tests whose value is plain text the header must contain.
const TEXT_MATCHES = new Set(['domain', 'subdomain', 'domainOrSub', 'endsWith', 'address', 'contains']);

function term(t) {
	if (t.negate) return null;
	if (t.type === 'sentTo') return { headers: ['To', 'Cc', 'Resent-To', 'Resent-Cc'], text: t.address };
	if (t.type === 'header' && TEXT_MATCHES.has(t.match) && t.value.trim()) return { headers: [t.header], text: t.value.trim() };
	return null; // patterns: no text to search for
}

/**
 * The search for messages a condition might match:
 * { op, terms: [{ headers, text }] } (see candidates_action() in
 * mailfilter.php), or null if it can't be narrowed down. With "and", the
 * tests that can be searched for are enough; with "or", all must be.
 */
export function searchFor(condition) {
	const terms = condition.tests.map(term);
	if (condition.op === 'or' && condition.tests.length > 1) {
		return terms.includes(null) ? null : { op: 'or', terms };
	}
	const usable = terms.filter(Boolean);
	return usable.length ? { op: 'and', terms: usable } : null;
}

/**
 * The messages (as the server sends them: { uid, lines, hasaddr }) that
 * the new rule (item, in doc) would deliver: their uids.
 */
export function movable(doc, item, messages) {
	return messages.filter((m) => {
		const r = deliver(doc, messageOf(m));
		return topLevelOf(r) === item && r.unknown.length === 0;
	}).map((m) => m.uid);
}
