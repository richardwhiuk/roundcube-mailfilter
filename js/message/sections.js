// Where a rule from the "Create rule" dialog goes: which section (matched
// from the rule's folder), and where in it.
//
// Sections are the visual editor's (see sections() in model.js): runs of
// top-level items headed by comments.

import { readVisual, sections, insertItem, makeItem, printVisualWithPositions } from '../visual/model.js';
import { commentText } from '../visual/labels.js';
import { decodeMUTF7 } from '../visual/utf7.js';

/** The sections, for the dropdown: [{ label, section }]. */
export function sectionChoices(doc) {
	return sections(doc).map((section) => ({
		label: section.heading.length ? commentText(section.heading[0].text).trim() || '(untitled)' : '(before the first heading)',
		section,
	}));
}

// The folders an item delivers to, including inside sub-rules.
function deliveries(item, out = []) {
	if (item.kind === 'action' && item.action.type === 'folder') out.push(item.action.folder);
	if (item.kind === 'rule') item.children.forEach((c) => deliveries(c, out));
	return out;
}

// How many leading path parts two Maildir++ names share ("A.B.C", "A.B.D" -> 2).
function sharedParts(a, b) {
	if (a === '' || b === '') return a === b ? 1 : 0;
	const x = a.split('.');
	const y = b.split('.');
	let n = 0;
	while (n < x.length && n < y.length && x[n].toLowerCase() === y[n].toLowerCase()) n++;
	return n;
}

const STOP_WORDS = new Set(['and', 'the', 'of', 'for', 'a', 'an', 'to', 'in', 'from', 'on', 'at', 'by', 'with', 'my']);
const normalize = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = (s) => normalize(s).split(' ').filter((w) => w && !STOP_WORDS.has(w));

function distance(a, b) {
	const row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		let prev = row[0];
		row[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const cur = row[j];
			row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
			prev = cur;
		}
	}
	return row[b.length];
}

// Close spellings ("Finance" and "Finances"), for words of 4+ letters.
const similar = (a, b) => a.length >= 4 && b.length >= 4 && distance(a, b) / Math.max(a.length, b.length) <= 0.25;

// How well a heading names a folder path part: 3 the same, 2 a word in
// common, 1 a close spelling, 0 no match.
function nameScore(heading, part) {
	const h = normalize(heading);
	const p = normalize(part);
	if (!h || !p) return 0;
	if (h === p) return 3;
	const hw = words(heading);
	const pw = words(part);
	if (pw.some((w) => hw.includes(w))) return 2;
	if (similar(h, p) || pw.some((w) => hw.some((x) => similar(w, x)))) return 1;
	return 0;
}

/**
 * The best section for a rule delivering to folder (a Maildir++ name, ''
 * for the inbox): { index (into sectionChoices), how }, or { index: null }
 * if none fits. In order of preference:
 *   'folder'   a section that already delivers to that folder
 *   'related'  a section delivering to the closest related folder
 *              (the most leading path parts in common)
 *   'name'     a section whose heading matches part of the folder's path
 */
export function matchSection(doc, folder) {
	const all = sections(doc);
	const best = (score) => {
		let index = null;
		let top = 0;
		all.forEach((s, i) => {
			const v = score(s);
			if (v > top) {
				top = v;
				index = i;
			}
		});
		return index;
	};
	const delivered = all.map((s) => s.items.flatMap((item) => deliveries(item)));

	let index = best((s) => delivered[all.indexOf(s)].filter((f) => f.toLowerCase() === folder.toLowerCase()).length);
	if (index !== null) return { index, how: 'folder' };

	if (folder !== '') {
		// Most parts in common first, then the most such deliveries.
		index = best((s) => {
			const shared = delivered[all.indexOf(s)].map((f) => sharedParts(folder, f));
			const most = Math.max(0, ...shared);
			return most ? most * 1000 + shared.filter((n) => n === most).length : 0;
		});
		if (index !== null) return { index, how: 'related' };

		// The best-scoring path part, preferring parts nearer the top.
		const parts = folder.split('.').map(decodeMUTF7);
		index = best((s) => {
			if (!s.heading.length) return 0;
			const heading = s.heading.map((c) => commentText(c.text)).join(' ');
			let score = 0;
			parts.forEach((part, depth) => {
				const n = nameScore(heading, part);
				if (n) score = Math.max(score, n * 100 - depth);
			});
			return score;
		});
		if (index !== null) return { index, how: 'name' };
	}
	return { index: null, how: null };
}

/** The name to suggest for a new section: the folder's top-level name. */
export function suggestedSectionName(folder) {
	return folder === '' ? 'Inbox' : decodeMUTF7(folder.split('.')[0]);
}

/**
 * Where in doc.items a new rule for folder goes in a section: after the
 * section's last item for the closest folder (the same folder, else the
 * one with the most leading path parts in common), or else at the end of
 * the section.
 */
export function placeInSection(doc, section, folder) {
	const closeness = (item) => Math.max(0, ...deliveries(item).map((f) => (
		f.toLowerCase() === folder.toLowerCase() ? Infinity : sharedParts(folder, f))));
	let after = null;
	let best = 0;
	for (const item of section.items) {
		const c = closeness(item);
		if (c > 0 && c >= best) {
			best = c;
			after = item;
		}
	}
	after ??= section.items.length ? section.items[section.items.length - 1] : section.heading[section.heading.length - 1];
	return doc.items.indexOf(after) + 1;
}

/**
 * Reads the rules and adds a new rule (condition, and one action) to
 * them: { doc, item } (the model with the rule in it, and the rule).
 * where is { section: index } (into sectionChoices), { section, before:
 * index } (just above that top-level item, in doc.items as read), or
 * { newSection: 'Heading' }, which goes at the end of the file. Throws if
 * the visual editor can't read the rules (the error says why).
 */
export function placeRule(text, condition, action, where = {}) {
	const r = readVisual(text);
	if (!r.ok) throw new Error(r.reason);
	const doc = r.doc;
	const rule = { kind: 'rule', condition, children: [{ kind: 'action', action }] };
	let item;
	if (where.newSection != null) {
		const heading = makeItem({ kind: 'comment', text: '# ' + where.newSection.trim() });
		// A blank line before it, so it starts a section of its own.
		heading.leading = doc.items.length ? '\n\n' : '';
		insertItem(doc, null, doc.items.length, heading);
		item = insertItem(doc, null, doc.items.length, rule);
	} else if (where.before != null) {
		item = insertItem(doc, null, Math.min(where.before, doc.items.length), rule);
	} else {
		const all = sections(doc);
		const section = where.section != null ? all[where.section] : null;
		const index = section ? placeInSection(doc, section, action.folder ?? '') : doc.items.length;
		item = insertItem(doc, null, index, rule);
	}
	return { doc, item };
}

/**
 * The rules with a new rule added (see placeRule), as text, and where the
 * rule starts in it. Everything else is kept exactly as it was.
 */
export function addRule(text, condition, action, where = {}) {
	const { doc, item } = placeRule(text, condition, action, where);
	const { text: out, positions } = printVisualWithPositions(doc);
	return { text: out, offset: positions.get(item.id) };
}

/** Which section (index into sectionChoices) a top-level item is in. */
export function sectionOf(doc, item) {
	return sections(doc).findIndex((s) => s.items.includes(item) || s.heading.includes(item));
}

/** Why a new section's name can't be used, or null. */
export function sectionNameProblem(name) {
	if (!name.trim()) return 'Enter a name for the new section.';
	if (/[\r\n]/.test(name)) return 'A section name is a single line.';
	return null;
}
