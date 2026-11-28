// Runs the rules against a message, as maildrop would deliver it: which
// rule decides where it goes, and which rules can't be checked here.
//
// How maildrop 3.2.1 matches (search.C, rfc2045decodemsgtoutf8.c and
// recipenode.C in its source):
// - A /pattern/ is tried against each header line, written "Name: value"
//   with one space after the colon. Values are decoded to UTF-8 (address
//   headers are written as address lists) and folded lines joined. The
//   server prepares these lines (message_headers() in mailfilter.php).
// - Patterns ignore case unless they have the D flag. Flags b and w also
//   search the body, which isn't available here.
// - $NAME and ${NAME} in a pattern are replaced by variables first.
// - hasaddr("a@b") compares lower-cased addresses in To, Cc, Resent-To
//   and Resent-Cc.
// - The first delivery (to, or exit) ends processing. Mail no rule
//   delivers goes to the inbox.
//
// Patterns are PCRE; here they run as JavaScript regular expressions,
// which match the same way for everything except some PCRE-only syntax.
// Patterns using that syntax aren't run: their result is null ("can't
// tell"), as is any test that needs the body or a variable.
//
// Only the message's own headers are known here. maildrop also searches
// the headers of MIME parts (such as an attached message), which can
// rarely make a pattern match there that doesn't here.

import { patternFor } from '../visual/model.js';

/** A message as maildrop sees it, from the server's header data. */
export function messageOf(headers) {
	return {
		lines: (headers.lines || []).map(([name, value]) => `${name}: ${value}`),
		hasaddr: new Set((headers.hasaddr || []).map((a) => a.toLowerCase())),
	};
}

// A variable ($NAME or ${NAME}) not escaped with a backslash.
function hasVariable(body) {
	for (let i = 0; i < body.length; i++) {
		if (body[i] === '\\') i++;
		else if (body[i] === '$' && /[A-Za-z0-9_{]/.test(body[i + 1] || '')) return true;
	}
	return false;
}

// Syntax that PCRE and JavaScript read differently, or JavaScript
// accepts with another meaning: escapes of letters other than the common
// ones (\h, \R, \Q, \A, \Z, \p, ...), \x{...}, POSIX classes ([:alpha:]),
// and (? groups other than (?:, (?=, (?!, (?<= and (?<!.
function pcreOnly(body) {
	for (let i = 0; i < body.length; i++) {
		const c = body[i];
		if (c === '\\') {
			const n = body[i + 1] || '';
			if (/[A-Za-z]/.test(n) && !/[dDwWsSbBnrtf]/.test(n)) {
				if (!(n === 'x' && /^[0-9A-Fa-f]{2}/.test(body.slice(i + 2, i + 4)))) return true;
			}
			i++;
		} else if (c === '[' && body[i + 1] === ':') {
			return true;
		} else if (c === '(' && body[i + 1] === '?' && !/^\(\?(?::|=|!|<=|<!)/.test(body.slice(i, i + 4))) {
			return true;
		}
	}
	return false;
}

const cache = new Map();
function compile(body, caseSensitive) {
	const key = (caseSensitive ? 'D' : '') + '/' + body;
	if (!cache.has(key)) {
		let re = null;
		if (!pcreOnly(body)) {
			try {
				re = new RegExp(body, caseSensitive ? '' : 'i');
			} catch {
				re = null;
			}
		}
		cache.set(key, re);
	}
	return cache.get(key);
}

/** Whether a /pattern/ (body and flags) matches: true, false, or null. */
export function patternResult(body, flags, msg) {
	const headers = !/[hHb]/.test(flags) || /[hH]/.test(flags);
	const inBody = flags.includes('b') || (flags.includes('w') && !/[hHb]/.test(flags));
	if (hasVariable(body)) return null;
	const re = compile(body, flags.includes('D'));
	if (!re) return null;
	if (headers && msg.lines.some((line) => re.test(line))) return true;
	// Not in the headers: the body might still match.
	return inBody ? null : false;
}

/** A test's result for the message: true, false, or null. */
export function testResult(t, msg) {
	let r;
	if (t.type === 'sentTo') r = msg.hasaddr.has(t.address.toLowerCase());
	else if (t.type === 'header') r = patternResult(patternFor(t).slice(1, -1), '', msg);
	else r = patternResult(t.pattern, t.flags || '', msg);
	return t.negate && r !== null ? !r : r;
}

/** A condition's result: its tests joined by and/or (null: can't tell). */
export function conditionResult(condition, msg) {
	const results = condition.tests.map((t) => testResult(t, msg));
	const decisive = condition.op === 'or';
	if (results.includes(decisive)) return decisive;
	if (results.includes(null)) return null;
	return !decisive;
}

/**
 * Where the rules deliver the message:
 *   { action: the action item (null: no rule delivers it, so it stays in
 *       the inbox),
 *     rules: the rules leading to it, outermost first,
 *     unknown: rules before it that can't be checked here, which might
 *       match first }
 */
export function deliver(doc, msg) {
	const unknown = [];
	const run = (items, rules) => {
		for (const item of items) {
			if (item.kind === 'action') return { action: item, rules };
			if (item.kind !== 'rule') continue;
			const r = conditionResult(item.condition, msg);
			if (r === null) {
				unknown.push(item);
			} else if (r) {
				const found = run(item.children, [...rules, item]);
				if (found) return found;
			}
		}
		return null;
	};
	const found = run(doc.items, []) || { action: null, rules: [] };
	return { ...found, unknown };
}

/** The top-level item a delivery comes from (its outermost rule, or the action). */
export function topLevelOf(result) {
	return result.rules[0] || result.action;
}
