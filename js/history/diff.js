// Line diffs between two versions of a rules file, for the History tab:
// Myers' O(ND) algorithm in its linear-space form (finding the "middle
// snake" and recursing on each side), so even a whole-file change such as
// Optimize's stays fast and small in memory.

/** Splits text into lines; a final newline doesn't start another line. */
export function splitLines(text) {
	if (text === '') return [];
	const lines = text.split('\n');
	if (lines[lines.length - 1] === '') lines.pop();
	return lines;
}

// The furthest-reaching overlap of the forward and backward searches in
// a[aLo..aHi) against b[bLo..bHi), whose first and last items differ.
// Returns the snake (diagonal run of matches) where they meet, relative to
// aLo/bLo: from (x, y) to (u, v).
function middleSnake(a, aLo, aHi, b, bLo, bHi, vf, vb) {
	const n = aHi - aLo;
	const m = bHi - bLo;
	const delta = n - m;
	const odd = (delta & 1) !== 0;
	const max = Math.ceil((n + m) / 2);
	const off = max + 1;
	vf[off + 1] = 0;
	vb[off + 1] = 0;
	for (let d = 0; d <= max; d++) {
		// Forward, from the start.
		for (let k = -d; k <= d; k += 2) {
			let x = k === -d || (k !== d && vf[off + k - 1] < vf[off + k + 1]) ? vf[off + k + 1] : vf[off + k - 1] + 1;
			let y = x - k;
			const x0 = x;
			const y0 = y;
			while (x < n && y < m && a[aLo + x] === b[bLo + y]) { x++; y++; }
			vf[off + k] = x;
			// The backward search on the same diagonal (its delta - k).
			if (odd && delta - k >= -(d - 1) && delta - k <= d - 1 && x + vb[off + delta - k] >= n) {
				return { x: x0, y: y0, u: x, v: y };
			}
		}
		// Backward, from the end.
		for (let k = -d; k <= d; k += 2) {
			let x = k === -d || (k !== d && vb[off + k - 1] < vb[off + k + 1]) ? vb[off + k + 1] : vb[off + k - 1] + 1;
			let y = x - k;
			const x0 = x;
			const y0 = y;
			while (x < n && y < m && a[aHi - 1 - x] === b[bHi - 1 - y]) { x++; y++; }
			vb[off + k] = x;
			if (!odd && delta - k >= -d && delta - k <= d && x + vf[off + delta - k] >= n) {
				return { x: n - x, y: m - y, u: n - x0, v: m - y0 };
			}
		}
	}
	throw new Error('diff: no middle snake'); // can't happen
}

/**
 * The line-by-line differences between two texts.
 *
 * @returns {Array<{type: 'same'|'del'|'add', text: string, a: number|null, b: number|null}>}
 *   in order; a and b are 1-based line numbers in each text (null where
 *   the line isn't in it). Within a change, removed lines come first.
 */
export function diffLines(before, after) {
	const aLines = splitLines(before);
	const bLines = splitLines(after);
	// Compare numbers, not strings.
	const ids = new Map();
	const id = (line) => {
		let v = ids.get(line);
		if (v === undefined) ids.set(line, v = ids.size);
		return v;
	};
	const a = Int32Array.from(aLines, id);
	const b = Int32Array.from(bLines, id);
	const inA = new Uint8Array(a.length); // 1: this line is kept
	const inB = new Uint8Array(b.length);
	const size = 2 * Math.ceil((a.length + b.length) / 2) + 3;
	const vf = new Int32Array(size);
	const vb = new Int32Array(size);

	const walk = (aLo, aHi, bLo, bHi) => {
		for (;;) {
			while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) { inA[aLo++] = 1; inB[bLo++] = 1; }
			while (aLo < aHi && bLo < bHi && a[aHi - 1] === b[bHi - 1]) { inA[--aHi] = 1; inB[--bHi] = 1; }
			if (aLo === aHi || bLo === bHi) return;
			const s = middleSnake(a, aLo, aHi, b, bLo, bHi, vf, vb);
			for (let i = 0; i < s.u - s.x; i++) { inA[aLo + s.x + i] = 1; inB[bLo + s.y + i] = 1; }
			// Recurse on the smaller side, loop on the other.
			if (s.x + s.y < (aHi - aLo - s.u) + (bHi - bLo - s.v)) {
				walk(aLo, aLo + s.x, bLo, bLo + s.y);
				aLo += s.u;
				bLo += s.v;
			} else {
				walk(aLo + s.u, aHi, bLo + s.v, bHi);
				aHi = aLo + s.x;
				bHi = bLo + s.y;
			}
		}
	};
	walk(0, a.length, 0, b.length);

	const out = [];
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && !inA[i]) {
			out.push({ type: 'del', text: aLines[i], a: i + 1, b: null });
			i++;
		} else if (j < b.length && !inB[j]) {
			out.push({ type: 'add', text: bLines[j], a: null, b: j + 1 });
			j++;
		} else {
			out.push({ type: 'same', text: aLines[i], a: i + 1, b: j + 1 });
			i++;
			j++;
		}
	}
	return out;
}

// A comment that heads a section ("# Shopping"): at the start of the
// line, with at least one letter or digit, not a commented-out rule.
const SECTION = /^#+\s*([^#\s].*?)\s*#*\s*$/;
function sectionTitle(line) {
	const m = SECTION.exec(line);
	if (!m || !/[\p{L}\p{N}]/u.test(m[1])) return null;
	if (/^(if|to|cc|exit|xfilter|exception)\b/.test(m[1])) return null;
	return m[1];
}

/**
 * Groups a diff into hunks: each run of changes with `context` unchanged
 * lines either side, joined when they'd overlap.
 *
 * @returns {Array<{section: string|null, lines: Array}>}, where section is
 *   the nearest section heading above the hunk's first change (as git
 *   shows a function name), and lines are diffLines' entries.
 */
export function hunks(diff, context = 3) {
	const out = [];
	let section = null; // the latest heading seen, in either text
	let start = -1;
	let end = -1;
	let hunkSection = null;
	const flush = () => {
		if (start >= 0) out.push({ section: hunkSection, lines: diff.slice(start, end) });
		start = -1;
	};
	for (let i = 0; i < diff.length; i++) {
		const d = diff[i];
		if (d.type !== 'same') {
			const from = Math.max(0, i - context);
			if (start >= 0 && from <= end) {
				end = Math.min(diff.length, i + 1 + context);
			} else {
				flush();
				start = from;
				end = Math.min(diff.length, i + 1 + context);
				// The heading the change is under: the last one before it.
				hunkSection = section;
			}
		}
		if (d.type !== 'del') {
			const t = sectionTitle(d.text);
			if (t) section = t;
		}
	}
	flush();
	return out;
}

/** How many lines a diff adds and removes. */
export function diffStats(diff) {
	let added = 0;
	let removed = 0;
	for (const d of diff) {
		if (d.type === 'add') added++;
		else if (d.type === 'del') removed++;
	}
	return { added, removed };
}

/**
 * A hunk's lines as rows for a side-by-side view: unchanged lines on both
 * sides; within each change, removed lines (left) paired row by row with
 * added lines (right), and empty cells where one side has more.
 *
 * @returns {Array<{left: object|null, right: object|null}>} diffLines' entries
 */
export function splitRows(lines) {
	const rows = [];
	let i = 0;
	while (i < lines.length) {
		if (lines[i].type === 'same') {
			rows.push({ left: lines[i], right: lines[i] });
			i++;
			continue;
		}
		const dels = [];
		const adds = [];
		while (i < lines.length && lines[i].type !== 'same') {
			(lines[i].type === 'del' ? dels : adds).push(lines[i]);
			i++;
		}
		for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
			rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
		}
	}
	return rows;
}
