// Tests for js/visual/model.js: reading, printing (round-trips), sections,
// pattern classification and editing operations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import {
	readVisual, printVisual, sections, plain, classifyPattern, patternFor,
	insertItem, removeItem, moveItem, updateItem, findItem, makeItem,
} from '../js/visual/model.js';
import { check } from '../js/maildrop-syntax.js';

const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');
const corpus = JSON.parse(readFileSync(new URL('./corpus.json', import.meta.url)));

function read(text) {
	const r = readVisual(text);
	assert.ok(r.ok, r.reason);
	return r.doc;
}

// After an edit: the text must be valid, and read back to the same meaning.
function reread(doc) {
	const text = printVisual(doc);
	const c = check(text);
	assert.ok(c.ok, `printed text invalid: ${JSON.stringify(c.errors)}\n${text}`);
	const again = read(text);
	assert.deepEqual(plain(again), plain(doc));
	return text;
}

// --- Round trips ------------------------------------------------------------

test('fixture round-trips exactly', () => {
	assert.equal(printVisual(read(fixture)), fixture);
});

// The user's real file is kept out of the repository; test it if present.
const example = new URL('../scratch/example.mailfilter', import.meta.url);
test('example file round-trips exactly', { skip: !existsSync(example) }, () => {
	const text = readFileSync(example, 'utf8');
	const doc = read(text);
	assert.equal(printVisual(doc), text);
	const counts = {};
	const walk = (items) => items.forEach((i) => {
		if (i.kind === 'rule') i.condition.tests.forEach((t) => {
			const k = t.type === 'header' ? `${t.header}:${t.match}` : t.type;
			counts[k] = (counts[k] ?? 0) + 1;
		});
		if (i.kind === 'rule') walk(i.children);
	});
	walk(doc.items);
	// Most rules should get a friendly form rather than a raw regex.
	const regex = (counts['From:regex'] ?? 0) + (counts.pattern ?? 0);
	assert.ok(regex < 100, JSON.stringify(counts));
});

test('every supported corpus case round-trips exactly', () => {
	let supported = 0;
	for (const c of corpus) {
		if (!c.ok || c.regexError) continue;
		const r = readVisual(c.text);
		if (!r.ok) continue;
		supported++;
		assert.equal(printVisual(r.doc), c.text, c.name);
	}
	assert.ok(supported >= 25, `only ${supported} supported`);
});

// --- Classification -----------------------------------------------------------

test('classifies the common patterns', () => {
	const cases = [
		['^From:.*@example\\.com', { header: 'From', match: 'domain', value: 'example.com' }],
		['^From:.*@.*\\.example\\.co\\.uk', { header: 'From', match: 'subdomain', value: 'example.co.uk' }],
		['^From:.*@(.*\\.)?example\\.com', { header: 'From', match: 'domainOrSub', value: 'example.com' }],
		['^From:.*@.*example\\.com', { header: 'From', match: 'endsWith', value: 'example.com' }],
		['^From:.*hus-comms@homerton\\.cam\\.ac\\.uk', { header: 'From', match: 'address', value: 'hus-comms@homerton.cam.ac.uk' }],
		['^From: .*@docebo\\.org', { header: 'From', match: 'domain', value: 'docebo.org' }],
		['^Subject:.*Beer52', { header: 'Subject', match: 'contains', value: 'Beer52' }],
		['^Subject:.*\\[CUER SunSpot\\]', { header: 'Subject', match: 'contains', value: '[CUER SunSpot]' }],
		['^X-Spam-Level: \\*\\*', null],
		['^From:.*@.*[Hh]ilton\\.com', { header: 'From', match: 'regex', value: '@.*[Hh]ilton\\.com' }],
		['^From:.*whiuk.com', { header: 'From', match: 'regex', value: 'whiuk.com' }],
		['TVD_PH_BODY_ACCOUNTS_PRE', null],
	];
	for (const [body, want] of cases) {
		const t = classifyPattern(body, '');
		if (want) {
			assert.deepEqual({ header: t.header, match: t.match, value: t.value }, want, body);
		} else {
			assert.equal(t.type, 'pattern', body);
		}
		// Writing the test back gives a pattern with the same meaning.
		if (t.type === 'header' && !body.startsWith('^From: ')) assert.equal(patternFor(t), '/' + body + '/', body);
	}
	assert.equal(classifyPattern('^From:.*@x\\.com', 'b').type, 'pattern', 'flags make it a raw pattern');
});

test('new domain-or-subdomain rules use the precise form', () => {
	assert.equal(patternFor({ type: 'header', header: 'From', match: 'domainOrSub', value: 'telegraph.co.uk' }),
		'/^From:.*@(.*\\.)?telegraph\\.co\\.uk/');
});

test('reads tests, negation, actions and nesting', () => {
	const doc = read(fixture);
	const all = [];
	const walk = (items) => items.forEach((i) => { all.push(i); if (i.kind === 'rule') walk(i.children); });
	walk(doc.items);
	const sentTo = all.find((i) => i.kind === 'rule' && i.condition.tests[0].type === 'sentTo');
	assert.equal(sentTo.condition.tests[0].address, 'leaked@example.com');
	assert.deepEqual(sentTo.children[0].action, { type: 'discard' });
	const negated = all.find((i) => i.kind === 'rule' && i.condition.tests[0].negate);
	assert.equal(negated.condition.tests[0].value, 'boss@work.example.com');
	assert.deepEqual(negated.children[0].action, { type: 'forward', address: 'someone@example.org' });
	const inbox = all.find((i) => i.kind === 'action' && i.action.type === 'folder' && i.action.folder === '');
	assert.ok(inbox);
	const nested = all.find((i) => i.kind === 'rule' && i.children.length === 2);
	assert.equal(nested.children[0].kind, 'rule');
	assert.deepEqual(nested.children[1].action, { type: 'folder', folder: 'Shopping.Shop' });
});

// --- Fallback -------------------------------------------------------------------

test('explains what it cannot show', () => {
	const cases = [
		['if (/a/)\n  exit\nelse\n  to "x"\n', 'else', 3],
		['if (/a/)\n  exit\nelsif (/b/)\n  exit\n', 'elsif', 3],
		['FOO=1\n', 'variables', 1],
		['cc "Maildir/.Copy"\n', 'cc', 1],
		['to "| procmail"\n', 'program', 1],
		['to "$DEFAULT"\n', 'delivery to', 1],
		['to "/var/mail/x"\n', 'delivery to', 1],
		['if (/a/ && /b/ || /c/)\n  exit\n', 'mix', 1],
		['if ($SIZE > 1000)\n  exit\n', 'condition', 1],
		['if (/^From: $X/)\n  exit\n', 'variables in patterns', 1],
		['if (/a/)\n\n{\n  exit\n}\n', 'empty body', 1],
		['if (/a/ # why\n)\n  exit\n', 'syntax error', 1],
		['if (/a/) {\n}\n', 'syntax error', 1],
		['foreach /x/\n{\n}\n', 'foreach', 1],
		['{\n  exit\n}\n', 'block', 1],
		['if (/x/:1,2)\n  exit\n', 'weights', 1],
	];
	for (const [text, why, line] of cases) {
		const r = readVisual(text);
		assert.equal(r.ok, false, text);
		assert.ok(r.reason.includes(why), `${JSON.stringify(text)}: ${r.reason}`);
		assert.equal(r.line, line, `${JSON.stringify(text)} line`);
	}
});

test('supports one-line bodies, && and || and brackets', () => {
	for (const text of [
		'if (/a/)\n  exit\n',
		'if (/a/ && /b/ && !hasaddr("x@y"))\n{\n  exit\n}\n',
		'if (/a/ || /b/)\n{\n  exit\n}\n',
		'if ( ! ( /a/ ) )\n{\n  exit\n}\n',
		'if (/a/)\n{ exit; }\n',
		'to Maildir/.Unquoted\n',
		'to "Maildir/.Trailing/"\n',
		'exit # done\n',
	]) {
		const r = readVisual(text);
		assert.ok(r.ok, `${JSON.stringify(text)}: ${r.reason}`);
		assert.equal(printVisual(r.doc), text);
	}
});

// --- Sections -----------------------------------------------------------------------

test('groups top-level comments into sections', () => {
	const s = sections(read(fixture));
	const names = s.map((x) => x.heading.map((h) => h.text).join(' / '));
	assert.deepEqual(names, [
		'# Via web UI / # Exclude me',
		"# Definite spam  - don't even bother archiving this stuff",
		'# Filter email',
		'# News',
		'# Shopping',
		'# Work',
	]);
	assert.deepEqual(s.map((x) => x.items.length), [1, 2, 0, 3, 4, 3]);
});

test('items before the first comment form an untitled section', () => {
	const s = sections(read('exit\n\n# Later\n\nexit\n'));
	assert.equal(s.length, 2);
	assert.deepEqual(s[0].heading, []);
	assert.equal(s[0].items.length, 1);
});

// --- Editing ---------------------------------------------------------------------------

const topRules = (doc) => doc.items.filter((i) => i.kind === 'rule');

test('editing one rule leaves the rest of the file untouched', () => {
	const doc = read(fixture);
	const rule = topRules(doc)[3]; // the subdomain news rule
	const test0 = { ...rule.condition.tests[0], value: 'news.example.org' };
	updateItem(doc, rule.id, { condition: { ...rule.condition, tests: [test0] } });
	const text = reread(doc);
	const want = fixture.replace('if (/^From:.*@.*\\.news\\.example\\.com/)', 'if (/^From:.*@.*\\.news\\.example\\.org/)');
	assert.equal(text, want);
});

test('changing an action', () => {
	const doc = read(fixture);
	const action = topRules(doc)[3].children[0];
	updateItem(doc, action.id, { action: { type: 'folder', folder: 'News.Weekly' } });
	assert.equal(reread(doc), fixture.replace('to "Maildir/.News.Daily"', 'to "Maildir/.News.Weekly"'));
});

test('inserting a new rule uses the standard layout', () => {
	const doc = read('# News\n\nif (/^From:.*@a\\.com/)\n{\n  to "Maildir/.A"\n}\n');
	insertItem(doc, null, 1, {
		kind: 'rule',
		condition: { op: 'and', tests: [{ type: 'header', header: 'From', match: 'domainOrSub', value: 'telegraph.co.uk', negate: false }] },
		children: [{ kind: 'action', action: { type: 'folder', folder: 'News.Telegraph' } }],
	});
	assert.equal(reread(doc),
		'# News\n\nif (/^From:.*@(.*\\.)?telegraph\\.co\\.uk/)\n{\n  to "Maildir/.News.Telegraph"\n}\n\n' +
		'if (/^From:.*@a\\.com/)\n{\n  to "Maildir/.A"\n}\n');
});

test('inserting at the very start does not glue items together', () => {
	const doc = read(fixture);
	insertItem(doc, null, 0, { kind: 'comment', text: '# New first line' });
	const text = reread(doc);
	assert.ok(text.startsWith('# New first line\n# Via web UI\n'), text.slice(0, 60));
});

test('moving a rule within the top level keeps its text', () => {
	const doc = read(fixture);
	const rules = topRules(doc);
	const wine = rules.find((r) => r.condition.tests[0].value === 'wine.example.com');
	moveItem(doc, wine.id, null, 0);
	const text = reread(doc);
	assert.ok(text.startsWith('if (/^From:.*@(.*\\.)?wine\\.example\\.com/)\n{\n  to "Maildir/.Shopping.Wine"\n}\n\n# Via web UI\n'), text.slice(0, 120));
	assert.equal(text.length, fixture.length + 0, 'same length: only moved'); // blank line moved with it
});

test('moving a nested rule out re-indents it', () => {
	const doc = read(fixture);
	const shop = topRules(doc).find((r) => r.children.length === 2);
	const beer = shop.children[0];
	moveItem(doc, beer.id, null, doc.items.length);
	const text = reread(doc);
	assert.ok(text.endsWith('\n\nif (/^Subject:.*Beer52/)\n{\n  to "Maildir/.Shopping.Beer 52"\n}\n'), text.slice(-120));
	assert.ok(text.includes('if (/^From:.*@shop\\.example\\.com/)\n{\n  to "Maildir/.Shopping.Shop"\n}'));
});

test('moving a rule into another rule', () => {
	const doc = read(fixture);
	const rules = topRules(doc);
	const target = rules.find((r) => r.condition.tests[0].value === 'wine.example.com');
	const moved = rules.find((r) => r.condition.tests[0].type === 'sentTo');
	moveItem(doc, moved.id, target.id, 0);
	const text = reread(doc);
	assert.ok(text.includes('{\n  if (hasaddr("leaked@example.com"))\n  {\n    exit\n  }\n\n  to "Maildir/.Shopping.Wine"\n}'), text);
});

test('cannot move a rule into itself', () => {
	const doc = read(fixture);
	const shop = topRules(doc).find((r) => r.children.length === 2);
	assert.throws(() => moveItem(doc, shop.id, shop.children[0].id, 0));
	assert.throws(() => moveItem(doc, shop.id, shop.id, 0));
});

test('removing items', () => {
	const doc = read(fixture);
	removeItem(doc, doc.items[0].id); // first comment
	let text = reread(doc);
	assert.ok(text.startsWith('# Exclude me\n\nif'), text.slice(0, 40));
	const shop = topRules(doc).find((r) => r.children.length === 2);
	removeItem(doc, shop.children[0].id);
	text = reread(doc);
	assert.ok(text.includes('if (/^From:.*@shop\\.example\\.com/)\n{\n  to "Maildir/.Shopping.Shop"\n}'), text);
});

test('values are escaped when written', () => {
	const doc = read('exit\n');
	insertItem(doc, null, 1, makeItem({
		kind: 'rule',
		condition: { op: 'or', tests: [
			{ type: 'header', header: 'Subject', match: 'contains', value: 'Price: $5 (50% off) [today]/now', negate: false },
			{ type: 'sentTo', address: 'a+b@example.com', negate: true },
		] },
		children: [{ kind: 'action', action: { type: 'forward', address: 'me@example.com' } }],
	}));
	const text = reread(doc);
	assert.ok(text.includes('if (/^Subject:.*Price: \\$5 \\(50% off\\) \\[today\\]\\/now/ || !hasaddr("a+b@example.com"))'), text);
});

// --- Randomized edits ----------------------------------------------------------------------

test('random edits always give valid text that reads back the same', () => {
	let seed = 12345;
	const rand = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
	const allItems = (doc) => {
		const out = [];
		const walk = (items) => items.forEach((i) => { out.push(i); if (i.kind === 'rule') walk(i.children); });
		walk(doc.items);
		return out;
	};
	const newRule = () => ({
		kind: 'rule',
		condition: { op: 'and', tests: [rand(2)
			? { type: 'header', header: 'From', match: ['domain', 'subdomain', 'domainOrSub', 'endsWith'][rand(4)], value: 'x.example.com', negate: !!rand(2) }
			: { type: 'header', header: 'From', match: 'address', value: 'a@b.example', negate: !!rand(2) }] },
		children: [{ kind: 'action', action: [{ type: 'discard' }, { type: 'folder', folder: 'A.B' }, { type: 'forward', address: 'z@example.com' }][rand(3)] }],
	});
	for (let run = 0; run < 30; run++) {
		const doc = read(fixture);
		for (let step = 0; step < 25; step++) {
			const items = allItems(doc);
			const rules = items.filter((i) => i.kind === 'rule');
			const pick = items[rand(items.length)];
			const op = rand(5);
			try {
				if (op === 0 || !pick) {
					const parent = rand(2) && rules.length ? rules[rand(rules.length)] : null;
					const list = parent ? parent.children : doc.items;
					insertItem(doc, parent?.id ?? null, rand(list.length + 1), rand(4) ? newRule() : { kind: 'comment', text: '# note ' + step });
				} else if (op === 1) {
					removeItem(doc, pick.id);
				} else if (op === 2) {
					const parent = rand(2) && rules.length ? rules[rand(rules.length)] : null;
					const list = parent ? parent.children : doc.items;
					moveItem(doc, pick.id, parent?.id ?? null, rand(list.length + 1));
				} else if (op === 3 && pick.kind === 'rule') {
					updateItem(doc, pick.id, { condition: newRule().condition });
				} else if (op === 4 && pick.kind === 'action') {
					updateItem(doc, pick.id, { action: { type: 'folder', folder: 'Moved.' + step } });
				}
			} catch (e) {
				if (!/into itself/.test(e.message)) throw e;
			}
			reread(doc);
		}
	}
});

test('refuses invalid edits', () => {
	const doc = read(fixture);
	const rule = topRules(doc)[0];
	const bad = (t) => ({ condition: { op: 'and', tests: [t] } });
	assert.throws(() => updateItem(doc, rule.id, bad({ type: 'header', header: 'From', match: 'domain', value: 'a@b.com', negate: false })), /domain/);
	assert.throws(() => updateItem(doc, rule.id, bad({ type: 'header', header: 'From', match: 'regex', value: 'a/b', negate: false })), /\\\//);
	assert.throws(() => updateItem(doc, rule.id, bad({ type: 'sentTo', address: 'nope', negate: false })), /email/);
	assert.throws(() => updateItem(doc, rule.children[0].id, { action: { type: 'folder', folder: 'a"b' } }), /Folder/);
	assert.throws(() => insertItem(doc, null, 0, { kind: 'comment', text: 'no hash' }), /#/);
	assert.equal(printVisual(doc), fixture, 'nothing changed');
});

test('only supports ~/Maildir', () => {
	for (const box of ['Hosting/.Hosting.Fasthosts', 'maildir/.X', '$HOME/Maildir/.Y', './Maildir/.Z', 'Mail/.X', 'Maildir/X']) {
		const r = readVisual(`to "${box}"\n`);
		assert.equal(r.ok, false, box);
		assert.ok(r.reason.includes(`delivery to "${box}"`), r.reason);
	}
	const doc = read('to "Maildir"\nto "Maildir/.A.B"\nto Maildir/.C\n');
	assert.deepEqual(doc.items.map((i) => i.action.folder), ['', 'A.B', 'C']);
});

test('findItem reports depth', () => {
	const doc = read(fixture);
	const shop = topRules(doc).find((r) => r.children.length === 2);
	assert.equal(findItem(doc, shop.children[0].children[0].id).depth, 2);
});
