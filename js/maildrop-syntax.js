// maildrop filter file syntax checker and tokenizer.
//
// This is a line-by-line port of the lexer (lexer.C) and recursive-descent
// parser (recipeparse.C) from maildrop 3.2.1, so it accepts and rejects
// exactly the same files, with the same error messages and line numbers.
// lib/MaildropSyntax.php is the PHP port of this file; keep the two in step.
// tests/ holds a corpus whose expected results come from maildrop itself.
//
// On top of maildrop's own errors it adds:
//   - hints explaining the common layout mistakes maildrop rejects,
//   - warnings for things maildrop accepts but almost certainly aren't meant
//     (e.g. an `if` whose body is empty because of a blank line), and
//   - checks of /pattern/ regular expressions, which maildrop only compiles
//     when the filter runs.

// ---------------------------------------------------------------------------
// Tokens (token.h / token.C)

// Display names, in maildrop's Token::Name() format.
const NAMES = {
	error: 'error', eof: 'eof', equals: '=', lbrace: '{', rbrace: '}',
	semicolon: ';', plus: '+', minus: '-', mult: '*', divi: '/', lt: '<',
	le: '<=', gt: '>', ge: '>=', eq: '==', ne: '!=', lor: '||', land: '&&',
	bor: '|', band: '&', lparen: '(', rparen: ')', logicalnot: '!',
	bitwisenot: '~', slt: 'lt', sle: 'le', sgt: 'gt', sge: 'ge', seq: 'eq',
	sne: 'ne', length: 'length', substr: 'substr', comma: ',', strregexp: '=~',
	tokenif: 'if', tokenelse: 'else', tokenelsif: 'elsif', tokenwhile: 'while',
	tokento: 'to', tokencc: 'cc', exception: 'exception', echo: 'echo',
	tokenxfilter: 'xfilter', tokensystem: 'system', dotlock: 'dotlock',
	flock: 'flock', logfile: 'logfile', log: 'log', include: 'include',
	exit: 'exit', foreach: 'foreach', getaddr: 'getaddr', lookup: 'lookup',
	escape: 'escape', to_lower: 'tolower', to_upper: 'toupper',
	hasaddr: 'hasaddr', gdbmopen: 'gdbmopen', gdbmclose: 'gdbmclose',
	gdbmfetch: 'gdbmfetch', gdbmstore: 'gdbmstore', timetoken: 'time',
	importtoken: 'import', unset: 'unset',
};

export function tokenName(t) {
	switch (t.type) {
	case 'qstring': return 'string: "' + t.str + '"';
	case 'sqstring': return "string: '" + t.str + "'";
	case 'btstring': return 'string: `' + t.str + '`';
	case 'regexpr': return 'regexp: ' + t.str;
	default: return NAMES[t.type] ?? 'error';
	}
}

// Words the lexer turns into keyword tokens (anything else is a string).
const KEYWORDS = {
	lt: 'slt', le: 'sle', gt: 'sgt', ge: 'sge', eq: 'seq', ne: 'sne',
	to: 'tokento', cc: 'tokencc', length: 'length', substr: 'substr',
	if: 'tokenif', elsif: 'tokenelsif', else: 'tokenelse',
	while: 'tokenwhile', exception: 'exception', echo: 'echo',
	xfilter: 'tokenxfilter', system: 'tokensystem', dotlock: 'dotlock',
	flock: 'flock', logfile: 'logfile', log: 'log', include: 'include',
	exit: 'exit', foreach: 'foreach', getaddr: 'getaddr', lookup: 'lookup',
	escape: 'escape', tolower: 'to_lower', toupper: 'to_upper',
	hasaddr: 'hasaddr', gdbmopen: 'gdbmopen', gdbmclose: 'gdbmclose',
	gdbmfetch: 'gdbmfetch', gdbmstore: 'gdbmstore', time: 'timetoken',
	import: 'importtoken', '-': 'minus', unset: 'unset',
};

// Token categories, for highlighting.
const STATEMENT_KEYWORDS = new Set([
	'tokenif', 'tokenelse', 'tokenelsif', 'tokenwhile', 'tokento', 'tokencc',
	'exception', 'echo', 'tokenxfilter', 'tokensystem', 'dotlock', 'flock',
	'logfile', 'log', 'include', 'exit', 'foreach', 'importtoken', 'unset',
]);
const FUNCTION_KEYWORDS = new Set([
	'length', 'substr', 'getaddr', 'lookup', 'escape', 'to_lower', 'to_upper',
	'hasaddr', 'gdbmopen', 'gdbmclose', 'gdbmfetch', 'gdbmstore', 'timetoken',
]);
const WORD_OPERATORS = new Set(['slt', 'sle', 'sgt', 'sge', 'seq', 'sne']);

export function tokenCategory(t) {
	switch (t.type) {
	case 'qstring': return t.quoted ? 'string' : 'word';
	case 'sqstring': return 'string';
	case 'btstring': return 'command';
	case 'regexpr': return 'regexp';
	case 'error': return 'invalid';
	case 'semicolon': case 'eof': return null;
	case 'lbrace': case 'rbrace': case 'lparen': case 'rparen': return 'bracket';
	}
	if (STATEMENT_KEYWORDS.has(t.type)) return 'keyword';
	if (FUNCTION_KEYWORDS.has(t.type)) return 'function';
	if (WORD_OPERATORS.has(t.type)) return 'operator';
	return 'operator';
}

// C-locale character classes, applied to UTF-16 code units. Every byte of a
// non-ASCII UTF-8 character is >= 0x80 and so in no class, as is every
// non-ASCII code unit, so treating code units like bytes gives maildrop's
// results.
const isspace = (c) => c === 32 || (c >= 9 && c <= 13);
const isalnum = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isdigit = (c) => c >= 48 && c <= 57;
// Characters allowed in an unquoted string ...
const isUnq = (c) => c >= 0 && (isalnum(c) || c === 95 /* _ */ || c === 45 /* - */ ||
	c === 64 /* @ */ || c === 46 /* . */ || c === 58 /* : */ || c === 47 /* / */ ||
	c === 36 /* $ */ || c === 123 /* { */ || c === 125 /* } */);
// ... and at the start of one (not { or }).
const isLeadUnq = (c) => isUnq(c) && c !== 123 && c !== 125;

const MISSING_QUOTE = "maildrop: Missing ', \", or `.";

// ---------------------------------------------------------------------------
// Lexer (lexer.C)

export class Lexer {
	constructor(text) {
		this.s = text;
		this.pos = 0;
		this.linenum = 1;
		this.lasttokentype = 'semicolon';
		this.closed = false;
		this.messages = []; // Lexer error messages, as maildrop prints them.
		this.trivia = []; // Comments and line continuations, for highlighting.
	}

	cur() {
		return this.pos < this.s.length ? this.s.charCodeAt(this.pos) : -1;
	}

	next() {
		if (this.pos >= this.s.length) return -1;
		const c = this.s.charCodeAt(this.pos++);
		if (c === 10) ++this.linenum;
		return c;
	}

	token() {
		let t;
		if (this.closed) {
			t = { type: 'eof', str: '', from: this.s.length, to: this.s.length };
		} else {
			t = this.token2();
			if (t.type === 'eof') this.closed = true;
		}
		this.lasttokentype = t.type;
		return t;
	}

	token2() {
		let c;
		const t = { type: 'error', str: '', from: this.pos, to: this.pos };

		// Eat whitespace & comments.
		for (;;) {
			while ((c = this.cur()) >= 0 && isspace(c)) {
				const at = this.pos;
				this.next();
				if (c === 10 || c === 13) { // Treat as semicolon
					t.type = 'semicolon';
					t.from = at;
					t.to = at + 1;
					return t;
				}
			}
			if (c === 92) { // Continued line? A backslash followed by
				// whitespace discards the rest of the line, newline included.
				const at = this.pos;
				this.next();
				c = this.cur();
				if (c < 0 || !isspace(c)) {
					t.from = at;
					t.to = this.pos;
					return t; // Error
				}
				while (c >= 0 && c !== 10) {
					this.next();
					c = this.cur();
				}
				if (c === 10) this.next();
				this.trivia.push({ type: 'continuation', from: at, to: this.pos });
				continue;
			}

			if (c !== 35) break; // #
			const at = this.pos;
			while ((c = this.next()) >= 0 && c !== 10)
				;
			if (c === 10) {
				this.trivia.push({ type: 'comment', from: at, to: this.pos - 1 });
				t.type = 'semicolon';
				t.from = this.pos - 1;
				t.to = this.pos;
				return t;
			}
			this.trivia.push({ type: 'comment', from: at, to: this.pos });
		}

		if (c < 0) {
			t.type = this.lasttokentype === 'semicolon' ? 'eof' : 'semicolon';
			t.from = t.to = this.pos;
			return t;
		}

		t.from = this.pos;
		let pattern = '';

		// String, quoted by ", ', or `

		if (c === 39 || c === 34 || c === 96) {
			const ttype = c === 39 ? 'sqstring' : c === 96 ? 'btstring' : 'qstring';
			const quote = c;
			this.next();

			const missquote = () => {
				this.messages.push({ message: MISSING_QUOTE, from: t.from, to: this.pos });
				t.to = this.pos;
				return t;
			};

			let q;
			// Grab string until matching close is found.
			while ((q = this.cur()) !== quote) {
				if (q < 0 || q === 10 || q === 13) return missquote();

				// Backslash escape
				if (q !== 92) {
					this.next();
					pattern += String.fromCharCode(q);
					continue;
				}
				this.next();

				// Look what's after the backslash. If it's whitespace, we may
				// have a continuation on the next line.
				const qq = this.cur();
				if (qq < 0) return missquote();
				if (!isspace(qq) && qq !== 13 && qq !== 10) {
					if (qq !== quote && qq !== 92) pattern += '\\';
					pattern += String.fromCharCode(qq);
					this.next();
					continue;
				}

				// If it's not a continuation, keep the characters, so save
				// the current length of the string to backtrack to.
				const l = pattern.length;
				pattern += '\\';

				// Collect all whitespace after the backslash, not including
				// newline characters.
				while ((q = this.cur()) >= 0 && isspace(q) && q !== 13 && q !== 10) {
					pattern += String.fromCharCode(q);
					this.next();
				}
				if (q < 0) return missquote();

				// If the next character is a newline char, or a comment, we
				// have a continuation.
				if (q !== 35 && q !== 13 && q !== 10) continue;
				pattern = pattern.slice(0, l); // Discard padding
				while (q !== 10) {
					if (q < 0) return missquote();
					this.next();
					q = this.cur();
				}
				// Discard all whitespace at the beginning of the next line.
				this.next();
				while ((q = this.cur()) >= 0 && isspace(q)) this.next();
				if (q < 0) return missquote();
			}
			this.next();
			t.type = ttype;
			t.str = pattern;
			t.quoted = true;
			t.to = this.pos;
			return t;
		}

		// A pattern - "/", then arbitrary text, terminated by "/"

		if (c === 47 && this.lasttokentype !== 'equals' &&
			this.lasttokentype !== 'tokento' && this.lasttokentype !== 'tokencc') {
			pattern += '/';
			this.next();
			c = this.cur();
			if (c === 13 || c === 10 || c < 0 || isspace(c)) {
				t.type = 'divi';
				t.to = this.pos;
				return t;
			}

			while ((c = this.cur()) !== 47) {
				if (c < 0 || c === 13 || c === 10) {
					t.to = this.pos;
					return t; // Error token - let parser throw an error
				}
				if (c === 92) {
					pattern += '\\';
					this.next();
					c = this.cur();
					if (c < 0 || c === 13 || c === 10) {
						t.to = this.pos;
						return t;
					}
				}
				pattern += String.fromCharCode(c);
				this.next();
			}
			pattern += '/';
			this.next();
			if ((c = this.cur()) === 58) { // :
				pattern += ':';
				this.next();
				while ((c = this.cur()) >= 0 && (isalnum(c) ||
					c === 45 || c === 43 || c === 46 || c === 44)) {
					pattern += String.fromCharCode(c);
					this.next();
				}
			}
			t.type = 'regexpr';
			t.str = pattern;
			t.to = this.pos;
			return t;
		}

		// Letters, digits, -, ., :, /, can be in an unquoted string

		if (isLeadUnq(c)) {
			do {
				this.next();
				pattern += String.fromCharCode(c);
				c = this.cur();
			} while (isUnq(c));
			t.to = this.pos;

			while (c >= 0 && isspace(c) && c !== 13 && c !== 10) {
				this.next();
				c = this.cur();
			}
			t.type = Object.hasOwn(KEYWORDS, pattern) ? KEYWORDS[pattern] : 'qstring';
			if (t.type === 'qstring') t.str = pattern;
			return t;
		}

		const two = (second, yes, no) => {
			this.next();
			if (this.cur() === second) {
				this.next();
				t.type = yes;
			} else {
				t.type = no;
			}
			t.to = this.pos;
			return t;
		};
		const one = (type) => {
			this.next();
			t.type = type;
			t.to = this.pos;
			return t;
		};

		switch (c) {
		case 38: return two(38, 'land', 'band'); // &
		case 124: return two(124, 'lor', 'bor'); // |
		case 123: return one('lbrace');
		case 125: return one('rbrace');
		case 40: return one('lparen');
		case 41: return one('rparen');
		case 59: return one('semicolon');
		case 43: return one('plus');
		case 42: return one('mult');
		case 126: return one('bitwisenot');
		case 60: return two(61, 'le', 'lt'); // <
		case 62: return two(61, 'ge', 'gt'); // >
		case 61: // =
			this.next();
			if (this.cur() === 126) {
				this.next();
				t.type = 'strregexp';
			} else if (this.cur() !== 61) {
				t.type = 'equals';
			} else {
				this.next();
				t.type = 'eq';
			}
			t.to = this.pos;
			return t;
		case 33: return two(61, 'ne', 'logicalnot'); // !
		case 44: return one('comma');
		}
		this.next();
		t.to = this.pos;
		return t; // Let the parser throw an error.
	}
}

// ---------------------------------------------------------------------------
// Parser (recipeparse.C)
//
// Builds no tree: it only needs to accept or reject, and to note things
// worth warning about.

class SyntaxError_ {
	constructor(message, hint) {
		this.message = message;
		this.hint = hint;
	}
}

class Parser {
	constructor(lexer, opts) {
		this.lex = lexer;
		this.gdbm = opts.gdbm;
		this.warnings = [];
		this.regexps = []; // regexpr tokens, checked after parsing
		this.cur = null;
	}

	advance() {
		this.cur = this.lex.token();
		if (this.cur.type === 'regexpr') this.regexps.push(this.cur);
	}

	is(type) {
		return this.cur.type === type;
	}

	fail(message, hint) {
		throw new SyntaxError_(message, hint ?? this.hintFor(message));
	}

	// Explanations for the layout rules people most often trip over.
	hintFor(message) {
		const t = this.cur.type;
		if (message === 'Syntax error after )' && t === 'lbrace')
			return 'Put the { on its own line, after the line with the closing ).';
		if (message === 'Syntax error after }' && (t === 'tokenelse' || t === 'tokenelsif'))
			return 'Put else/elsif on the line after the }, not on the same line.';
		if (message === 'Syntax error after else' && t === 'lbrace')
			return 'Put the { on its own line, after else.';
		if (message === 'Syntax error.' && (t === 'tokenelse' || t === 'tokenelsif'))
			return 'else/elsif must be on the line straight after the } that closes the if block, with no blank or comment lines in between.';
		if (message === 'Syntax error.' && t === 'semicolon' && this.expectBraceAfter)
			return 'The { must be on the same line as ' + this.expectBraceAfter + '.';
		return undefined;
	}

	parseRecipe() {
		this.advance();
		this.parseStatementList();
		if (!this.is('eof')) this.fail('Syntax error.');
	}

	parseStatementList() {
		let type;
		while ((type = this.cur.type) !== 'rbrace' && type !== 'eof') {
			if (type === 'semicolon') {
				this.advance();
				continue;
			}
			this.parseStatement();
		}
	}

	// The body of if/else/while/foreach. A lone newline here is an empty
	// statement, which maildrop accepts but which is almost never intended.
	parseSubStatement(owner) {
		if (this.is('semicolon')) {
			const name = owner.elsif ? 'elsif' : NAMES[owner.type];
			const crlf = this.lex.s[this.cur.from] === '\n' && this.lex.s[this.cur.from - 1] === '\r';
			this.warnings.push({
				from: owner.from,
				to: owner.to,
				message: crlf
					? `This ${name} has an empty body because the file has Windows (CRLF) line endings, which maildrop reads as two line breaks. Convert the file to Unix (LF) line endings.`
					: `This ${name} has an empty body: maildrop ends it at the blank or comment line that follows, so the next statement always runs. Remove the blank line.`,
			});
			this.advance();
			return;
		}
		this.parseStatement();
	}

	parseStatement() {
		const start = this.cur;

		switch (this.cur.type) {
		case 'tokenif':
			this.advance();
			if (!this.is('lparen')) this.fail('Syntax error after if');
			this.advance();
			this.parseExpr();
			if (!this.is('rparen')) this.fail('Missing )');
			this.advance();
			if (!this.is('semicolon')) this.fail('Syntax error after )');
			this.advance();
			this.parseSubStatement(start);
			if (this.is('tokenelse')) {
				const elseTok = this.cur;
				this.advance();
				if (!this.is('semicolon')) this.fail('Syntax error after else');
				this.advance();
				this.parseSubStatement(elseTok);
			} else if (this.is('tokenelsif')) {
				// maildrop re-tags elsif as if and parses it as a statement.
				this.cur = { ...this.cur, type: 'tokenif', elsif: true };
				this.parseStatement();
			}
			return;
		case 'tokenwhile':
			this.advance();
			if (!this.is('lparen')) this.fail('Syntax error after while');
			this.advance();
			this.parseExpr();
			if (!this.is('rparen')) this.fail('Missing )');
			this.advance();
			if (!this.is('semicolon')) this.fail('Syntax error after else'); // sic
			this.advance();
			this.parseSubStatement(start);
			return;
		case 'lbrace':
			this.advance();
			this.parseStatementList();
			if (!this.is('rbrace')) this.fail('Missing }');
			this.advance();
			if (!this.is('semicolon')) this.fail('Syntax error after }');
			this.advance();
			return;
		case 'exception':
			this.advance();
			this.expectBraceAfter = 'exception';
			if (!this.is('lbrace')) this.fail('Syntax error.');
			this.expectBraceAfter = undefined;
			this.parseStatement();
			return;
		case 'dotlock':
		case 'flock':
			this.advance();
			this.parseExpr();
			this.expectBraceAfter = NAMES[start.type];
			if (!this.is('lbrace')) this.fail('Syntax error.');
			this.expectBraceAfter = undefined;
			this.parseStatement();
			return;
		case 'tokento':
		case 'tokencc':
		case 'echo':
		case 'tokenxfilter':
		case 'tokensystem':
		case 'logfile':
		case 'log':
		case 'include':
		case 'importtoken':
		case 'unset':
			this.advance();
			this.parseExpr();
			if (!this.is('semicolon')) this.fail('Syntax error.');
			this.advance();
			return;
		case 'exit':
			this.advance();
			if (!this.is('semicolon')) this.fail('Syntax error.');
			this.advance();
			return;
		case 'foreach': {
			this.advance();
			const node = this.parseExpr();
			if (node !== 'strregexp' && node !== 'regexpr') this.fail('Syntax error.');
			if (!this.is('semicolon')) this.fail('Syntax error.');
			this.advance();
			this.parseSubStatement(start);
			return;
		}
		default:
			break;
		}
		this.parseExpr();
		if (!this.is('semicolon')) this.fail('Syntax error.');
		this.advance();
	}

	// Each parse function returns the type of the node maildrop would build,
	// where callers need it ('qstring' for assignment targets; 'regexpr' and
	// 'strregexp' for foreach). 'expr' stands for any other node.

	parseExpr() {
		return this.parseAssign();
	}

	parseAssign() {
		let n = this.parseLogicalOr();
		while (this.is('equals')) {
			this.advance();
			if (n !== 'qstring') this.fail('Syntax error before =');
			this.parseLogicalOr();
			n = 'expr';
		}
		return n;
	}

	parseLogicalOr() {
		let n = this.parseLogicalAnd();
		while (this.is('lor')) {
			this.advance();
			this.parseLogicalAnd();
			n = 'expr';
		}
		return n;
	}

	parseLogicalAnd() {
		let n = this.parseComparison();
		while (this.is('land')) {
			this.advance();
			this.parseComparison();
			n = 'expr';
		}
		return n;
	}

	parseComparison() {
		const n = this.parseBitwiseOr();
		switch (this.cur.type) {
		case 'lt': case 'le': case 'gt': case 'ge': case 'eq': case 'ne':
		case 'slt': case 'sle': case 'sgt': case 'sge': case 'seq': case 'sne':
			break;
		default:
			return n;
		}
		this.advance();
		this.parseBitwiseOr();
		return 'expr';
	}

	parseBitwiseOr() {
		let n = this.parseBitwiseAnd();
		while (this.is('bor')) {
			this.advance();
			this.parseBitwiseAnd();
			n = 'expr';
		}
		return n;
	}

	parseBitwiseAnd() {
		let n = this.parseAddSub();
		while (this.is('band')) {
			this.advance();
			this.parseAddSub();
			n = 'expr';
		}
		return n;
	}

	parseAddSub() {
		let n = this.parseMultDiv();
		while (this.is('plus') || this.is('minus')) {
			this.advance();
			this.parseMultDiv();
			n = 'expr';
		}
		return n;
	}

	parseMultDiv() {
		let n = this.parseStrRegExp();
		while (this.is('mult') || this.is('divi')) {
			this.advance();
			this.parseElement(); // sic: not parseStrRegExp
			n = 'expr';
		}
		return n;
	}

	parseStrRegExp() {
		let n = this.parseElement();
		while (this.is('strregexp')) {
			this.advance();
			if (!this.is('regexpr')) this.fail('Syntax error after =~');
			this.parseElement();
			n = 'strregexp';
		}
		return n;
	}

	// Parses "(" expr ["," expr ...] ")" for the function forms.
	parseArgs(open, minArgs, maxArgs) {
		if (!this.is('lparen')) this.fail(open);
		this.advance();
		this.parseExpr();
		for (let i = 1; i < maxArgs; i++) {
			if (i < minArgs) {
				if (!this.is('comma')) this.fail(minArgs === 2 && open === 'Missing (.' ? 'Missing ,.' : 'Missing ,');
			} else if (!this.is('comma')) {
				break;
			}
			this.advance();
			this.parseExpr();
		}
		if (!this.is('rparen')) this.fail('Missing )');
		this.advance();
	}

	parseElement() {
		switch (this.cur.type) {
		case 'length':
		case 'getaddr':
		case 'escape':
		case 'logicalnot':
		case 'bitwisenot':
		case 'to_lower':
		case 'to_upper':
		case 'hasaddr':
			this.advance();
			this.parseElement();
			return 'expr';
		case 'substr':
			this.advance();
			this.parseArgs('Missing (', 2, 3);
			return 'expr';
		case 'lookup':
			this.advance();
			this.parseArgs('Missing (', 2, 3);
			return 'expr';
		case 'regexpr':
			this.advance();
			return 'regexpr';
		case 'lparen': {
			this.advance();
			const n = this.parseExpr();
			if (!this.is('rparen')) this.fail('Missing )');
			this.advance();
			return n;
		}
		case 'gdbmopen':
		case 'gdbmclose':
		case 'gdbmfetch':
		case 'gdbmstore':
			if (!this.gdbm) this.fail('GDBM/DB support is not available.');
			switch (this.cur.type) {
			case 'gdbmopen':
				this.advance();
				this.parseArgs('Missing (.', 1, 2);
				break;
			case 'gdbmclose':
				this.advance();
				break;
			case 'gdbmfetch':
				this.advance();
				this.parseArgs('Missing (.', 1, 3);
				break;
			case 'gdbmstore':
				this.advance();
				this.parseArgs('Missing (.', 2, 2);
				break;
			}
			return 'expr';
		case 'timetoken':
			this.advance();
			return 'expr';
		default:
			break;
		}
		return this.parseString();
	}

	// Consecutive strings are automatically concatenated.
	parseString() {
		let count = 0;
		let type = 'expr';
		for (;;) {
			switch (this.cur.type) {
			case 'qstring':
			case 'sqstring':
			case 'btstring':
				type = this.cur.type;
				break;
			default:
				this.fail('Syntax error.');
			}
			++count;
			this.advance();
			switch (this.cur.type) {
			case 'qstring':
			case 'sqstring':
			case 'btstring':
				continue;
			}
			break;
		}
		return count === 1 ? type : 'concat';
	}
}

// ---------------------------------------------------------------------------
// Regular expressions

// Splits a regexpr token ("/body/:flags") the way RecipeNode::ParseRegExp
// does.
export function splitRegExp(str) {
	const s = str.slice(1);
	let i = 0;
	let flags = '';
	for (; i < s.length; i++) {
		if (s[i] === '/') {
			if (s[i + 1] === ':') flags = s.slice(i + 2);
			break;
		}
		if (s[i] === '\\' && i + 1 < s.length) i++;
	}
	return { body: s.slice(0, i), flags };
}

// Does the string use $VAR / ${VAR} expansion (RecipeNode::dollarexpand)?
// Returns the variable spans (offsets into s) and any unterminated ${.
export function findVariables(s) {
	const vars = [];
	let unterminated = null;
	for (let i = 0; i < s.length; i++) {
		if (s[i] === '\\' && i + 1 < s.length) {
			i++;
			continue;
		}
		if (s[i] !== '$' || i + 1 >= s.length) continue;
		if (s[i + 1] === '{') {
			let j = i + 2;
			while (j < s.length && s[j] !== '}' && !isspace(s.charCodeAt(j))) j++;
			if (j >= s.length || s[j] !== '}') {
				unterminated ??= i;
				continue;
			}
			vars.push({ from: i, to: j + 1, name: s.slice(i + 2, j) });
			i = j;
		} else if (isalnum(s.charCodeAt(i + 1)) || s[i + 1] === '_') {
			let j = i + 1;
			while (j < s.length && (isalnum(s.charCodeAt(j)) || s[j] === '_')) j++;
			vars.push({ from: i, to: j, name: s.slice(i + 1, j) });
			i = j - 1;
		}
	}
	return { vars, unterminated };
}

const KNOWN_FLAGS = new Set(['h', 'H', 'b', 'w', 'D']);

// Flags letters maildrop ignores. Weights (digits, '.', '+', '-', ',') start
// the scoring part, after which maildrop stops looking at flags.
export function unknownFlags(flags) {
	const unknown = [];
	for (const ch of flags) {
		const c = ch.charCodeAt(0);
		if (isdigit(c) || ch === '.' || ch === '-' || ch === '+') break;
		if (ch === ',') continue;
		if (!KNOWN_FLAGS.has(ch) && !unknown.includes(ch)) unknown.push(ch);
	}
	return unknown;
}

// A conservative check of PCRE2 pattern syntax: it reports only mistakes
// PCRE2 is certain to reject, so it never flags a valid pattern. The PHP port
// compiles patterns with PCRE2 itself, which catches everything.
export function checkPcre(p) {
	const groups = [];
	let atomStart = true; // At a position where a quantifier is an error.
	let i = 0;
	const n = p.length;
	while (i < n) {
		const ch = p[i];
		if (ch === '\\') {
			if (p[i + 1] === 'Q') { // \Q...\E literal
				const end = p.indexOf('\\E', i + 2);
				i = end < 0 ? n : end + 2;
				atomStart = false;
				continue;
			}
			const e = p[i + 1];
			if (e !== undefined && 'FLlUu'.includes(e))
				return { offset: i, message: `PCRE2 does not support \\${e}` };
			if (e !== undefined && 'IJMOTYijmqy'.includes(e))
				return { offset: i, message: `unrecognized escape sequence \\${e}` };
			i += 2;
			atomStart = false;
			continue;
		}
		if (ch === '[') {
			const end = classEnd(p, i);
			if (end.error) return end.error;
			i = end.next;
			atomStart = false;
			continue;
		}
		if (ch === '(') {
			if (p.startsWith('(?#', i)) {
				const end = p.indexOf(')', i);
				if (end < 0) return { offset: i, message: 'missing ) at end of (?# comment' };
				i = end + 1;
				continue;
			}
			groups.push(i);
			i++;
			// Skip a group prefix such as ?: ?= ?<name> ?P<name> *VERB so
			// that it isn't taken for a quantifier.
			if (p[i] === '?' || p[i] === '*') {
				i++;
				if (p[i] === 'P' && p[i + 1] === '<') i++;
				if (p[i] === '<' && p[i + 1] !== '=' && p[i + 1] !== '!') {
					const close = p.indexOf('>', i);
					if (close > 0) i = close;
				}
				// Flag settings like (?i) are not atoms; let the next char
				// decide.
			}
			atomStart = true;
			continue;
		}
		if (ch === ')') {
			if (groups.length === 0) return { offset: i, message: 'unmatched closing parenthesis' };
			groups.pop();
			i++;
			atomStart = false;
			continue;
		}
		if (ch === '|') {
			i++;
			atomStart = true;
			continue;
		}
		if (ch === '*' || ch === '+' || ch === '?') {
			if (atomStart && !(i > 0 && p[i - 1] === '(')) {
				return { offset: i, message: 'quantifier does not follow a repeatable item' };
			}
			i++;
			// Lazy/possessive suffix.
			if (p[i] === '?' || p[i] === '+') i++;
			// A second quantifier is sometimes valid (a{2}*); stay conservative.
			atomStart = false;
			continue;
		}
		if (ch === '{') {
			const m = /^\{(\d+)(?:,(\d*))?\}/.exec(p.slice(i));
			if (m && m[2] !== undefined && m[2] !== '' && Number(m[1]) > Number(m[2]))
				return { offset: i, message: 'numbers out of order in {} quantifier' };
			i += m ? m[0].length : 1;
			atomStart = false;
			continue;
		}
		if (ch === '^' || ch === '$') {
			i++;
			atomStart = false;
			continue;
		}
		i++;
		atomStart = false;
	}
	if (groups.length) return { offset: groups[groups.length - 1], message: 'missing closing parenthesis' };
	return null;
}

// Finds the end of the character class starting at p[i] === '['.
function classEnd(p, i) {
	const start = i;
	i++;
	if (p[i] === '^') i++;
	if (p[i] === ']') i++; // A leading ] is literal.
	let prev = null; // Previous literal char code, for range checks.
	while (i < p.length) {
		const ch = p[i];
		if (ch === ']') return { next: i + 1 };
		if (ch === '[' && p[i + 1] === ':') { // POSIX class [:alpha:]
			const close = p.indexOf(':]', i + 2);
			if (close >= 0) {
				i = close + 2;
				prev = null;
				continue;
			}
		}
		if (ch === '\\') {
			if (p[i + 1] === 'Q') {
				const end = p.indexOf('\\E', i + 2);
				i = end < 0 ? p.length : end + 2;
				prev = null;
				continue;
			}
			i += 2;
			prev = null;
			continue;
		}
		if (ch === '-' && prev !== null && p[i + 1] !== undefined && p[i + 1] !== ']' &&
			p[i + 1] !== '\\' && p[i + 1] !== '[') {
			const hi = p.charCodeAt(i + 1);
			if (hi < prev) return { error: { offset: i - 1, message: 'range out of order in character class' } };
			i += 2;
			prev = null;
			continue;
		}
		prev = p.charCodeAt(i);
		i++;
	}
	return { error: { offset: start, message: 'missing terminating ] for character class' } };
}

// ---------------------------------------------------------------------------
// Public API

// A friendlier message for a token the lexer couldn't make sense of.
function errorTokenMessage(text, t) {
	const c = String.fromCodePoint(text.codePointAt(t.from));
	if (c === '/') return 'Missing closing / for this pattern. Patterns cannot span lines.';
	if (c === '\\') return 'Outside a string, \\ must be followed by a space or the end of the line (a line continuation).';
	return `Unexpected character ${JSON.stringify(c)}. Put text containing it in quotes.`;
}

// Line number (1-based) of a character offset.
function lineOf(text, offset) {
	let line = 1;
	for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
	return line;
}

/**
 * Checks a maildrop filter file.
 *
 * Returns {
 *   ok:        true if maildrop would accept the file and no regex errors,
 *   errors:    [{ from, to, line, message, hint? }]   (at most one syntax
 *              error, as maildrop stops at the first, plus regex errors),
 *   warnings:  [{ from, to, line, message }],
 *   maildrop:  the lines maildrop would print to stderr for the syntax error
 *              (for tests), with "FILE" as the file name,
 *   tokens, trivia: for highlighting,
 * }
 *
 * opts.gdbm: whether maildrop was built with GDBM/DB support (default true).
 */
export function check(text, opts = {}) {
	const lexer = new Lexer(text);
	const parser = new Parser(lexer, { gdbm: opts.gdbm ?? true });
	const errors = [];
	const warnings = parser.warnings;
	const maildrop = [];

	try {
		parser.parseRecipe();
	} catch (e) {
		if (!(e instanceof SyntaxError_)) throw e;
		for (const m of lexer.messages) maildrop.push(m.message);
		maildrop.push(`FILE(${lexer.linenum}): ${e.message}`);

		// Point at the lexer's complaint if there is one (an unterminated
		// string), else at the token the parser choked on.
		const lexMsg = lexer.messages[0];
		const at = lexMsg ?? parser.cur;
		const err = {
			from: at.from,
			to: Math.max(at.to, at.from),
			message: lexMsg ? "Missing closing ', \", or ` on this line." : e.message,
			maildropLine: lexer.linenum,
		};
		if (!lexMsg && e.hint) err.hint = e.hint;
		if (!lexMsg && parser.cur.type === 'error') err.message = errorTokenMessage(text, parser.cur);
		errors.push(err);
	}

	// Regular expressions and $variables in the part we parsed.
	for (const t of parser.regexps) {
		const { body, flags } = splitRegExp(t.str);
		const { vars, unterminated } = findVariables(body);
		if (unterminated !== null) {
			warnings.push({ from: t.from + 1 + unterminated, to: t.from + 3 + unterminated,
				message: 'Terminating } is missing: maildrop will treat this as a literal $.' });
		}
		const unknown = unknownFlags(flags);
		if (unknown.length) {
			const fpos = t.from + t.str.lastIndexOf(':');
			warnings.push({ from: fpos, to: t.to,
				message: `Unknown pattern flag${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}: maildrop ignores ${unknown.length > 1 ? 'them' : 'it'}. Valid flags are h, H, b, w and D.` });
		}
		if (vars.length === 0) {
			const bad = checkPcre(body);
			if (bad) {
				const at = t.from + 1 + Math.min(bad.offset, body.length);
				errors.push({ from: at, to: Math.min(at + 1, t.to), message: `Invalid pattern: ${bad.message}.` });
			}
		}
	}
	for (const d of errors) d.line = lineOf(text, d.from);
	for (const d of warnings) d.line = lineOf(text, d.from);
	errors.sort((a, b) => a.from - b.from);
	warnings.sort((a, b) => a.from - b.from);

	return { ok: errors.length === 0, errors, warnings, maildrop };
}

/**
 * Tokenizes the whole file for highlighting, carrying on past errors.
 * Returns [{ from, to, category }] sorted by position, where category is
 * one of keyword, function, operator, bracket, string, word, command,
 * regexp, variable, comment, invalid.
 */
export function highlight(text) {
	const spans = [];
	let lexer = new Lexer(text);
	let base = 0;
	for (;;) {
		const t = lexer.token();
		if (t.type === 'eof') break;
		if (t.type === 'error' && lexer.pos === t.from) lexer.pos++; // Make progress.
		const cat = tokenCategory(t);
		if (cat && t.to > t.from) {
			spans.push({ from: base + t.from, to: base + t.to, category: cat });
			if (t.type === 'qstring' || t.type === 'regexpr') {
				// $VAR inside the token's source text.
				const src = text.slice(base + t.from, base + t.to);
				const inner = t.type === 'regexpr' ? splitRegExp(src).body : src;
				const off = t.type === 'regexpr' ? 1 : 0;
				for (const v of findVariables(inner).vars) {
					spans.push({ from: base + t.from + off + v.from, to: base + t.from + off + v.to, category: 'variable' });
				}
			}
		}
		if (t.type === 'error' && lexer.messages.length) {
			// Unterminated string: carry on from the next line.
			const nl = text.indexOf('\n', base + lexer.pos);
			if (nl < 0) break;
			for (const tr of lexer.trivia) spans.push({ from: base + tr.from, to: base + tr.to, category: tr.type });
			base = nl + 1;
			lexer = new Lexer(text.slice(base));
			continue;
		}
	}
	for (const tr of lexer.trivia) {
		spans.push({ from: base + tr.from, to: base + tr.to, category: tr.type });
	}
	spans.sort((a, b) => a.from - b.from || b.to - a.to);
	return spans;
}
