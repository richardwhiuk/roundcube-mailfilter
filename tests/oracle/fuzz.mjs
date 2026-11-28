// Differential fuzzer: compares js/maildrop-syntax.js with maildrop's own
// lexer and parser (tests/oracle/harness) on random and mutated inputs.
//
//   node tests/oracle/fuzz.mjs [iterations] [seed]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Lexer, tokenName, check } from '../../js/maildrop-syntax.js';
import { maildropParse, maildropTokens } from './generate.mjs';
import cases from '../cases.mjs';

const iterations = Number(process.argv[2] ?? 2000);
let seed = Number(process.argv[3] ?? Date.now() % 1e9);
console.log(`seed ${seed}`);
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rand() * a.length)];

const FRAGMENTS = [
	'if', 'else', 'elsif', 'while', 'foreach', 'to', 'cc', 'exit', 'exception',
	'dotlock', 'flock', 'echo', 'xfilter', 'system', 'log', 'logfile', 'include',
	'import', 'unset', 'length', 'substr', 'lookup', 'getaddr', 'escape',
	'tolower', 'toupper', 'hasaddr', 'gdbmopen', 'gdbmclose', 'gdbmfetch',
	'gdbmstore', 'time', 'lt', 'le', 'gt', 'ge', 'eq', 'ne', 'x', 'FOO', '$X',
	'${X}', '1', '-', '-1', 'a.b@c:d/e', '{', '}', '(', ')', ';', ',', '=', '==',
	'=~', '!', '!=', '<', '<=', '>', '>=', '&&', '||', '&', '|', '+', '*', '/',
	'~', '"s"', "'s'", '`s`', '"a\\"b"', '"a\\\n b"', '"unterminated', '/re/',
	'/re/:hb', '/a\\/b/', '/re', '/ ', '#c', '\\', '\\ ', '\\x', ' ', ' ', '\t',
	'\n', '\n', '\n', '\r', '?', '%', 'é', '[', ']', '^',
];

function randomProgram() {
	const n = 1 + Math.floor(rand() * 25);
	let s = '';
	for (let i = 0; i < n; i++) s += pick(FRAGMENTS) + (rand() < 0.6 ? ' ' : '');
	return s;
}

function mutate(text) {
	const chars = [...text];
	const k = 1 + Math.floor(rand() * 3);
	for (let i = 0; i < k; i++) {
		const at = Math.floor(rand() * (chars.length + 1));
		const r = rand();
		if (r < 0.33) chars.splice(at, 1);
		else if (r < 0.66) chars.splice(at, 0, pick(FRAGMENTS));
		else chars.splice(at, 1, pick(FRAGMENTS));
	}
	return chars.join('');
}

function jsTokens(text) {
	const lex = new Lexer(text);
	let out = '';
	for (;;) {
		const t = lex.token();
		out += `${lex.linenum}\t${tokenName(t)}\n`;
		if (t.type === 'eof' || t.type === 'error') break;
	}
	return out;
}

const dir = mkdtempSync(join(tmpdir(), 'mailfilter-fuzz-'));
let failures = 0;
try {
	for (let i = 0; i < iterations && failures < 5; i++) {
		const text = rand() < 0.5 ? randomProgram() : mutate(pick(cases).text);
		const want = maildropParse(text, dir);
		const got = check(text);
		const wantTok = maildropTokens(text, dir);
		const gotTok = jsTokens(text);
		if (JSON.stringify(want.maildrop) !== JSON.stringify(got.maildrop) || wantTok !== gotTok) {
			failures++;
			console.log('MISMATCH for', JSON.stringify(text));
			console.log('  maildrop:', want.maildrop, '\n  ours:    ', got.maildrop);
			if (wantTok !== gotTok) console.log('  tokens differ:\n' + wantTok + '  vs\n' + gotTok);
		}
	}
} finally {
	rmSync(dir, { recursive: true });
}
console.log(failures ? `${failures} mismatches` : `${iterations} inputs, no mismatches`);
process.exit(failures ? 1 : 0);
