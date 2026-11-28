<?php

/**
 * maildrop filter file syntax checker.
 *
 * PHP port of js/maildrop-syntax.js, which is itself a line-by-line port of
 * the lexer (lexer.C) and parser (recipeparse.C) of maildrop 3.2.1. It
 * accepts and rejects exactly the same files as maildrop, with the same
 * messages and line numbers. Keep it in step with the JS version: both are
 * tested against tests/corpus.json (tests/run-php-tests.php).
 *
 * Unlike the JS version, /pattern/ regular expressions are checked by
 * compiling them with PCRE2 (PHP's preg functions use it, as maildrop does),
 * so every pattern error maildrop would hit at delivery time is caught.
 *
 * Works on bytes, as maildrop does. Requires PHP 7.3+.
 */
class MaildropSyntax
{
	/**
	 * Checks a filter file.
	 *
	 * @param string $text Filter file contents
	 * @param bool   $gdbm Whether maildrop has GDBM/DB support
	 *
	 * @return array [
	 *   'ok'       => bool,
	 *   'errors'   => [['offset' => int, 'line' => int, 'message' => string, 'hint' => ?string], ...],
	 *   'warnings' => [['offset' => int, 'line' => int, 'message' => string], ...],
	 *   'maildrop' => [string, ...]  // what maildrop would print, file name "FILE"
	 * ]
	 */
	public static function check($text, $gdbm = true)
	{
		$lexer = new MaildropSyntaxLexer($text);
		$parser = new MaildropSyntaxParser($lexer, $gdbm);
		$errors = [];
		$maildrop = [];

		try {
			$parser->parseRecipe();
		} catch (MaildropSyntaxError $e) {
			foreach ($lexer->messages as $m) {
				$maildrop[] = $m['message'];
			}
			$maildrop[] = 'FILE(' . $lexer->linenum . '): ' . $e->getMessage();

			if ($lexer->messages) {
				$errors[] = [
					'offset'  => $lexer->messages[0]['from'],
					'message' => "Missing closing ', \", or ` on this line.",
					'hint'    => null,
				];
			} else {
				$cur = $parser->cur;
				$errors[] = [
					'offset'  => $cur['from'],
					'message' => $cur['type'] === 'error'
						? self::errorTokenMessage($text, $cur)
						: $e->getMessage(),
					'hint'    => $cur['type'] === 'error' ? null : $e->hint,
				];
			}
		}

		$warnings = $parser->warnings;

		foreach ($parser->regexps as $t) {
			list($body, $flags) = self::splitRegExp($t['str']);
			list($vars, $unterminated) = self::findVariables($body);
			if ($unterminated !== null) {
				$warnings[] = [
					'offset'  => $t['from'] + 1 + $unterminated,
					'message' => 'Terminating } is missing: maildrop will treat this as a literal $.',
				];
			}
			$unknown = self::unknownFlags($flags);
			if ($unknown) {
				$n = count($unknown);
				$warnings[] = [
					'offset'  => $t['from'] + strrpos($t['str'], ':'),
					'message' => 'Unknown pattern flag' . ($n > 1 ? 's' : '') . ' ' . implode(', ', $unknown)
						. ': maildrop ignores ' . ($n > 1 ? 'them' : 'it') . '. Valid flags are h, H, b, w and D.',
				];
			}
			if (!$vars) {
				$bad = self::checkPcre($body, strpos($flags, 'D') !== false);
				if ($bad !== null) {
					$errors[] = [
						'offset'  => $t['from'] + 1 + min($bad['offset'], strlen($body)),
						'message' => 'Invalid pattern: ' . $bad['message'] . '.',
						'hint'    => null,
					];
				}
			}
		}

		foreach ($errors as &$d) {
			$d['line'] = self::lineOf($text, $d['offset']);
		}
		unset($d);
		foreach ($warnings as &$d) {
			$d['line'] = self::lineOf($text, $d['offset']);
		}
		unset($d);
		$byOffset = function ($a, $b) {
			return $a['offset'] - $b['offset'];
		};
		usort($errors, $byOffset);
		usort($warnings, $byOffset);

		return [
			'ok'       => !$errors,
			'errors'   => $errors,
			'warnings' => $warnings,
			'maildrop' => $maildrop,
		];
	}

	private static function errorTokenMessage($text, $t)
	{
		$c = substr($text, $t['from'], 1);
		if ($c === '/') {
			return 'Missing closing / for this pattern. Patterns cannot span lines.';
		}
		if ($c === '\\') {
			return 'Outside a string, \\ must be followed by a space or the end of the line (a line continuation).';
		}
		return 'Unexpected character ' . json_encode(self::charAt($text, $t['from']), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE)
			. '. Put text containing it in quotes.';
	}

	// The whole UTF-8 character starting at $offset (for messages).
	private static function charAt($text, $offset)
	{
		if (preg_match('/./us', $text, $m, 0, $offset)) {
			return $m[0];
		}
		return substr($text, $offset, 1);
	}

	private static function lineOf($text, $offset)
	{
		$length = min($offset, strlen($text));
		// PHP 7 warns on a zero length.
		return $length > 0 ? 1 + substr_count($text, "\n", 0, $length) : 1;
	}

	/** Splits "/body/:flags" the way RecipeNode::ParseRegExp does. */
	public static function splitRegExp($str)
	{
		$s = substr($str, 1);
		$l = strlen($s);
		$flags = '';
		for ($i = 0; $i < $l; $i++) {
			if ($s[$i] === '/') {
				if ($i + 1 < $l && $s[$i + 1] === ':') {
					$flags = (string) substr($s, $i + 2);
				}
				break;
			}
			if ($s[$i] === '\\' && $i + 1 < $l) {
				$i++;
			}
		}
		return [(string) substr($s, 0, $i), $flags];
	}

	/**
	 * Finds $VAR / ${VAR} expansions (RecipeNode::dollarexpand).
	 *
	 * @return array [vars, offset of first unterminated ${ or null]
	 */
	public static function findVariables($s)
	{
		$vars = [];
		$unterminated = null;
		$l = strlen($s);
		for ($i = 0; $i < $l; $i++) {
			if ($s[$i] === '\\' && $i + 1 < $l) {
				$i++;
				continue;
			}
			if ($s[$i] !== '$' || $i + 1 >= $l) {
				continue;
			}
			if ($s[$i + 1] === '{') {
				$j = $i + 2;
				while ($j < $l && $s[$j] !== '}' && !MaildropSyntaxLexer::isspace(ord($s[$j]))) {
					$j++;
				}
				if ($j >= $l || $s[$j] !== '}') {
					if ($unterminated === null) {
						$unterminated = $i;
					}
					continue;
				}
				$vars[] = ['from' => $i, 'to' => $j + 1];
				$i = $j;
			} elseif (MaildropSyntaxLexer::isalnum(ord($s[$i + 1])) || $s[$i + 1] === '_') {
				$j = $i + 1;
				while ($j < $l && (MaildropSyntaxLexer::isalnum(ord($s[$j])) || $s[$j] === '_')) {
					$j++;
				}
				$vars[] = ['from' => $i, 'to' => $j];
				$i = $j - 1;
			}
		}
		return [$vars, $unterminated];
	}

	/** Flag letters maildrop ignores (see Search::init). */
	public static function unknownFlags($flags)
	{
		$unknown = [];
		$l = strlen($flags);
		for ($i = 0; $i < $l; $i++) {
			$ch = $flags[$i];
			if (ctype_digit($ch) || $ch === '.' || $ch === '-' || $ch === '+') {
				break;
			}
			if ($ch === ',') {
				continue;
			}
			if (strpos('hHbwD', $ch) === false && !in_array($ch, $unknown, true)) {
				$unknown[] = $ch;
			}
		}
		return $unknown;
	}

	/**
	 * Compiles a pattern body with PCRE2 using maildrop's options
	 * (PCRE2_UTF, plus PCRE2_CASELESS unless the D flag is given).
	 *
	 * @return array|null ['offset' => int, 'message' => string] on error
	 */
	public static function checkPcre($body, $caseSensitive)
	{
		// The delimiter must not occur in the body. \x01 practically never
		// does; if it does, skip the check rather than guess.
		if (strpos($body, "\x01") !== false) {
			return null;
		}
		$error = null;
		set_error_handler(function ($no, $str) use (&$error) {
			$error = $str;
			return true;
		});
		try {
			$ok = preg_match("\x01" . $body . "\x01u" . ($caseSensitive ? '' : 'i'), '');
		} finally {
			restore_error_handler();
		}
		if ($ok !== false) {
			return null;
		}
		// "preg_match(): Compilation failed: missing closing parenthesis at offset 4"
		if ($error !== null) {
			$message = $error;
		} else {
			$message = function_exists('preg_last_error_msg') ? preg_last_error_msg() : 'error ' . preg_last_error();
		}
		$offset = 0;
		if (preg_match('/Compilation failed: (.*) at offset (\d+)$/', $message, $m)) {
			$message = $m[1];
			$offset = (int) $m[2];
		} elseif (preg_match('/Compilation failed: (.*)$/', $message, $m)) {
			$message = $m[1];
		}
		return ['offset' => $offset, 'message' => $message];
	}
}

/** A syntax error, with maildrop's message and our optional hint. */
class MaildropSyntaxError extends Exception
{
	public $hint;

	public function __construct($message, $hint = null)
	{
		parent::__construct($message);
		$this->hint = $hint;
	}
}

/** Port of maildrop's Lexer (lexer.C). Tokens are arrays: type, str, from, to. */
class MaildropSyntaxLexer
{
	const MISSING_QUOTE = "maildrop: Missing ', \", or `.";

	// Words the lexer turns into keyword tokens.
	private static $keywords = [
		'lt' => 'slt', 'le' => 'sle', 'gt' => 'sgt', 'ge' => 'sge', 'eq' => 'seq', 'ne' => 'sne',
		'to' => 'tokento', 'cc' => 'tokencc', 'length' => 'length', 'substr' => 'substr',
		'if' => 'tokenif', 'elsif' => 'tokenelsif', 'else' => 'tokenelse',
		'while' => 'tokenwhile', 'exception' => 'exception', 'echo' => 'echo',
		'xfilter' => 'tokenxfilter', 'system' => 'tokensystem', 'dotlock' => 'dotlock',
		'flock' => 'flock', 'logfile' => 'logfile', 'log' => 'log', 'include' => 'include',
		'exit' => 'exit', 'foreach' => 'foreach', 'getaddr' => 'getaddr', 'lookup' => 'lookup',
		'escape' => 'escape', 'tolower' => 'to_lower', 'toupper' => 'to_upper',
		'hasaddr' => 'hasaddr', 'gdbmopen' => 'gdbmopen', 'gdbmclose' => 'gdbmclose',
		'gdbmfetch' => 'gdbmfetch', 'gdbmstore' => 'gdbmstore', 'time' => 'timetoken',
		'import' => 'importtoken', '-' => 'minus', 'unset' => 'unset',
	];

	public $s;
	public $len;
	public $pos = 0;
	public $linenum = 1;
	public $lasttokentype = 'semicolon';
	public $closed = false;
	public $messages = [];

	public function __construct($text)
	{
		$this->s = $text;
		$this->len = strlen($text);
	}

	public static function isspace($c)
	{
		return $c === 32 || ($c >= 9 && $c <= 13);
	}

	public static function isalnum($c)
	{
		return ($c >= 48 && $c <= 57) || ($c >= 65 && $c <= 90) || ($c >= 97 && $c <= 122);
	}

	private static function isUnq($c)
	{
		return $c >= 0 && (self::isalnum($c) || $c === 95 || $c === 45 || $c === 64 || $c === 46
			|| $c === 58 || $c === 47 || $c === 36 || $c === 123 || $c === 125);
	}

	private static function isLeadUnq($c)
	{
		return self::isUnq($c) && $c !== 123 && $c !== 125;
	}

	private function cur()
	{
		return $this->pos < $this->len ? ord($this->s[$this->pos]) : -1;
	}

	private function next()
	{
		if ($this->pos >= $this->len) {
			return -1;
		}
		$c = ord($this->s[$this->pos++]);
		if ($c === 10) {
			++$this->linenum;
		}
		return $c;
	}

	public function token()
	{
		if ($this->closed) {
			$t = ['type' => 'eof', 'str' => '', 'from' => $this->len, 'to' => $this->len];
		} else {
			$t = $this->token2();
			if ($t['type'] === 'eof') {
				$this->closed = true;
			}
		}
		$this->lasttokentype = $t['type'];
		return $t;
	}

	private function token2()
	{
		$t = ['type' => 'error', 'str' => '', 'from' => $this->pos, 'to' => $this->pos];

		// Eat whitespace & comments.
		for (;;) {
			while (($c = $this->cur()) >= 0 && self::isspace($c)) {
				$at = $this->pos;
				$this->next();
				if ($c === 10 || $c === 13) { // Treat as semicolon
					$t['type'] = 'semicolon';
					$t['from'] = $at;
					$t['to'] = $at + 1;
					return $t;
				}
			}
			if ($c === 92) { // Continued line?
				$at = $this->pos;
				$this->next();
				$c = $this->cur();
				if ($c < 0 || !self::isspace($c)) {
					$t['from'] = $at;
					$t['to'] = $this->pos;
					return $t; // Error
				}
				while ($c >= 0 && $c !== 10) {
					$this->next();
					$c = $this->cur();
				}
				if ($c === 10) {
					$this->next();
				}
				continue;
			}

			if ($c !== 35) {
				break;
			}
			while (($c = $this->next()) >= 0 && $c !== 10) {
			}
			if ($c === 10) {
				$t['type'] = 'semicolon';
				$t['from'] = $this->pos - 1;
				$t['to'] = $this->pos;
				return $t;
			}
		}

		if ($c < 0) {
			$t['type'] = $this->lasttokentype === 'semicolon' ? 'eof' : 'semicolon';
			$t['from'] = $t['to'] = $this->pos;
			return $t;
		}

		$t['from'] = $this->pos;
		$pattern = '';

		// String, quoted by ", ', or `

		if ($c === 39 || $c === 34 || $c === 96) {
			$ttype = $c === 39 ? 'sqstring' : ($c === 96 ? 'btstring' : 'qstring');
			$quote = $c;
			$this->next();

			while (($q = $this->cur()) !== $quote) {
				if ($q < 0 || $q === 10 || $q === 13) {
					return $this->missquote($t);
				}

				if ($q !== 92) {
					$this->next();
					$pattern .= chr($q);
					continue;
				}
				$this->next();

				$qq = $this->cur();
				if ($qq < 0) {
					return $this->missquote($t);
				}
				if (!self::isspace($qq) && $qq !== 13 && $qq !== 10) {
					if ($qq !== $quote && $qq !== 92) {
						$pattern .= '\\';
					}
					$pattern .= chr($qq);
					$this->next();
					continue;
				}

				$l = strlen($pattern);
				$pattern .= '\\';

				while (($q = $this->cur()) >= 0 && self::isspace($q) && $q !== 13 && $q !== 10) {
					$pattern .= chr($q);
					$this->next();
				}
				if ($q < 0) {
					return $this->missquote($t);
				}

				if ($q !== 35 && $q !== 13 && $q !== 10) {
					continue;
				}
				$pattern = (string) substr($pattern, 0, $l); // Discard padding
				while ($q !== 10) {
					if ($q < 0) {
						return $this->missquote($t);
					}
					$this->next();
					$q = $this->cur();
				}
				$this->next();
				while (($q = $this->cur()) >= 0 && self::isspace($q)) {
					$this->next();
				}
				if ($q < 0) {
					return $this->missquote($t);
				}
			}
			$this->next();
			$t['type'] = $ttype;
			$t['str'] = $pattern;
			$t['to'] = $this->pos;
			return $t;
		}

		// A pattern - "/", then arbitrary text, terminated by "/"

		if ($c === 47 && $this->lasttokentype !== 'equals'
			&& $this->lasttokentype !== 'tokento' && $this->lasttokentype !== 'tokencc') {
			$pattern .= '/';
			$this->next();
			$c = $this->cur();
			if ($c === 13 || $c === 10 || $c < 0 || self::isspace($c)) {
				$t['type'] = 'divi';
				$t['to'] = $this->pos;
				return $t;
			}

			while (($c = $this->cur()) !== 47) {
				if ($c < 0 || $c === 13 || $c === 10) {
					$t['to'] = $this->pos;
					return $t; // Error token
				}
				if ($c === 92) {
					$pattern .= '\\';
					$this->next();
					$c = $this->cur();
					if ($c < 0 || $c === 13 || $c === 10) {
						$t['to'] = $this->pos;
						return $t;
					}
				}
				$pattern .= chr($c);
				$this->next();
			}
			$pattern .= '/';
			$this->next();
			if (($c = $this->cur()) === 58) {
				$pattern .= ':';
				$this->next();
				while (($c = $this->cur()) >= 0 && (self::isalnum($c)
					|| $c === 45 || $c === 43 || $c === 46 || $c === 44)) {
					$pattern .= chr($c);
					$this->next();
				}
			}
			$t['type'] = 'regexpr';
			$t['str'] = $pattern;
			$t['to'] = $this->pos;
			return $t;
		}

		// Letters, digits, -, ., :, /, can be in an unquoted string

		if (self::isLeadUnq($c)) {
			do {
				$this->next();
				$pattern .= chr($c);
				$c = $this->cur();
			} while (self::isUnq($c));
			$t['to'] = $this->pos;

			while ($c >= 0 && self::isspace($c) && $c !== 13 && $c !== 10) {
				$this->next();
				$c = $this->cur();
			}
			if (isset(self::$keywords[$pattern])) {
				$t['type'] = self::$keywords[$pattern];
			} else {
				$t['type'] = 'qstring';
				$t['str'] = $pattern;
			}
			return $t;
		}

		$this->next();
		$n = $this->cur();
		switch ($c) {
		case 38: // &
			$t['type'] = $this->second($n, 38, 'land', 'band');
			break;
		case 124: // |
			$t['type'] = $this->second($n, 124, 'lor', 'bor');
			break;
		case 123:
			$t['type'] = 'lbrace';
			break;
		case 125:
			$t['type'] = 'rbrace';
			break;
		case 40:
			$t['type'] = 'lparen';
			break;
		case 41:
			$t['type'] = 'rparen';
			break;
		case 59:
			$t['type'] = 'semicolon';
			break;
		case 43:
			$t['type'] = 'plus';
			break;
		case 42:
			$t['type'] = 'mult';
			break;
		case 126:
			$t['type'] = 'bitwisenot';
			break;
		case 60: // <
			$t['type'] = $this->second($n, 61, 'le', 'lt');
			break;
		case 62: // >
			$t['type'] = $this->second($n, 61, 'ge', 'gt');
			break;
		case 61: // =
			if ($n === 126) {
				$this->next();
				$t['type'] = 'strregexp';
			} elseif ($n !== 61) {
				$t['type'] = 'equals';
			} else {
				$this->next();
				$t['type'] = 'eq';
			}
			break;
		case 33: // !
			$t['type'] = $this->second($n, 61, 'ne', 'logicalnot');
			break;
		case 44:
			$t['type'] = 'comma';
			break;
		default:
			// Let the parser throw an error.
			break;
		}
		$t['to'] = $this->pos;
		return $t;
	}

	// For two-character operators: consume $n if it is $want.
	private function second($n, $want, $yes, $no)
	{
		if ($n === $want) {
			$this->next();
			return $yes;
		}
		return $no;
	}

	private function missquote($t)
	{
		$this->messages[] = ['message' => self::MISSING_QUOTE, 'from' => $t['from']];
		$t['to'] = $this->pos;
		return $t;
	}
}

/** Port of maildrop's recursive-descent parser (recipeparse.C). */
class MaildropSyntaxParser
{
	private static $names = [
		'tokenif' => 'if', 'tokenelse' => 'else', 'tokenwhile' => 'while',
		'foreach' => 'foreach', 'dotlock' => 'dotlock', 'flock' => 'flock',
	];

	private $lex;
	private $gdbm;
	private $expectBraceAfter = null;
	public $cur;
	public $warnings = [];
	public $regexps = [];

	public function __construct(MaildropSyntaxLexer $lex, $gdbm)
	{
		$this->lex = $lex;
		$this->gdbm = $gdbm;
	}

	private function advance()
	{
		$this->cur = $this->lex->token();
		if ($this->cur['type'] === 'regexpr') {
			$this->regexps[] = $this->cur;
		}
	}

	private function is($type)
	{
		return $this->cur['type'] === $type;
	}

	private function fail($message)
	{
		throw new MaildropSyntaxError($message, $this->hintFor($message));
	}

	private function hintFor($message)
	{
		$t = $this->cur['type'];
		if ($message === 'Syntax error after )' && $t === 'lbrace') {
			return 'Put the { on its own line, after the line with the closing ).';
		}
		if ($message === 'Syntax error after }' && ($t === 'tokenelse' || $t === 'tokenelsif')) {
			return 'Put else/elsif on the line after the }, not on the same line.';
		}
		if ($message === 'Syntax error after else' && $t === 'lbrace') {
			return 'Put the { on its own line, after else.';
		}
		if ($message === 'Syntax error.' && ($t === 'tokenelse' || $t === 'tokenelsif')) {
			return 'else/elsif must be on the line straight after the } that closes the if block, with no blank or comment lines in between.';
		}
		if ($message === 'Syntax error.' && $t === 'semicolon' && $this->expectBraceAfter !== null) {
			return 'The { must be on the same line as ' . $this->expectBraceAfter . '.';
		}
		return null;
	}

	public function parseRecipe()
	{
		$this->advance();
		$this->parseStatementList();
		if (!$this->is('eof')) {
			$this->fail('Syntax error.');
		}
	}

	private function parseStatementList()
	{
		while (($type = $this->cur['type']) !== 'rbrace' && $type !== 'eof') {
			if ($type === 'semicolon') {
				$this->advance();
				continue;
			}
			$this->parseStatement();
		}
	}

	private function parseSubStatement($owner)
	{
		if ($this->is('semicolon')) {
			$name = !empty($owner['elsif']) ? 'elsif' : self::$names[$owner['type']];
			$at = $this->cur['from'];
			$crlf = $at > 0 && $this->lex->s[$at] === "\n" && $this->lex->s[$at - 1] === "\r";
			$this->warnings[] = [
				'offset'  => $owner['from'],
				'message' => $crlf
					? "This $name has an empty body because the file has Windows (CRLF) line endings, which maildrop reads as two line breaks. Convert the file to Unix (LF) line endings."
					: "This $name has an empty body: maildrop ends it at the blank or comment line that follows, so the next statement always runs. Remove the blank line.",
			];
			$this->advance();
			return;
		}
		$this->parseStatement();
	}

	private function parseStatement()
	{
		$start = $this->cur;

		switch ($this->cur['type']) {
		case 'tokenif':
			$this->advance();
			if (!$this->is('lparen')) {
				$this->fail('Syntax error after if');
			}
			$this->advance();
			$this->parseExpr();
			if (!$this->is('rparen')) {
				$this->fail('Missing )');
			}
			$this->advance();
			if (!$this->is('semicolon')) {
				$this->fail('Syntax error after )');
			}
			$this->advance();
			$this->parseSubStatement($start);
			if ($this->is('tokenelse')) {
				$else = $this->cur;
				$this->advance();
				if (!$this->is('semicolon')) {
					$this->fail('Syntax error after else');
				}
				$this->advance();
				$this->parseSubStatement($else);
			} elseif ($this->is('tokenelsif')) {
				$this->cur['type'] = 'tokenif';
				$this->cur['elsif'] = true;
				$this->parseStatement();
			}
			return;
		case 'tokenwhile':
			$this->advance();
			if (!$this->is('lparen')) {
				$this->fail('Syntax error after while');
			}
			$this->advance();
			$this->parseExpr();
			if (!$this->is('rparen')) {
				$this->fail('Missing )');
			}
			$this->advance();
			if (!$this->is('semicolon')) {
				$this->fail('Syntax error after else'); // sic
			}
			$this->advance();
			$this->parseSubStatement($start);
			return;
		case 'lbrace':
			$this->advance();
			$this->parseStatementList();
			if (!$this->is('rbrace')) {
				$this->fail('Missing }');
			}
			$this->advance();
			if (!$this->is('semicolon')) {
				$this->fail('Syntax error after }');
			}
			$this->advance();
			return;
		case 'exception':
			$this->advance();
			$this->expectBraceAfter = 'exception';
			if (!$this->is('lbrace')) {
				$this->fail('Syntax error.');
			}
			$this->expectBraceAfter = null;
			$this->parseStatement();
			return;
		case 'dotlock':
		case 'flock':
			$this->advance();
			$this->parseExpr();
			$this->expectBraceAfter = self::$names[$start['type']];
			if (!$this->is('lbrace')) {
				$this->fail('Syntax error.');
			}
			$this->expectBraceAfter = null;
			$this->parseStatement();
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
			$this->advance();
			$this->parseExpr();
			if (!$this->is('semicolon')) {
				$this->fail('Syntax error.');
			}
			$this->advance();
			return;
		case 'exit':
			$this->advance();
			if (!$this->is('semicolon')) {
				$this->fail('Syntax error.');
			}
			$this->advance();
			return;
		case 'foreach':
			$this->advance();
			$node = $this->parseExpr();
			if ($node !== 'strregexp' && $node !== 'regexpr') {
				$this->fail('Syntax error.');
			}
			if (!$this->is('semicolon')) {
				$this->fail('Syntax error.');
			}
			$this->advance();
			$this->parseSubStatement($start);
			return;
		}
		$this->parseExpr();
		if (!$this->is('semicolon')) {
			$this->fail('Syntax error.');
		}
		$this->advance();
	}

	// Parse functions return the node type maildrop would build where callers
	// need it ('qstring', 'regexpr', 'strregexp'); 'expr' otherwise.

	private function parseExpr()
	{
		return $this->parseAssign();
	}

	private function parseAssign()
	{
		$n = $this->parseLogicalOr();
		while ($this->is('equals')) {
			$this->advance();
			if ($n !== 'qstring') {
				$this->fail('Syntax error before =');
			}
			$this->parseLogicalOr();
			$n = 'expr';
		}
		return $n;
	}

	private function parseLogicalOr()
	{
		$n = $this->parseLogicalAnd();
		while ($this->is('lor')) {
			$this->advance();
			$this->parseLogicalAnd();
			$n = 'expr';
		}
		return $n;
	}

	private function parseLogicalAnd()
	{
		$n = $this->parseComparison();
		while ($this->is('land')) {
			$this->advance();
			$this->parseComparison();
			$n = 'expr';
		}
		return $n;
	}

	private function parseComparison()
	{
		$n = $this->parseBitwiseOr();
		switch ($this->cur['type']) {
		case 'lt': case 'le': case 'gt': case 'ge': case 'eq': case 'ne':
		case 'slt': case 'sle': case 'sgt': case 'sge': case 'seq': case 'sne':
			break;
		default:
			return $n;
		}
		$this->advance();
		$this->parseBitwiseOr();
		return 'expr';
	}

	private function parseBitwiseOr()
	{
		$n = $this->parseBitwiseAnd();
		while ($this->is('bor')) {
			$this->advance();
			$this->parseBitwiseAnd();
			$n = 'expr';
		}
		return $n;
	}

	private function parseBitwiseAnd()
	{
		$n = $this->parseAddSub();
		while ($this->is('band')) {
			$this->advance();
			$this->parseAddSub();
			$n = 'expr';
		}
		return $n;
	}

	private function parseAddSub()
	{
		$n = $this->parseMultDiv();
		while ($this->is('plus') || $this->is('minus')) {
			$this->advance();
			$this->parseMultDiv();
			$n = 'expr';
		}
		return $n;
	}

	private function parseMultDiv()
	{
		$n = $this->parseStrRegExp();
		while ($this->is('mult') || $this->is('divi')) {
			$this->advance();
			$this->parseElement(); // sic: not parseStrRegExp
			$n = 'expr';
		}
		return $n;
	}

	private function parseStrRegExp()
	{
		$n = $this->parseElement();
		while ($this->is('strregexp')) {
			$this->advance();
			if (!$this->is('regexpr')) {
				$this->fail('Syntax error after =~');
			}
			$this->parseElement();
			$n = 'strregexp';
		}
		return $n;
	}

	private function parseArgs($open, $minArgs, $maxArgs)
	{
		if (!$this->is('lparen')) {
			$this->fail($open);
		}
		$this->advance();
		$this->parseExpr();
		for ($i = 1; $i < $maxArgs; $i++) {
			if ($i < $minArgs) {
				if (!$this->is('comma')) {
					$this->fail($minArgs === 2 && $open === 'Missing (.' ? 'Missing ,.' : 'Missing ,');
				}
			} elseif (!$this->is('comma')) {
				break;
			}
			$this->advance();
			$this->parseExpr();
		}
		if (!$this->is('rparen')) {
			$this->fail('Missing )');
		}
		$this->advance();
	}

	private function parseElement()
	{
		switch ($this->cur['type']) {
		case 'length':
		case 'getaddr':
		case 'escape':
		case 'logicalnot':
		case 'bitwisenot':
		case 'to_lower':
		case 'to_upper':
		case 'hasaddr':
			$this->advance();
			$this->parseElement();
			return 'expr';
		case 'substr':
		case 'lookup':
			$this->advance();
			$this->parseArgs('Missing (', 2, 3);
			return 'expr';
		case 'regexpr':
			$this->advance();
			return 'regexpr';
		case 'lparen':
			$this->advance();
			$n = $this->parseExpr();
			if (!$this->is('rparen')) {
				$this->fail('Missing )');
			}
			$this->advance();
			return $n;
		case 'gdbmopen':
		case 'gdbmclose':
		case 'gdbmfetch':
		case 'gdbmstore':
			if (!$this->gdbm) {
				$this->fail('GDBM/DB support is not available.');
			}
			$type = $this->cur['type'];
			$this->advance();
			if ($type === 'gdbmopen') {
				$this->parseArgs('Missing (.', 1, 2);
			} elseif ($type === 'gdbmfetch') {
				$this->parseArgs('Missing (.', 1, 3);
			} elseif ($type === 'gdbmstore') {
				$this->parseArgs('Missing (.', 2, 2);
			}
			return 'expr';
		case 'timetoken':
			$this->advance();
			return 'expr';
		}
		return $this->parseString();
	}

	private function parseString()
	{
		$count = 0;
		$type = 'expr';
		for (;;) {
			$t = $this->cur['type'];
			if ($t !== 'qstring' && $t !== 'sqstring' && $t !== 'btstring') {
				$this->fail('Syntax error.');
			}
			$type = $t;
			++$count;
			$this->advance();
			$t = $this->cur['type'];
			if ($t === 'qstring' || $t === 'sqstring' || $t === 'btstring') {
				continue;
			}
			break;
		}
		return $count === 1 ? $type : 'concat';
	}
}
