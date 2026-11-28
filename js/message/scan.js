// "Run rules": checking the messages in a folder against the rules, and
// grouping them by what the rules would do. The logic of run.jsx, kept
// apart for testing.
//
// What counts (as the user chose): only a rule that delivers to a folder
// moves a message. Messages no rule delivers stay where they are (maildrop
// would leave them in the inbox, but here they've been filed already).
// Messages a rule forwards or discards are listed, never acted on.

import { deliver, messageOf } from './matcher.js';

// "^From:..." -> "from"; patterns that don't start with a header name -> null.
function patternHeader(pattern) {
	const m = /^\^([A-Za-z][A-Za-z0-9-]*):/.exec(pattern);
	return m ? m[1].toLowerCase() : null;
}

/**
 * The (lower-case) header names the rules look at, so the server only
 * sends those, or null if a pattern could look at any header. hasaddr()
 * is answered separately (see matcher.js), so needs none.
 */
export function neededHeaders(doc) {
	const names = new Set();
	let all = false;
	const walk = (items) => {
		for (const item of items) {
			if (item.kind !== 'rule') continue;
			for (const t of item.condition.tests) {
				if (t.type === 'header') names.add(t.header.toLowerCase());
				else if (t.type === 'pattern') {
					const h = patternHeader(t.pattern);
					if (h) names.add(h);
					else all = true;
				}
			}
			walk(item.children);
		}
	};
	walk(doc.items);
	return all ? null : [...names].sort();
}

/**
 * What the rules would do with a message (as the server sends it), in
 * folder (its .mailfilter name; '' the inbox):
 *   { kind: 'move', folder }  a rule delivers it to another folder
 *   { kind: 'here' }          a rule delivers it to the folder it's in
 *   { kind: 'none' }          no rule delivers it: it stays
 *   { kind: 'forward' } / { kind: 'discard' }
 *   { kind: 'unknown' }       a rule before the one that decides can't be
 *                             checked here, so it might decide instead
 */
export function outcome(doc, message, folder) {
	const r = deliver(doc, messageOf(message));
	if (r.unknown.length) return { kind: 'unknown' };
	if (!r.action) return { kind: 'none' };
	const a = r.action.action;
	if (a.type === 'forward') return { kind: 'forward' };
	if (a.type === 'discard') return { kind: 'discard' };
	if (folder != null && a.folder.toLowerCase() === folder.toLowerCase()) return { kind: 'here' };
	return { kind: 'move', folder: a.folder };
}

/** A group's key: "move:Shopping.Shop", "none", ... */
export const groupKey = (o) => (o.kind === 'move' ? `move:${o.folder}` : o.kind);

/**
 * Adds checked messages to the groups (a Map from groupKey to { outcome,
 * messages }), keeping the messages in each.
 */
export function addToGroups(groups, doc, messages, folder) {
	for (const m of messages) {
		const o = outcome(doc, m, folder);
		const key = groupKey(o);
		if (!groups.has(key)) groups.set(key, { outcome: o, messages: [] });
		groups.get(key).messages.push({ uid: m.uid, from: m.from, subject: m.subject, date: m.date });
	}
	return groups;
}

const ORDER = ['here', 'none', 'forward', 'discard', 'unknown'];

/** The groups to show: moves first (largest first, then by folder), then the rest in a fixed order. */
export function sortedGroups(groups) {
	const all = [...groups.values()];
	const moves = all.filter((g) => g.outcome.kind === 'move')
		.sort((a, b) => b.messages.length - a.messages.length || a.outcome.folder.localeCompare(b.outcome.folder));
	const rest = all.filter((g) => g.outcome.kind !== 'move')
		.sort((a, b) => ORDER.indexOf(a.outcome.kind) - ORDER.indexOf(b.outcome.kind));
	return [...moves, ...rest];
}

/** Splits a list into batches. */
export function batches(list, size) {
	const out = [];
	for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
	return out;
}
