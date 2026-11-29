// Making a rules file smaller without changing what it does:
//
// - Rules that can never run are removed: an earlier rule at the same
//   level always catches their mail first (and stops).
// - Neighbouring rules that do the same single thing are combined into one
//   rule, their conditions joined by "or". With nothing between them,
//   whichever matched, the same thing happens.
//
// "Always catches" is decided only where it's certain: for tests that need
// some literal text in a header, in order (the forms the visual editor
// writes: domain, address, contains, ...). A rule caught by a test B
// matches only mail that A's text is also found in.
//
// verifyTidy() checks the result by running both versions against messages
// made from every test in the file (see matcher.js).

import { removeItem, updateItem, actionText, conditionText, testProblem } from './model.js';
import { deliver, messageOf } from '../message/matcher.js';

const lc = (s) => s.toLowerCase();

// What a test needs in a header line, as alternatives of literal fragments
// in order: domain example.com needs "@example.com"; subdomain needs "@"
// then ".example.com". null if it isn't that simple (patterns, regex, not).
// Worked out once per test.
const fragmentCache = new WeakMap();
function fragments(t) {
	if (!fragmentCache.has(t)) fragmentCache.set(t, fragmentsOf(t));
	return fragmentCache.get(t);
}
function fragmentsOf(t) {
	if (t.negate) return null;
	if (t.type === 'sentTo') return [{ hasaddr: lc(t.address) }];
	if (t.type !== 'header') return null;
	const h = lc(t.header);
	const v = lc(t.value);
	switch (t.match) {
	case 'domain': return [{ h, f: ['@' + v] }];
	case 'address': case 'contains': return [{ h, f: [v] }];
	case 'subdomain': return [{ h, f: ['@', '.' + v] }];
	case 'endsWith': return [{ h, f: ['@', v] }];
	case 'domainOrSub': return [{ h, f: ['@' + v] }, { h, f: ['@', '.' + v] }];
	default: return null;
	}
}

// Whether a line with b's fragments (in order) always has a's too.
function implied(a, b) {
	if (a.hasaddr || b.hasaddr) return !!a.hasaddr && a.hasaddr === b.hasaddr;
	if (a.h !== b.h) return false;
	let i = 0;
	let pos = 0;
	for (const g of a.f) {
		let found = false;
		while (i < b.f.length) {
			const at = b.f[i].indexOf(g, pos);
			if (at >= 0) {
				pos = at + g.length;
				found = true;
				break;
			}
			i++;
			pos = 0;
		}
		if (!found) return false;
	}
	return true;
}

/** Whether every message test b matches, test a matches too (when certain). */
export function covers(a, b) {
	const fa = fragments(a);
	const fb = fragments(b);
	if (!fa || !fb) return false;
	return fb.every((alt) => fa.some((x) => implied(x, alt)));
}

// A rule whose only content is one action.
const simple = (rule) => rule.children.length === 1 && rule.children[0].kind === 'action';
const actionOf = (rule) => rule.children.find((c) => c.kind === 'action');
// A rule that always delivers (or discards) once it matches.
const delivers = (rule) => rule.children.some((c) => c.kind === 'action');
// One test, or tests joined by "or", none negated: each test alone makes it match.
const anyTest = (rule) => (rule.condition.op === 'or' || rule.condition.tests.length === 1)
	&& !rule.condition.tests.some((t) => t.negate);

/**
 * Rules that can never run: [{ rule, by: [rules that catch its mail] }].
 * Looks at each level of nesting separately.
 */
export function unreachableRules(doc) {
	const walk = (items) => {
		const out = [];
		// { test, rule }, by the header the test looks at: a test can only
		// catch tests on the same header.
		const catchers = new Map();
		const on = (t) => (t.type === 'sentTo' ? 'hasaddr' : t.type === 'header' ? 'h:' + lc(t.header) : null);
		for (const item of items) {
			if (item.kind === 'action') break; // nothing after it runs
			if (item.kind !== 'rule') continue;
			const { op, tests } = item.condition;
			const caught = (t) => (catchers.get(on(t)) || []).find((c) => covers(c.test, t));
			let by = null;
			if (op === 'or' || tests.length === 1) {
				// Every way it can match is caught.
				if (tests.every(caught)) by = tests.map(caught);
			} else {
				// "and": it needs every test, and one of them is caught.
				const c = tests.map(caught).find(Boolean);
				if (c) by = [c];
			}
			if (by) {
				out.push({ rule: item, by: [...new Set(by.map((c) => c.rule))] });
				continue;
			}
			out.push(...walk(item.children));
			if (delivers(item) && anyTest(item)) {
				for (const t of tests) {
					const key = on(t);
					if (key === null) continue;
					if (!catchers.has(key)) catchers.set(key, []);
					catchers.get(key).push({ test: t, rule: item });
				}
			}
		}
		return out;
	};
	return walk(doc.items);
}

/** Whether a rule that never runs does the same as everything that catches it. */
export function sameDestination({ rule, by }) {
	if (!simple(rule)) return false;
	const a = actionText(actionOf(rule).action);
	return by.every((r) => simple(r) && actionText(actionOf(r).action) === a);
}

/**
 * Rules that can never run, for warnings: Map(rule id -> { by: [rules that
 * catch its mail], same: whether they do the same, i.e. it's a duplicate }).
 */
export function shadowedRules(doc) {
	return new Map(unreachableRules(doc).map((u) => [u.rule.id, { by: u.by, same: sameDestination(u) }]));
}

/**
 * Runs of neighbouring rules that can be combined: [[rule, ...]]. Each is
 * a simple rule (one action, tests alone enough to match), and all in a
 * run do the same thing. A comment or any other item ends a run. Rules
 * with a test the editor wouldn't accept as typed (an address maildrop
 * takes but the form doesn't, say) are left as they are.
 */
export function combinableRuns(doc) {
	const walk = (items) => {
		const out = [];
		let run = [];
		const flush = () => {
			if (run.length > 1) out.push(run);
			run = [];
		};
		for (const item of items) {
			if (item.kind === 'rule' && simple(item) && anyTest(item) && item.condition.tests.every((t) => !testProblem(t))) {
				if (run.length && actionText(actionOf(run[0]).action) !== actionText(actionOf(item).action)) flush();
				run.push(item);
			} else {
				flush();
				if (item.kind === 'rule') out.push(...walk(item.children));
			}
		}
		flush();
		return out;
	};
	return walk(doc.items);
}

const testKey = (t) => JSON.stringify([t.type, lc(t.header || ''), t.match, t.value, t.address && lc(t.address), t.pattern, t.flags, t.negate]);

/**
 * Tidies doc in place: removes rules that can never run, then combines
 * neighbouring rules. Returns { removed: [{ rule, by, same }], combined:
 * [{ into, rules }] } (the rules as they were, for reporting).
 */
export function tidy(doc) {
	const removed = unreachableRules(doc).map((u) => ({ ...u, same: sameDestination(u) }));
	for (const u of removed) removeItem(doc, u.rule.id);
	const combined = [];
	for (const run of combinableRuns(doc)) {
		const seen = new Set();
		const tests = [];
		for (const r of run) {
			for (const t of r.condition.tests) {
				if (!seen.has(testKey(t))) {
					seen.add(testKey(t));
					tests.push(t);
				}
			}
		}
		const [first, ...rest] = run;
		updateItem(doc, first.id, { condition: { op: tests.length > 1 ? 'or' : 'and', tests } });
		for (const r of rest) removeItem(doc, r.id);
		combined.push({ into: first, rules: run });
	}
	return { removed, combined };
}

// Messages that make each test match (and some near misses), for checking.
function samples(doc) {
	const out = [{ lines: [['From', 'nobody@unrelated.invalid'], ['To', 'me@unrelated.invalid']], hasaddr: ['me@unrelated.invalid'] }];
	const add = (header, value) => out.push({ lines: [[header, value], ...(lc(header) === 'to' ? [] : [['To', 'me@unrelated.invalid']])], hasaddr: [] });
	const walk = (items) => {
		for (const item of items) {
			if (item.kind !== 'rule') continue;
			for (const t of item.condition.tests) {
				if (t.type === 'sentTo') {
					out.push({ lines: [['From', 'x@unrelated.invalid'], ['To', t.address]], hasaddr: [lc(t.address)] });
				} else if (t.type === 'header') {
					const v = t.value;
					switch (t.match) {
					case 'domain': add(t.header, `x@${v}`); add(t.header, `x@a.${v}`); break;
					case 'domainOrSub': add(t.header, `x@${v}`); add(t.header, `x@a.${v}`); add(t.header, `x@not${v}`); break;
					case 'subdomain': add(t.header, `x@a.${v}`); add(t.header, `x@${v}`); break;
					case 'endsWith': add(t.header, `x@a${v}`); add(t.header, `x@${v}`); break;
					case 'address': add(t.header, v); add(t.header, `Name <${v}>`); break;
					case 'contains': add(t.header, `a ${v} b`); break;
					default: break;
					}
				}
			}
			walk(item.children);
		}
	};
	walk(doc.items);
	return out;
}

// What happens to a message: the action, or the inbox; and whether a rule
// that can't be checked came first.
function result(doc, m) {
	const r = deliver(doc, messageOf(m));
	return (r.action ? actionText(r.action.action) : 'inbox') + (r.unknown.length ? ' (unknown before)' : '');
}

/**
 * Checks that after (tidied) does with messages what before did:
 * { checked, differences: [{ message, before, after }] }.
 */
export function verifyTidy(before, after) {
	const messages = samples(before);
	const differences = [];
	for (const m of messages) {
		const a = result(before, m);
		const b = result(after, m);
		if (a !== b) differences.push({ message: m, before: a, after: b });
	}
	return { checked: messages.length, differences };
}

/** A rule's condition in short, for reports ("From domain or To address"). */
export function testKinds(rule) {
	return rule.condition.tests.map((t) => (t.type === 'header' ? `${t.header} ${t.match}` : t.type))
		.join(rule.condition.op === 'or' ? ' or ' : ' and ');
}

export { conditionText };
