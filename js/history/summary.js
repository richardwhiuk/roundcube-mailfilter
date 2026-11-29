// What changed between two versions of a rules file, rule by rule, for the
// History tab: rules added, removed, changed (the same condition with a new
// action, or a new condition for the same action) and moved to another
// section, and sections added or removed. Uses the visual editor's model,
// so it only works for rules the visual editor can read.

import { readVisual, sections, conditionText, actionText } from '../visual/model.js';
import { testParts, joinWord, actionParts, commentText } from '../visual/labels.js';

/** The rules of a document, flattened: one entry per rule, nested ones too. */
export function ruleEntries(doc) {
	const out = [];
	const walk = (items, section, parents) => {
		for (const item of items) {
			if (item.kind !== 'rule') continue;
			const cond = conditionText(item.condition);
			const actions = item.children.filter((c) => c.kind === 'action');
			const actionKey = actions.map((a) => actionText(a.action)).join('; ');
			out.push({
				// Where it is: inside which rules (their conditions).
				context: parents.join(' > '),
				cond,
				actionKey,
				tests: new Set(item.condition.tests.map((t) => conditionText({ tests: [t], op: 'and' }))),
				// What the tests look at: "from", "sentto", "pattern"...
				fields: [...new Set(item.condition.tests.map((t) => (t.type === 'header' ? t.header.toLowerCase() : t.type)))].sort().join(','),
				section,
				words: ruleWords(item, parents.length),
				// For showing it as the visual view does.
				rule: item,
				depth: parents.length,
			});
			walk(item.children, section, [...parents, cond]);
		}
	};
	for (const s of sections(doc)) {
		const title = s.heading.length ? commentText(s.heading[0].text).trim() : null;
		walk(s.items, title, []);
	}
	return out;
}

/** A rule in plain words: From domain is a.com → Move to Shop. */
export function ruleWords(rule, depth = 0) {
	const tests = rule.condition.tests.map((t) => testParts(t).map((p) => p.text).join(' ')).join(` ${joinWord(rule.condition)} `);
	const actions = rule.children.filter((c) => c.kind === 'action').map((c) => {
		const a = actionParts(c.action);
		return a.verb + (a.target ? ' ' + a.target : '');
	});
	const hasSubrules = rule.children.some((c) => c.kind === 'rule');
	const then = actions.length ? actions.join(', ') : hasSubrules ? 'sub-rules' : '';
	return `${depth ? '(sub-rule) ' : ''}${tests}${then ? ' → ' + then : ''}`;
}

const sectionTitles = (doc) => sections(doc).filter((s) => s.heading.length).map((s) => commentText(s.heading[0].text).trim());

// Takes the first entry of `pool` for which match(entry) holds.
function takeMatch(pool, match) {
	const i = pool.findIndex(match);
	return i < 0 ? null : pool.splice(i, 1)[0];
}

/**
 * Compares two versions.
 *
 * @returns null if the visual editor can't read either, else
 *   { added: [entry], removed: [entry], changed: [{ before, after }], combined: [{ from: [entry], into }],
 *     moved: [{ entry, from, to }], sectionsAdded: [title], sectionsRemoved: [title],
 *     sectionsRenamed: [{ from, to }] }
 *   where entries have `words` describing the rule (and `rule`, the
 *   model's rule, and `depth`, how deeply nested it is) and `section` its
 *   section's title (null before the first heading).
 */
export function compareVersions(before, after) {
	const a = readVisual(before);
	const b = readVisual(after);
	if (!a.ok || !b.ok) return null;
	const removed = ruleEntries(a.doc);
	const added = [];
	const moved = [];
	const changed = [];

	// The same rule (condition, actions, and the rules it is inside): kept,
	// or moved to another section.
	for (const e of ruleEntries(b.doc)) {
		const same = takeMatch(removed, (r) => r.context === e.context && r.cond === e.cond && r.actionKey === e.actionKey);
		if (!same) added.push(e);
		else if (same.section !== e.section) moved.push({ entry: e, from: same.section, to: e.section });
	}
	// The same condition, another action.
	for (const e of [...added]) {
		const old = takeMatch(removed, (r) => r.context === e.context && r.cond === e.cond);
		if (old) {
			added.splice(added.indexOf(e), 1);
			changed.push({ before: old, after: e });
		}
	}
	// Rules combined into one (as Optimize does): a new rule whose tests
	// are exactly those of several removed rules with the same action.
	const combined = [];
	for (const e of [...added]) {
		if (e.tests.size < 2) continue;
		const from = removed.filter((r) => r.context === e.context && r.actionKey === e.actionKey
			&& [...r.tests].every((t) => e.tests.has(t)));
		if (from.length < 2) continue;
		const covered = new Set(from.flatMap((r) => [...r.tests]));
		if (covered.size !== e.tests.size) continue;
		added.splice(added.indexOf(e), 1);
		for (const r of from) removed.splice(removed.indexOf(r), 1);
		combined.push({ from, into: e });
	}

	// The same action, in the same section, with tests looking at the same
	// headers, sharing a test or replacing a single one (a domain added or
	// changed, say). Rules that were combined into one stay as removed and
	// added.
	for (const e of [...added]) {
		const old = takeMatch(removed, (r) => r.context === e.context && r.actionKey === e.actionKey && r.section === e.section
			&& r.fields === e.fields && (r.tests.size === 1 || [...r.tests].some((t) => e.tests.has(t))));
		if (old) {
			added.splice(added.indexOf(e), 1);
			changed.push({ before: old, after: e });
		}
	}

	const oldTitles = sectionTitles(a.doc);
	const newTitles = sectionTitles(b.doc);
	const minus = (x, y) => {
		const left = [...y];
		return x.filter((t) => {
			const i = left.indexOf(t);
			if (i < 0) return true;
			left.splice(i, 1);
			return false;
		});
	};
	let sectionsAdded = minus(newTitles, oldTitles);
	let sectionsRemoved = minus(oldTitles, newTitles);

	// A renamed section: rules moved from a section that went to one that
	// came. Say so once, rather than listing every rule as moved.
	const sectionsRenamed = [];
	for (const from of [...sectionsRemoved]) {
		const counts = new Map();
		for (const m of moved) {
			if (m.from === from && sectionsAdded.includes(m.to)) counts.set(m.to, (counts.get(m.to) ?? 0) + 1);
		}
		if (!counts.size) continue;
		const to = [...counts].sort((x, y) => y[1] - x[1])[0][0];
		sectionsRenamed.push({ from, to });
		sectionsRemoved = sectionsRemoved.filter((t) => t !== from);
		sectionsAdded = sectionsAdded.filter((t) => t !== to);
		for (let i = moved.length - 1; i >= 0; i--) {
			if (moved[i].from === from && moved[i].to === to) moved.splice(i, 1);
		}
	}

	return { added, removed, changed, combined, moved, sectionsAdded, sectionsRemoved, sectionsRenamed };
}

/** A one-line summary: "2 rules added, 1 changed". '' if no rules changed. */
export function summaryText(c) {
	const parts = [];
	const rules = (n) => `${n} ${n === 1 ? 'rule' : 'rules'}`;
	const add = (n, what) => {
		if (!n) return;
		parts.push(parts.length ? `${n} ${what}` : `${rules(n)} ${what}`);
	};
	add(c.added.length, 'added');
	add(c.removed.length, 'removed');
	add(c.changed.length, 'changed');
	if (c.combined.length) {
		const n = c.combined.reduce((sum, x) => sum + x.from.length, 0);
		parts.push(`${parts.length ? n : rules(n)} combined into ${c.combined.length}`);
	}
	add(c.moved.length, 'moved');
	const sections = (n, what) => n && parts.push(`${n} ${n === 1 ? 'section' : 'sections'} ${what}`);
	sections(c.sectionsAdded.length, 'added');
	sections(c.sectionsRemoved.length, 'removed');
	sections(c.sectionsRenamed.length, 'renamed');
	return parts.join(', ');
}
