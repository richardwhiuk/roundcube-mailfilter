// Test cases for the maildrop syntax checker.
//
// tests/oracle/generate.mjs runs each case through maildrop's own parser and
// writes tests/corpus.json with the expected result. The JS and PHP tests
// both check against corpus.json.
//
// `hint` and `warn` are expectations about our additions (not checked
// against maildrop): a substring of the error's hint, or of a warning.

export default [
	// --- Basics -----------------------------------------------------------
	{ name: 'empty file', text: '' },
	{ name: 'only newlines', text: '\n\n\n' },
	{ name: 'only comments', text: '# one\n#two\n   # three' },
	{ name: 'comment without trailing newline', text: 'exit # bye' },
	{ name: 'exit', text: 'exit\n' },
	{ name: 'exit without newline', text: 'exit' },
	{ name: 'exit with argument', text: 'exit 1\n' },
	{ name: 'semicolons', text: 'exit;exit;;\n' },
	{ name: 'CRLF line endings', text: 'if (/^From: a/)\r\n{\r\n  to "Maildir"\r\n}\r\n', warn: 'CRLF' },
	{ name: 'CR only', text: 'exit\rexit\r' },
	{ name: 'tabs and vertical whitespace', text: '\tto\t"x"\v\f\n' },

	// --- Delivery ---------------------------------------------------------
	{ name: 'to quoted', text: 'to "Maildir/.Junk"\n' },
	{ name: 'to unquoted', text: 'to Maildir/.Junk\n' },
	{ name: 'to absolute path', text: 'to /var/mail/user\n' },
	{ name: 'to forward', text: 'to "!someone@example.com"\n' },
	{ name: 'to pipe', text: 'to "| /usr/bin/procmail"\n' },
	{ name: 'to variable', text: 'to $DEFAULT\n' },
	{ name: 'to braced variable', text: 'to ${HOME}/Maildir\n' },
	{ name: 'to with nothing', text: 'to\n' },
	{ name: 'cc', text: 'cc "Maildir/.Copy"\n' },
	{ name: 'cc slash path', text: 'cc /tmp/x\n' },
	{ name: 'to concatenation', text: 'to "Maildir/" \'.Junk\'\n' },
	{ name: 'to then brace', text: 'to "x" {\n' },

	// --- if / else / elsif --------------------------------------------------
	{ name: 'if block', text: 'if (/^From: a/)\n{\n  to "x"\n}\n' },
	{ name: 'if one statement', text: 'if (/^From: a/)\n  to "x"\n' },
	{ name: 'if no space', text: 'if(/^From: a/)\n{\n  exit\n}\n' },
	{ name: 'if brace same line', text: 'if (/a/) {\n  exit\n}\n', hint: 'own line' },
	{ name: 'if statement same line', text: 'if (/a/) exit\n' },
	{ name: 'if missing paren', text: 'if /a/\n{\n}\n' },
	{ name: 'if missing close paren', text: 'if (/a/\n{\n}\n' },
	{ name: 'if extra close paren', text: 'if (/a/))\n{\n}\n' },
	{ name: 'if empty body (blank line)', text: 'if (/a/)\n\n{\n  exit\n}\n', warn: 'empty body' },
	{ name: 'if empty body (comment)', text: 'if (/a/)\n# note\n{\n  exit\n}\n', warn: 'empty body' },
	{ name: 'if else', text: 'if (/a/)\n{\n  exit\n}\nelse\n{\n  to "x"\n}\n' },
	{ name: 'if else one-liners', text: 'if (/a/)\n  exit\nelse\n  to "x"\n' },
	{ name: 'else after blank line', text: 'if (/a/)\n{\n  exit\n}\n\nelse\n{\n}\n', hint: 'straight after' },
	{ name: 'else after comment', text: 'if (/a/)\n{\n  exit\n}\n# hmm\nelse\n{\n}\n', hint: 'straight after' },
	{ name: '} else { same line', text: 'if (/a/)\n{\n  exit\n}\nelse {\n}\n', hint: 'own line' },
	{ name: '} else on one line', text: 'if (/a/)\n{\n  exit\n} else\n{\n}\n', hint: 'line after' },
	{ name: '}; else', text: 'if (/a/)\n{\n  exit\n}; else\n{\n}\n' },
	{ name: 'elsif', text: 'if (/a/)\n{\n  exit\n}\nelsif (/b/)\n{\n  to "b"\n}\nelse\n{\n  to "c"\n}\n' },
	{ name: 'elsif chain', text: 'if (/a/)\n  exit\nelsif (/b/)\n  exit\nelsif (/c/)\n  exit\n' },
	{ name: 'elsif brace same line', text: 'if (/a/)\n  exit\nelsif (/b/) {\n}\n', hint: 'own line' },
	{ name: 'else if', text: 'if (/a/)\n  exit\nelse if (/b/)\n  exit\n' },
	{ name: 'lone else', text: 'else\n{\n}\n', hint: 'straight after' },
	{ name: 'lone elsif', text: 'elsif (/a/)\n  exit\n' },
	{ name: 'else empty body', text: 'if (/a/)\n  exit\nelse\n\n  to "x"\n', warn: 'empty body' },
	{ name: 'nested if', text: 'if (/a/)\n{\n  if (/b/)\n  {\n    exit\n  }\n}\n' },
	{ name: 'if at EOF', text: 'if (/a/)' },
	{ name: 'if body at EOF', text: 'if (/a/)\n' },

	// --- Blocks -------------------------------------------------------------
	{ name: 'bare block', text: '{\n  exit\n}\n' },
	{ name: 'block same line', text: '{ exit }\n' },
	{ name: 'block on one line with semicolons', text: '{ exit; }\n' },
	{ name: 'unclosed block', text: '{\n  exit\n' },
	{ name: 'stray close brace', text: 'exit\n}\n' },
	{ name: 'close brace then text', text: '{\n}x\n' },
	{ name: 'brace at EOF', text: '{\n}' },

	// --- while / foreach ------------------------------------------------------
	{ name: 'while', text: 'N=0\nwhile ($N < 3)\n{\n  N=$N + 1\n}\n' },
	{ name: 'while brace same line', text: 'while (1) {\n}\n' },
	{ name: 'while missing paren', text: 'while 1\n{\n}\n' },
	{ name: 'while empty body', text: 'while (0)\n\n{\n}\n', warn: 'empty body' },
	{ name: 'foreach pattern', text: 'foreach /^Received: .*/\n{\n  echo $MATCH\n}\n' },
	{ name: 'foreach strregexp', text: 'foreach (getaddr $H =~ /.+/)\n{\n  echo $MATCH\n}\n' },
	{ name: 'foreach strregexp without parens', text: 'foreach $H =~ /.+/\n{\n}\n' },
	{ name: 'foreach string', text: 'foreach "x"\n{\n}\n' },
	{ name: 'foreach negated', text: 'foreach !/x/\n{\n}\n' },
	{ name: 'foreach empty body', text: 'foreach /x/\n\n{\n}\n', warn: 'empty body' },

	// --- Other statements -----------------------------------------------------
	{ name: 'exception', text: 'exception {\n  to "x"\n}\n' },
	{ name: 'exception brace next line', text: 'exception\n{\n  to "x"\n}\n', hint: 'same line' },
	{ name: 'exception no block', text: 'exception to "x"\n' },
	{ name: 'dotlock', text: 'dotlock "lockfile" {\n  to "x"\n}\n' },
	{ name: 'dotlock brace next line', text: 'dotlock "lockfile"\n{\n}\n', hint: 'same line' },
	{ name: 'flock', text: 'flock "lockfile" {\n  exit\n}\n' },
	{ name: 'echo', text: 'echo "hello $LOGNAME"\n' },
	{ name: 'xfilter', text: 'xfilter "reformail -A \'X-Seen: yes\'"\n' },
	{ name: 'system', text: 'system "true"\n' },
	{ name: 'logfile and log', text: 'logfile "$HOME/.maildrop.log"\nlog "delivered"\n' },
	{ name: 'include', text: 'include "$HOME/.mailfilter.common"\n' },
	{ name: 'import', text: 'import SENDER\n' },
	{ name: 'unset', text: 'unset FOO\n' },
	{ name: 'statement keywords without argument', text: 'echo\n' },

	// --- Assignment -------------------------------------------------------------
	{ name: 'assignment', text: 'FOO=bar\n' },
	{ name: 'assignment spaced', text: 'FOO = "bar baz"\n' },
	{ name: 'assignment of pattern', text: 'SCORE=/^Subject: .*free/:h\n' },
	{ name: 'assignment of slash path', text: 'MAILDIR=/home/u/Maildir\n' },
	{ name: 'assignment to quoted', text: '"FOO"=1\n' },
	{ name: 'assignment to single-quoted', text: "'FOO'=1\n" },
	{ name: 'assignment to concat', text: 'FOO BAR=1\n' },
	{ name: 'chained assignment', text: 'A=B=C\n' },
	{ name: 'assignment from backticks', text: 'NOW=`date +%s`\n' },
	{ name: 'assignment with expression', text: 'N=(1 + 2) * 3\n' },
	{ name: 'assignment no value', text: 'FOO=\n' },
	{ name: 'assignment to keyword', text: 'to=1\n' },
	{ name: 'assignment in condition', text: 'if (FOO = 1)\n  exit\n' },

	// --- Expressions ---------------------------------------------------------------
	{ name: 'logical operators', text: 'if (/a/ && /b/ || !/c/)\n  exit\n' },
	{ name: 'comparisons', text: 'if ($A < 1 && $A <= 2 && $A > 0 && $A >= 0 && $A == 1 && $A != 2)\n  exit\n' },
	{ name: 'string comparisons', text: 'if ($A lt "b" && $A le "b" && $A gt "a" && $A ge "a" && $A eq "a" && $A ne "b")\n  exit\n' },
	{ name: 'chained comparison', text: 'if (1 < 2 < 3)\n  exit\n' },
	{ name: 'arithmetic', text: 'X=1 + 2 - 3 * 4 / 5\n' },
	{ name: 'division needs space', text: 'X=4 /2\n' },
	{ name: 'division at end of line', text: 'X=4 /\n' },
	{ name: 'bitwise', text: 'X=1 | 2 & 3\nY=~1\n' },
	{ name: 'unary minus word', text: 'X=1 - 2\n' },
	{ name: 'negative number word', text: 'X=-2\n' },
	{ name: 'minus then number', text: 'X=1 -2\n' },
	{ name: 'strregexp', text: 'if ($SENDER =~ /@example\\.com$/)\n  exit\n' },
	{ name: 'strregexp with string', text: 'if ($SENDER =~ "x")\n  exit\n' },
	{ name: 'strregexp chain', text: 'if ($A =~ /a/ =~ /b/)\n  exit\n' },
	{ name: 'parentheses', text: 'if ((/a/ || /b/) && (/c/))\n  exit\n' },
	{ name: 'unbalanced parentheses', text: 'if ((/a/)\n  exit\n' },
	{ name: 'empty parentheses', text: 'if ()\n  exit\n' },
	{ name: 'pattern followed by string', text: 'if (/a/ "b")\n  exit\n' },
	{ name: 'string followed by pattern', text: 'if ("b" /a/)\n  exit\n' },
	{ name: 'multiply by pattern', text: 'X=2 * /a/\n' },
	{ name: 'multiply strregexp', text: 'X=2 * $A =~ /a/\n' },
	{ name: 'trailing operator', text: 'if (/a/ &&)\n  exit\n' },
	{ name: 'double operator', text: 'X=1 + + 2\n' },

	// --- Functions ---------------------------------------------------------------------
	{ name: 'hasaddr', text: 'if (hasaddr("a@example.com"))\n  exit\n' },
	{ name: 'hasaddr spaced', text: 'if ( hasaddr("a@example.com") )\n  exit\n' },
	{ name: 'hasaddr without parens', text: 'if (hasaddr "a@example.com")\n  exit\n' },
	{ name: 'negated hasaddr', text: 'if ( ! hasaddr("a@example.com") )\n  exit\n' },
	{ name: 'getaddr escape tolower toupper', text: 'X=tolower(getaddr($H))\nY=toupper escape $X\n' },
	{ name: 'length', text: 'if (length $SUBJECT > 10)\n  exit\n' },
	{ name: 'substr 2 args', text: 'X=substr($A, 1)\n' },
	{ name: 'substr 3 args', text: 'X=substr($A, 1, 2)\n' },
	{ name: 'substr 4 args', text: 'X=substr($A, 1, 2, 3)\n' },
	{ name: 'substr 1 arg', text: 'X=substr($A)\n' },
	{ name: 'substr no parens', text: 'X=substr $A\n' },
	{ name: 'lookup', text: 'if (lookup($SENDER, "blocklist"))\n  exit\n' },
	{ name: 'lookup 3 args', text: 'if (lookup($SENDER, "blocklist", "D"))\n  exit\n' },
	{ name: 'lookup 1 arg', text: 'if (lookup($SENDER))\n  exit\n' },
	{ name: 'time', text: 'NOW=time\n' },
	{ name: 'gdbm', text: 'X=gdbmopen("db", "R")\nY=gdbmfetch("k")\nZ=gdbmfetch("k", "D", "def")\nW=gdbmstore("k", "v")\nV=gdbmclose\n' },
	{ name: 'gdbmopen no parens', text: 'X=gdbmopen "db"\n' },
	{ name: 'gdbmstore one arg', text: 'X=gdbmstore("k")\n' },
	{ name: 'gdbmfetch four args', text: 'X=gdbmfetch("a", "b", "c", "d")\n' },
	{ name: 'function as word', text: 'X=hasaddr\n' },

	// --- Strings -------------------------------------------------------------------------
	{ name: 'escaped quote', text: 'echo "say \\"hi\\""\n' },
	{ name: 'escaped backslash', text: 'echo "a\\\\b"\n' },
	{ name: 'other escape kept', text: 'echo "a\\nb"\n' },
	{ name: 'single quotes', text: "echo 'it''s'\n" },
	{ name: 'backticks', text: 'X=`echo hi`\n' },
	{ name: 'unterminated double quote', text: 'echo "abc\nexit\n' },
	{ name: 'unterminated single quote', text: "echo 'abc\n" },
	{ name: 'unterminated backtick', text: 'X=`date\n' },
	{ name: 'unterminated at EOF', text: 'echo "abc' },
	{ name: 'string continuation', text: 'echo "abc\\\n    def"\n' },
	{ name: 'string continuation with comment', text: 'echo "abc\\  # note\n    def"\n' },
	{ name: 'string backslash space text', text: 'echo "abc\\  def"\n' },
	{ name: 'string continuation at EOF', text: 'echo "abc\\\n' },
	{ name: 'string backslash at EOF', text: 'echo "abc\\' },
	{ name: 'non-ASCII in string', text: 'to "Maildir/.Café"\n' },
	{ name: 'non-ASCII unquoted', text: 'to Maildir/.Café\n' },
	{ name: 'unquoted with braces', text: 'echo ${HOME}x{y}\n' },
	{ name: 'unquoted starting with brace', text: 'echo {x}\n' },
	{ name: 'unquoted with colon and at', text: 'echo user@host:1\n' },
	{ name: 'hash inside word', text: 'echo abc#def\n' },
	{ name: 'hash inside string', text: 'echo "abc#def"\n' },

	// --- Patterns ----------------------------------------------------------------------
	{ name: 'pattern flags', text: 'if (/^Subject: x/:h || /x/:b || /x/:D || /x/:hbD || /x/:H || /x/:w)\n  exit\n' },
	{ name: 'pattern weights', text: 'X=/x/:1,0.5 + /y/:b,2\n' },
	{ name: 'pattern unknown flag', text: 'if (/x/:q)\n  exit\n', warn: 'Unknown pattern flag' },
	{ name: 'pattern escaped slash', text: 'if (/^Subject:.*\\/dev\\/md/)\n  exit\n' },
	{ name: 'pattern with spaces', text: 'if (/^From: John Smith/)\n  exit\n' },
	{ name: 'pattern starting with space', text: 'if (/ x/)\n  exit\n' },
	{ name: 'unterminated pattern', text: 'if (/abc)\n  exit\n' },
	{ name: 'pattern ending in backslash', text: 'if (/abc\\\n  exit\n' },
	{ name: 'pattern at EOF', text: 'if (/abc' },
	{ name: 'pattern with variable', text: 'if (/^From: $SENDER/)\n  exit\n' },
	{ name: 'pattern with dollar anchor', text: 'if (/example\\.com$/)\n  exit\n' },
	{ name: 'pattern then colon space', text: 'if (/x/: h)\n  exit\n' },
	{ name: 'bare pattern statement', text: '/^From: x/\n' },
	{ name: 'pattern with hash', text: 'if (/#tag/)\n  exit\n' },
	{ name: 'pattern with quote', text: 'if (/"quoted"/)\n  exit\n' },
	{ name: 'invalid regex: unbalanced paren', text: 'if (/(abc/)\n  exit\n', regexError: true },
	{ name: 'invalid regex: unmatched close paren', text: 'if (/abc)/)\n  exit\n', regexError: true },
	{ name: 'invalid regex: unterminated class', text: 'if (/[abc/)\n  exit\n', regexError: true },
	{ name: 'invalid regex: nothing to repeat', text: 'if (/*abc/)\n  exit\n', regexError: true },
	{ name: 'invalid regex: alternation then repeat', text: 'if (/a|+b/)\n  exit\n', regexError: true },
	{ name: 'invalid regex: range out of order', text: 'if (/[z-a]/)\n  exit\n', regexError: true },
	{ name: 'invalid regex: quantifier order', text: 'if (/a{3,1}/)\n  exit\n', regexError: true },
	{ name: 'invalid regex: unsupported escape', text: 'if (/\\U/)\n  exit\n', regexError: true },
	{ name: 'valid regex: PCRE features', text: 'if (/(?i)foo(?=bar)(?<n>x)\\d+?[[:alpha:]\\]-]a{2,}+(?#c)\\Q(*\\E/)\n  exit\n' },
	{ name: 'valid regex: class with bracket', text: 'if (/[]a]/ || /[^]a]/ || /[a-]/)\n  exit\n' },

	// --- Line continuation outside strings --------------------------------------
	{ name: 'continuation', text: 'if (/a/ || \\\n    /b/)\n  exit\n' },
	{ name: 'continuation discards rest of line', text: 'to \\ ignored text\n"x"\n' },
	{ name: 'backslash not followed by space', text: 'to \\x\n' },
	{ name: 'backslash at EOF', text: 'exit \\' },

	// --- Bad characters ------------------------------------------------------------
	{ name: 'question mark', text: 'X = 1 ? 2\n' },
	{ name: 'percent', text: 'X=%\n' },
	{ name: 'caret', text: 'X=^\n' },
	{ name: 'square bracket', text: 'X=[1]\n' },
	{ name: 'non-ASCII outside string', text: 'X=é\n' },
	{ name: 'dangling comma', text: 'X=1,\n' },

	// --- Realistic -------------------------------------------------------------------
	{
		name: 'typical filter',
		text: `# Spam
if (/^X-Spam-Flag: YES/:h)
{
  to "Maildir/.Junk"
}

# Lists
if (/^List-Id: .*<(.*)\\.lists\\.example\\.org>/)
{
  to "Maildir/.Lists.$MATCH1"
}
elsif ( hasaddr("boss@example.com") )
{
  cc "!assistant@example.com"
  to "Maildir/.Boss"
}

if ( ! /^From:.*@example\\.com/ )
{
  if (/^Subject:.*Cron/)
  {
    to "Maildir/.Cron"
  }
}
`,
	},
	{
		name: 'man page example: mailing lists',
		text: `FROM="$1"
if (/^Delivered-To: (.*)/)
{
  ADDR=tolower($MATCH1)
  foreach (getaddr $ADDR =~ /.+/)
  {
    if (lookup($MATCH, "$HOME/lists.dat"))
    {
      to "Maildir/.lists"
    }
  }
}
`,
	},
	{
		name: 'man page example: dotlock and xfilter',
		text: `dotlock "$HOME/.lock" {
  xfilter "reformail -D 8000 $HOME/.duplicate.cache"
}
exception {
  to "$HOME/Maildir/.Exceptions"
}
`,
	},
];
