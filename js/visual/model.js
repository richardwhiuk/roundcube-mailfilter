// Visual model of a .mailfilter file, for the visual editor.
//
// readVisual() turns text into a tree of items (comments, rules, actions)
// for the subset of maildrop the visual editor supports, or explains why
// it can't. printVisual() turns the tree back into text.
//
// Round-tripping: every item remembers its original text, and the text
// before it (`leading`: newlines, blank lines, indentation). Items that
// haven't been edited are printed exactly as they were, so editing one rule
// never reformats the rest of the file. Edited, new and moved items are
// printed in a standard layout:
//
//   if (/^From:.*@example\.com/)
//   {
//     to "Maildir/.Folder"
//   }
//
// The editing operations (insertItem, removeItem, moveItem, updateItem)
// keep that bookkeeping right.

import { Lexer, check, splitRegExp } from '../maildrop-syntax.js';

// ---------------------------------------------------------------------------
// Model
//
// Item kinds:
//   { kind: 'comment', text: '# Shopping' }
//   { kind: 'action', action: Action }
//   { kind: 'rule', condition: Condition, children: Item[] }
//
// Condition: { op: 'and' | 'or', tests: Test[] }   (one test: op is 'and')
//
// Test (each with `negate: boolean`):
//   { type: 'header', header: 'From', match: Match, value: string }
//       Match: 'domain'      ^From:.*@example\.com
//              'subdomain'   ^From:.*@.*\.example\.com
//              'domainOrSub' ^From:.*@(.*\.)?example\.com
//              'endsWith'    ^From:.*@.*example\.com
//              'address'     ^From:.*name@example\.com
//              'contains'    ^From:.*any literal text
//              'regex'       ^From:.*<value is a regular expression>
//   { type: 'sentTo', address: 'x@example.com' }        hasaddr("...")
//   { type: 'pattern', pattern: '<regex>', flags: 'b' } any other /pattern/
//
// Action:
//   { type: 'folder', folder: 'News.Daily' }   to "Maildir/.News.Daily"
//                                  (folder '' is the inbox: to "Maildir").
//                                  Only ~/Maildir is supported.
//   { type: 'forward', address: 'x@y' }        to "!x@y"
//   { type: 'discard' }                         exit
//
// Bookkeeping fields (not part of the meaning):
//   id       unique per item
//   leading  original text before the item, or null for the standard layout
//   src      original text of a comment/action (null: print from fields)
//   head, close  original text of a rule's "if (...) {" and "}" parts
//   dirty    item edited: print from fields, not src/head/close

let nextId = 1;
const newId = () => 'i' + nextId++;

export const MATCHES = ['domain', 'subdomain', 'domainOrSub', 'endsWith', 'address', 'contains', 'regex'];

// ---------------------------------------------------------------------------
// Patterns

// A domain with its dots escaped, as it appears inside a pattern.
const LABEL = '[A-Za-z0-9-]+';
const DOMAIN = `${LABEL}(?:\\\\\\.${LABEL})+`;
const LOCAL = '[A-Za-z0-9_+=-]+(?:\\\\\\.[A-Za-z0-9_+=-]+)*';

const CORE_FORMS = [
	['domain', new RegExp(`^@(${DOMAIN})$`)],
	['subdomain', new RegExp(`^@\\.\\*\\\\\\.(${DOMAIN})$`)],
	['domainOrSub', new RegExp(`^@\\(\\.\\*\\\\\\.\\)\\?(${DOMAIN})$`)],
	['endsWith', new RegExp(`^@\\.\\*(${DOMAIN})$`)],
	['address', new RegExp(`^(${LOCAL}@${DOMAIN})$`)],
];

const SPECIAL = '\\^$.|?*+()[]{}/';

/** Escapes text for use inside a maildrop /pattern/. */
export function escapePattern(text) {
	let out = '';
	for (const ch of text) out += SPECIAL.includes(ch) ? '\\' + ch : ch;
	return out;
}

// The literal text a pattern fragment matches, or null if it uses any
// regular-expression feature (an unescaped special character, or an escape
// like \d).
function unescapeLiteral(s) {
	let out = '';
	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		if (ch === '\\') {
			const next = s[i + 1];
			if (next === undefined || /[A-Za-z0-9]/.test(next)) return null;
			out += next;
			i++;
		} else if (SPECIAL.includes(ch)) {
			return null;
		} else {
			out += ch;
		}
	}
	return out;
}

/** Classifies a /pattern/ (body and flags) as a Test. */
export function classifyPattern(body, flags) {
	if (flags === '') {
		const m = /^\^([A-Za-z][A-Za-z0-9-]*): ?\.\*(.*)$/.exec(body);
		if (m) {
			const [, header, core] = m;
			for (const [match, re] of CORE_FORMS) {
				const c = re.exec(core);
				if (c) return { type: 'header', header, match, value: c[1].replace(/\\\./g, '.'), negate: false };
			}
			const literal = unescapeLiteral(core);
			if (literal !== null && literal !== '') {
				return { type: 'header', header, match: 'contains', value: literal, negate: false };
			}
			return { type: 'header', header, match: 'regex', value: core, negate: false };
		}
	}
	return { type: 'pattern', pattern: body, flags, negate: false };
}

/** The /pattern/ text for a header or pattern Test. */
export function patternFor(test) {
	if (test.type === 'pattern') return '/' + test.pattern + '/' + (test.flags ? ':' + test.flags : '');
	const v = test.value;
	const d = escapePattern(v);
	let core;
	switch (test.match) {
	case 'domain': core = '@' + d; break;
	case 'subdomain': core = '@.*\\.' + d; break;
	case 'domainOrSub': core = '@(.*\\.)?' + d; break;
	case 'endsWith': core = '@.*' + d; break;
	case 'address': core = d; break;
	case 'contains': core = d; break;
	case 'regex': core = v; break;
	default: throw new Error('unknown match ' + test.match);
	}
	return `/^${test.header}:.*${core}/`;
}

// ---------------------------------------------------------------------------
// Strings and folders

/** A maildrop string literal for a value. */
export function quote(value) {
	// In "..." a $ followed by a name is expanded, and \$ keeps the
	// backslash, so values with a $ need single quotes.
	if (value.includes('$') && !value.includes("'")) return `'${value}'`;
	return '"' + value.replace(/[\\"]/g, '\\$&') + '"';
}

// "Maildir" (the inbox) or a Maildir++ folder "Maildir/.News.Daily".
const FOLDER_RE = /^Maildir(?:\/\.([^\/]+?))?\/?$/;

function readAction(tokens, i) {
	const t = tokens[i];
	if (t.type === 'exit') return { action: { type: 'discard' }, next: i + 1 };
	if (t.type !== 'tokento') return null;
	const v = tokens[i + 1];
	if (!v || (v.type !== 'qstring' && v.type !== 'sqstring')) return { unsupported: 'a delivery with an expression', at: t };
	if (tokens[i + 2] && tokens[i + 2].type !== 'semicolon' && tokens[i + 2].type !== 'eof' && tokens[i + 2].type !== 'rbrace') {
		return { unsupported: 'a delivery with an expression', at: t };
	}
	const s = v.str;
	if (s.startsWith('!')) return { action: { type: 'forward', address: s.slice(1).trim() }, next: i + 2 };
	const f = FOLDER_RE.exec(s);
	if (f && !(v.type === 'qstring' && s.includes('$'))) {
		return { action: { type: 'folder', folder: f[1] ?? '' }, next: i + 2 };
	}
	if (s.startsWith('|')) return { unsupported: 'delivery to a program', at: t };
	return { unsupported: `delivery to "${s}"`, at: t };
}

/** The `to ...` / `exit` text for an Action. */
export function actionText(action) {
	switch (action.type) {
	case 'discard': return 'exit';
	case 'forward': return 'to ' + quote('!' + action.address);
	case 'folder': {
		// Folder names may not contain " \ or $ (see actionProblem).
		return 'to "' + (action.folder ? `Maildir/.${action.folder}` : 'Maildir') + '"';
	}
	default: throw new Error('unknown action ' + action.type);
	}
}

// ---------------------------------------------------------------------------
// Reader

class Unsupported extends Error {
	constructor(reason, offset) {
		super(reason);
		this.offset = offset;
	}
}

/**
 * Reads text into the visual model.
 *
 * Returns { ok: true, doc } or { ok: false, reason, line, offset }, where
 * reason explains what the visual editor can't show (a syntax error, or a
 * construct it doesn't support).
 */
export function readVisual(text) {
	const syntax = check(text);
	if (!syntax.ok) {
		const e = syntax.errors[0];
		return { ok: false, reason: 'The rules have a syntax error: ' + e.message, line: e.line, offset: e.from };
	}
	// An if/else with an empty body (a blank line after "if (...)") has no
	// sensible visual form. Other warnings don't affect the structure.
	const empty = syntax.warnings.find((w) => w.message.includes('empty body'));
	if (empty) return { ok: false, reason: empty.message, line: empty.line, offset: empty.from };

	const lexer = new Lexer(text);
	const tokens = [];
	for (;;) {
		const t = lexer.token();
		tokens.push(t);
		if (t.type === 'eof') break;
	}
	const continuation = lexer.trivia.find((t) => t.type === 'continuation');
	if (continuation) {
		return fail(text, new Unsupported('a line continuation (\\ at the end of a line)', continuation.from));
	}
	const comments = lexer.trivia.filter((t) => t.type === 'comment');

	try {
		const reader = new Reader(text, tokens, comments);
		return { ok: true, doc: reader.document() };
	} catch (e) {
		if (e instanceof Unsupported) return fail(text, e);
		throw e;
	}
}

function fail(text, e) {
	return {
		ok: false,
		reason: `The visual editor doesn't support ${e.message}.`,
		line: text.slice(0, e.offset).split('\n').length,
		offset: e.offset,
	};
}

class Reader {
	constructor(text, tokens, comments) {
		this.text = text;
		this.tokens = tokens;
		this.comments = comments;
		this.i = 0;
		this.c = 0; // next comment
	}

	peek() {
		return this.tokens[this.i];
	}

	document() {
		const { items, end } = this.items(0, false);
		return { items, trailing: this.text.slice(end) };
	}

	// Comment items between prevEnd and `until`.
	takeComments(items, prevEnd, until) {
		while (this.c < this.comments.length && this.comments[this.c].from < until) {
			const cm = this.comments[this.c++];
			if (cm.from < prevEnd) {
				throw new Unsupported('a comment inside a rule\'s condition', cm.from);
			}
			items.push({
				id: newId(), kind: 'comment', text: this.text.slice(cm.from, cm.to),
				leading: this.text.slice(prevEnd, cm.from),
			});
			prevEnd = cm.to;
		}
		return prevEnd;
	}

	// Reads statements until "}" (inBlock) or the end of the file.
	items(prevEnd, inBlock) {
		const items = [];
		for (;;) {
			const t = this.peek();
			if (t.type === 'semicolon') {
				this.i++;
				continue;
			}
			if (t.type === 'rbrace' || t.type === 'eof') {
				prevEnd = this.takeComments(items, prevEnd, t.type === 'eof' ? this.text.length + 1 : t.from);
				if (t.type === 'rbrace' && !inBlock) throw new Unsupported('a stray }', t.from);
				return { items, end: prevEnd };
			}
			prevEnd = this.takeComments(items, prevEnd, t.from);
			const item = this.statement();
			item.leading = this.text.slice(prevEnd, t.from);
			items.push(item);
			prevEnd = item.end;
			delete item.end;
		}
	}

	statement() {
		const t = this.peek();
		if (t.type === 'tokenif') return this.rule();
		if (t.type === 'lbrace') throw new Unsupported('a { block } that isn\'t part of an if', t.from);
		const a = readAction(this.tokens, this.i);
		if (a && a.action) {
			const last = this.tokens[a.next - 1];
			this.i = a.next;
			return { id: newId(), kind: 'action', action: a.action, src: this.text.slice(t.from, last.to), end: last.to };
		}
		if (a && a.unsupported) throw new Unsupported(a.unsupported, a.at.from);
		throw new Unsupported(describe(t), t.from);
	}

	rule() {
		const ifTok = this.peek();
		this.i++; // if
		this.i++; // (
		const condStart = this.i;
		let depth = 0;
		while (!(this.peek().type === 'rparen' && depth === 0)) {
			const ty = this.peek().type;
			if (ty === 'lparen') depth++;
			if (ty === 'rparen') depth--;
			this.i++;
		}
		const condition = readCondition(this.tokens.slice(condStart, this.i), this.text);
		const rparen = this.peek();
		this.i++; // )
		this.i++; // the newline after ) (maildrop requires it)

		const body = this.peek();
		let children;
		let head;
		let close;
		let end;
		if (body.type === 'lbrace') {
			this.i++;
			head = this.text.slice(ifTok.from, body.to);
			const r = this.items(body.to, true);
			children = r.items;
			const rbrace = this.peek();
			this.i++;
			close = this.text.slice(r.end, rbrace.to);
			end = rbrace.to;
		} else {
			// if (...) followed by a single statement, without braces.
			head = this.text.slice(ifTok.from, rparen.to);
			const prev = rparen.to;
			const child = this.statement();
			child.leading = this.text.slice(prev, body.from);
			end = child.end;
			delete child.end;
			children = [child];
			close = '';
		}

		// maildrop requires a newline after }, then else/elsif may follow.
		let j = this.i;
		while (this.tokens[j].type === 'semicolon' && j === this.i) j++;
		const after = this.tokens[j];
		if (after.type === 'tokenelse' || after.type === 'tokenelsif') {
			throw new Unsupported(after.type === 'tokenelse' ? 'else' : 'elsif', after.from);
		}

		return { id: newId(), kind: 'rule', condition, children, head, close, end };
	}
}

function describe(t) {
	switch (t.type) {
	case 'tokencc': return 'cc (copy to a mailbox)';
	case 'tokenwhile': return 'while loops';
	case 'foreach': return 'foreach loops';
	case 'tokenxfilter': return 'xfilter';
	case 'tokensystem': return 'system';
	case 'exception': return 'exception blocks';
	case 'dotlock': case 'flock': return 'lock blocks';
	case 'logfile': case 'log': return 'logging';
	case 'include': return 'include';
	case 'importtoken': return 'import';
	case 'unset': return 'unset';
	case 'echo': return 'echo';
	case 'qstring': return 'variables and other expressions';
	default: return 'this statement';
	}
}

// Reads the tokens between "if (" and ")".
//   condition := term (("&&" term)* | ("||" term)*)
//   term      := "!"* atom
//   atom      := /pattern/ | hasaddr string | hasaddr "(" string ")" | "(" term ")"
function readCondition(tokens, text) {
	let i = 0;
	const peek = () => tokens[i] ?? { type: 'end', from: tokens.length ? tokens[tokens.length - 1].to : 0 };

	const atom = () => {
		const t = peek();
		if (t.type === 'regexpr') {
			i++;
			const { body, flags } = splitRegExp(t.str);
			if (/\$[A-Za-z0-9_{]/.test(body.replace(/\\./g, ''))) {
				throw new Unsupported('variables in patterns', t.from);
			}
			if (/[0-9.+-]/.test(flags)) throw new Unsupported('scoring patterns (weights)', t.from);
			return classifyPattern(body, flags);
		}
		if (t.type === 'hasaddr') {
			i++;
			let paren = false;
			if (peek().type === 'lparen') {
				paren = true;
				i++;
			}
			const s = peek();
			if ((s.type !== 'qstring' && s.type !== 'sqstring') || (s.type === 'qstring' && s.str.includes('$'))) {
				throw new Unsupported('hasaddr with an expression', s.from);
			}
			i++;
			if (paren) {
				if (peek().type !== 'rparen') throw new Unsupported('hasaddr with an expression', peek().from);
				i++;
			}
			return { type: 'sentTo', address: s.str, negate: false };
		}
		if (t.type === 'lparen') {
			i++;
			const inner = term();
			if (peek().type !== 'rparen') throw new Unsupported('conditions that mix && and || or use brackets', peek().from);
			i++;
			return inner;
		}
		throw new Unsupported(t.type === 'qstring' ? 'variables and other expressions in conditions' : `${t.type === 'end' ? 'an empty condition' : 'this kind of condition'}`, t.from);
	};

	const term = () => {
		let negate = false;
		while (peek().type === 'logicalnot') {
			negate = !negate;
			i++;
		}
		const a = atom();
		return { ...a, negate: a.negate !== negate };
	};

	const tests = [term()];
	let op = null;
	while (peek().type === 'land' || peek().type === 'lor') {
		const thisOp = peek().type === 'land' ? 'and' : 'or';
		if (op && op !== thisOp) throw new Unsupported('conditions that mix && and ||', peek().from);
		op = thisOp;
		i++;
		tests.push(term());
	}
	if (i < tokens.length) throw new Unsupported('this kind of condition', tokens[i].from);
	return { op: op ?? 'and', tests };
}

// ---------------------------------------------------------------------------
// Printer

/** The condition text inside "if (...)". */
export function conditionText(condition) {
	const parts = condition.tests.map((t) => {
		const s = t.type === 'sentTo' ? `hasaddr(${quote(t.address)})` : patternFor(t);
		return (t.negate ? '!' : '') + s;
	});
	return parts.join(condition.op === 'or' ? ' || ' : ' && ');
}

const INDENT = '  ';

// Standard text before an item, given the previous sibling (or none).
function standardLeading(prev, item, depth) {
	const ind = INDENT.repeat(depth);
	if (!prev) return depth === 0 ? '' : '\n' + ind;
	if (prev.kind === 'comment' && item.kind === 'comment') return '\n' + ind;
	if (depth === 0 || prev.kind === 'rule' || item.kind === 'rule') return '\n\n' + ind;
	return '\n' + ind;
}

// When positions (a Map) is given, records where each item starts, as an
// offset into the text printed so far plus `base`.
function printItems(items, depth, positions, base = 0) {
	let out = '';
	items.forEach((item, n) => {
		out += item.leading ?? standardLeading(items[n - 1], item, depth);
		if (positions) positions.set(item.id, base + out.length);
		out += printItem(item, depth, positions, base + out.length);
	});
	return out;
}

function printItem(item, depth, positions, base = 0) {
	const ind = INDENT.repeat(depth);
	switch (item.kind) {
	case 'comment':
		return item.text;
	case 'action':
		return !item.dirty && item.src != null ? item.src : actionText(item.action);
	case 'rule': {
		const braced = !item.dirty && item.head != null;
		const head = braced ? item.head : `if (${conditionText(item.condition)})\n${ind}{`;
		const close = braced ? item.close : `\n${ind}}`;
		return head + printItems(item.children, depth + 1, positions, base + head.length) + close;
	}
	default:
		throw new Error('unknown item ' + item.kind);
	}
}

/** Turns the model back into text. */
export function printVisual(doc) {
	return printItems(doc.items, 0) + (doc.trailing ?? '\n');
}

/** Like printVisual, also returning where each item starts: Map(id -> offset). */
export function printVisualWithPositions(doc) {
	const positions = new Map();
	const text = printItems(doc.items, 0, positions) + (doc.trailing ?? '\n');
	return { text, positions };
}

// ---------------------------------------------------------------------------
// Validation (of edited and new items; the UI checks input with these too)

const DOMAIN_VALUE = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const ADDRESS_VALUE = /^[A-Za-z0-9_+=.-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]*$/;

/** Why a Test is invalid, or null if it is fine. */
export function testProblem(t) {
	if (t.type === 'sentTo') {
		return ADDRESS_VALUE.test(t.address) ? null : 'Enter an email address, like name@example.com.';
	}
	if (t.type === 'pattern') return regexProblem(t.pattern);
	if (t.type !== 'header') return 'Unknown test.';
	if (!HEADER_NAME.test(t.header)) return 'Enter a header name, like From or Subject.';
	switch (t.match) {
	case 'domain': case 'subdomain': case 'domainOrSub': case 'endsWith':
		return DOMAIN_VALUE.test(t.value) ? null : 'Enter a domain, like example.com.';
	case 'address':
		return ADDRESS_VALUE.test(t.value) ? null : 'Enter an email address, like name@example.com.';
	case 'contains':
		return t.value === '' || /[\r\n]/.test(t.value) ? 'Enter some text to look for.' : null;
	case 'regex':
		return regexProblem(t.value);
	default:
		return 'Unknown match.';
	}
}

// A pattern must stay one /.../ token: no unescaped / and no newline.
function regexProblem(p) {
	if (p === '' || /[\r\n]/.test(p)) return 'Enter a pattern.';
	for (let i = 0; i < p.length; i++) {
		if (p[i] === '\\') i++;
		else if (p[i] === '/') return 'Write / as \\/ in a pattern.';
	}
	if (p.endsWith('\\') && !p.endsWith('\\\\')) return 'A pattern cannot end with \\.';
	return null;
}

const FOLDER_VALUE = /^[^"\\$\/\r\n]*$/;

/** Why an Action is invalid, or null if it is fine. */
export function actionProblem(a) {
	switch (a.type) {
	case 'discard': return null;
	case 'forward': return ADDRESS_VALUE.test(a.address) ? null : 'Enter an email address, like name@example.com.';
	case 'folder':
		if (!FOLDER_VALUE.test(a.folder) || a.folder.startsWith('.') || a.folder.endsWith('.')) return 'Folder names cannot contain ", \\, $ or /.';
		return null;
	default: return 'Unknown action.';
	}
}

function validate(item) {
	let problem = null;
	if (item.kind === 'rule') {
		if (!item.condition.tests.length) problem = 'A rule needs a condition.';
		for (const t of item.condition.tests) problem ??= testProblem(t);
		item.children.forEach(validate);
	} else if (item.kind === 'action') {
		problem = actionProblem(item.action);
	} else if (item.kind === 'comment') {
		if (!/^#[^\r\n]*$/.test(item.text)) problem = 'A comment is a single line starting with #.';
	}
	if (problem) throw new Error(problem);
}

// ---------------------------------------------------------------------------
// Editing operations. Each changes doc in place.

/** Finds an item: { item, parent (items array), index, depth }. */
export function findItem(doc, id) {
	// parentId: the rule containing the item, or null at the top level.
	const walk = (items, depth, parentId) => {
		for (let index = 0; index < items.length; index++) {
			const item = items[index];
			if (item.id === id) return { item, parent: items, index, depth, parentId };
			if (item.kind === 'rule') {
				const r = walk(item.children, depth + 1, item.id);
				if (r) return r;
			}
		}
		return null;
	};
	return walk(doc.items, 0, null);
}

/**
 * Moves a run of top-level items (a section: its heading and items) so it
 * comes before the top-level item beforeId, or to the end (beforeId null).
 * Blank lines are kept around the moved run, so that headings on either
 * side don't merge into one.
 */
export function moveSection(doc, ids, beforeId) {
	const block = ids.map((id) => {
		const i = doc.items.findIndex((x) => x.id === id);
		if (i < 0) throw new Error('no top-level item ' + id);
		return doc.items[i];
	});
	if (beforeId != null && ids.includes(beforeId)) return;
	const start = doc.items.indexOf(block[0]);
	doc.items.splice(start, block.length);
	// Whatever now follows the gap keeps its place; if it is first, it
	// loses any leading blank line.
	if (start === 0) fixFirst(doc.items);
	else separate(doc.items, start);

	const index = beforeId == null ? doc.items.length : doc.items.findIndex((x) => x.id === beforeId);
	if (index < 0) throw new Error('no top-level item ' + beforeId);
	block[0].leading = null;
	doc.items.splice(index, 0, ...block);
	if (index === 0) {
		block[0].leading = '';
		fixFirst(doc.items.slice(block.length));
	} else {
		separate(doc.items, index);
	}
	separate(doc.items, index + block.length);
}

// Makes sure a top-level comment at items[i] is separated from the item
// before it by a blank line, so it stays a heading of its own.
function separate(items, i) {
	const item = items[i];
	if (!item || i === 0 || item.kind !== 'comment') return;
	if (item.leading == null || !/\n[ \t]*\n/.test(item.leading)) item.leading = '\n\n';
}

function childrenOf(doc, parentId) {
	if (parentId == null) return { items: doc.items, depth: 0 };
	const p = findItem(doc, parentId);
	if (!p || p.item.kind !== 'rule') throw new Error('no rule ' + parentId);
	return { items: p.item.children, depth: p.depth + 1 };
}

// Prints an item, and everything in it, in the standard layout (for items
// moved to a different depth, whose original indentation would be wrong).
function relayout(item) {
	item.leading = null;
	if (item.kind === 'rule') {
		item.dirty = true;
		item.children.forEach(relayout);
	}
}

// After items move around, the first item in a list must not keep a
// leading blank line meant for a position further down.
function fixFirst(items) {
	if (items[0]) items[0].leading = null;
}

/** Creates an item (new items have no original text). */
export function makeItem(fields) {
	const item = { id: newId(), leading: null, ...fields };
	if (item.kind === 'rule') item.children = (item.children ?? []).map((c) => (c.id ? c : makeItem(c)));
	return item;
}

/** Inserts a new item into a rule (parentId) or the top level (null). */
export function insertItem(doc, parentId, index, item) {
	const { items } = childrenOf(doc, parentId);
	if (!item.id) item = makeItem(item);
	validate(item);
	items.splice(index, 0, item);
	if (index === 0 && items[1]) items[1].leading = null;
	// The first item in an empty file: end the file with a newline.
	if (parentId == null && items.length === 1 && !doc.trailing) doc.trailing = '\n';
	return item;
}

/** Removes an item (and anything inside it). */
export function removeItem(doc, id) {
	const f = findItem(doc, id);
	if (!f) throw new Error('no item ' + id);
	f.parent.splice(f.index, 1);
	if (f.index === 0) fixFirst(f.parent);
	return f.item;
}

/** Moves an item to position index in a rule (parentId) or the top level. */
export function moveItem(doc, id, parentId, index) {
	const f = findItem(doc, id);
	if (!f) throw new Error('no item ' + id);
	// Can't move a rule into itself.
	if (parentId != null && (parentId === id || (f.item.kind === 'rule' && findItem({ items: f.item.children }, parentId)))) {
		throw new Error('cannot move a rule into itself');
	}
	f.parent.splice(f.index, 1);
	if (f.index === 0) fixFirst(f.parent);
	const { items, depth } = childrenOf(doc, parentId);
	if (depth !== f.depth) relayout(f.item);
	f.item.leading = null;
	items.splice(index, 0, f.item);
	if (index === 0 && items[1]) items[1].leading = null;
	return f.item;
}

/**
 * Changes an item's fields: condition (rule), action (action) or text
 * (comment). The item is then printed in the standard layout.
 */
export function updateItem(doc, id, fields) {
	const f = findItem(doc, id);
	if (!f) throw new Error('no item ' + id);
	validate({ ...f.item, ...fields, children: [] });
	Object.assign(f.item, fields);
	f.item.dirty = true;
	return f.item;
}

// ---------------------------------------------------------------------------
// Sections

/**
 * Groups the top-level items into sections for display. A run of comment
 * lines (with no blank line between them) is a section heading, and the
 * section runs until the next heading. Items before the first comment form
 * a section without a heading.
 *
 * Returns [{ heading: Item[], items: Item[] }].
 */
export function sections(doc) {
	const out = [];
	let cur = null;
	for (const item of doc.items) {
		if (item.kind === 'comment') {
			// Joins the heading above if it directly follows it.
			const joins = cur && cur.items.length === 0 && cur.heading.length > 0 && !hasBlankLine(item);
			if (joins) {
				cur.heading.push(item);
			} else {
				cur = { heading: [item], items: [] };
				out.push(cur);
			}
			continue;
		}
		if (!cur) {
			cur = { heading: [], items: [] };
			out.push(cur);
		}
		cur.items.push(item);
	}
	return out;
}

function hasBlankLine(item) {
	// Original layout: a blank line is two newlines. A new or moved comment
	// (no original layout) gets the standard layout, which only joins a
	// comment directly after another one.
	return item.leading == null ? false : /\n[ \t]*\n/.test(item.leading);
}

// ---------------------------------------------------------------------------
// For tests: the meaning of a document, without ids and layout.

export function plain(doc) {
	const strip = (item) => {
		switch (item.kind) {
		case 'comment': return { kind: 'comment', text: item.text };
		case 'action': return { kind: 'action', action: item.action };
		case 'rule': return { kind: 'rule', condition: item.condition, children: item.children.map(strip) };
		}
		return null;
	};
	return doc.items.map(strip);
}
