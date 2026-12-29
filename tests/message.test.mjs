// Tests of the "Create rule" dialog in the mail view: the conditions
// offered (js/message/rule.js), choosing and placing the section
// (js/message/sections.js), the dialog (message.min.js, in jsdom), mail.js
// against a small stand-in for Roundcube's rcmail, and the rules page
// picking up a rule handed over by "Open in rules editor" (client.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { domainOf, suggestedFolder, domainAndParents, suggestions, rowTest, ruleText, ruleWords } from '../js/message/rule.js';
import { sectionChoices, matchSection, suggestedSectionName, addRule, sectionNameProblem } from '../js/message/sections.js';
import { readVisual } from '../js/visual/model.js';
import { messageOf, patternResult, testResult, conditionResult, deliver, topLevelOf } from '../js/message/matcher.js';
import { searchFor, movable } from '../js/message/move.js';
import { placeRule } from '../js/message/sections.js';

const bundle = readFileSync(new URL('../message.min.js', import.meta.url), 'utf8');
const editorBundle = readFileSync(new URL('../editor.min.js', import.meta.url), 'utf8');
const mailjs = readFileSync(new URL('../mail.js', import.meta.url), 'utf8');
const clientjs = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');

// The fixture's sections: 0 "Via web UI", 1 "Definite spam…", 2 "Filter
// email" (empty), 3 "News", 4 "Shopping" (Shopping.*, Travel.Hotels,
// Lists.Example), 5 "Work".
const FOLDERS = ['News.Daily', 'News.Paper', 'News.New York Times', 'Shopping.Beer 52', 'Shopping.Shop',
	'Shopping.Wine', 'Travel.Hotels', 'Lists.Example', 'Work.Cron', 'Junk', 'Caf&AOk-'];

const addr = (address, name = '') => ({ name, address });

// Header data as the server sends it: lines and hasaddr made from the
// addresses, list and subject, as message_headers() in mailfilter.php does.
function headers(over = {}) {
	const h = {
		from: [addr('news@mail.example.com', 'News')],
		to: [addr('me@example.org')],
		cc: [], replyTo: [], sender: [], listId: '', subject: 'Hello there',
		...over,
	};
	const list = (as) => as.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ');
	h.lines ??= [
		['Received', 'from mx.example.net by mail.example.org'],
		['From', list(h.from)],
		['To', list(h.to)],
		...(h.cc.length ? [['Cc', list(h.cc)]] : []),
		...(h.listId ? [['List-Id', h.listId]] : []),
		['Subject', h.subject],
	];
	h.hasaddr ??= [...h.to, ...h.cc].map((a) => a.address.toLowerCase());
	return h;
}

// Objects made in the jsdom window, compared as plain data.
const plain = (o) => JSON.parse(JSON.stringify(o));

const data = (over = {}) => ({ headers: headers(), folder: '', folders: FOLDERS, rules: fixture, hash: 'h1', ...over });
const fromDomainOrSub = (value) => ({ op: 'and', tests: [{ type: 'header', header: 'From', match: 'domainOrSub', value, negate: false }] });
const fromDomain = (value) => ({ op: 'and', tests: [{ type: 'header', header: 'From', match: 'domain', value, negate: false }] });
const toFolder = (folder) => ({ type: 'folder', folder });
const doc = () => readVisual(fixture).doc;

// --- rule.js: the conditions offered ------------------------------------------

test('domainOf and suggestedFolder', () => {
	assert.equal(domainOf('News@Mail.Example.COM'), 'mail.example.com');
	assert.equal(domainOf('nobody'), '');
	assert.equal(domainOf(undefined), '');
	assert.equal(suggestedFolder(''), null, 'not the inbox');
	assert.equal(suggestedFolder(null), null);
	assert.equal(suggestedFolder('Shopping.Shop'), 'Shopping.Shop');
});

test('domainAndParents leaves out registries like co.uk', () => {
	assert.deepEqual(domainAndParents('a.mail.example.co.uk'), ['a.mail.example.co.uk', 'mail.example.co.uk', 'example.co.uk']);
	assert.deepEqual(domainAndParents('mail.example.com'), ['mail.example.com', 'example.com']);
	assert.deepEqual(domainAndParents('example.com'), ['example.com']);
	assert.deepEqual(domainAndParents('shop.com.au'), ['shop.com.au']);
});

test('suggestions: From offers the address, the domain and the domains above it', () => {
	const rows = suggestions(headers({ from: [addr('News@Mail.Example.co.uk')] }));
	const from = rows.find((r) => r.key === 'from');
	assert.deepEqual(from.options.map((o) => o.label), [
		'address is news@mail.example.co.uk',
		'domain is mail.example.co.uk',
		'domain or subdomain of mail.example.co.uk',
		'domain or subdomain of example.co.uk',
	]);
	assert.equal(from.choice, 3, 'domain or subdomain of the highest-level domain');
	assert.equal(from.ticked, true);
	assert.deepEqual(from.options[3].test, { type: 'header', header: 'From', match: 'domainOrSub', value: 'example.co.uk', negate: false });
});

test('suggestions: Sent to offers every To and Cc address, starting with one that is not the sender', () => {
	const rows = suggestions(headers({
		from: [addr('a@shop.example')],
		to: [addr('A@shop.example'), addr('me@example.org')],
		cc: [addr('other@example.net'), addr('me@example.org'), addr('not valid@x')],
	}));
	const sentTo = rows.find((r) => r.key === 'sentTo');
	assert.deepEqual(sentTo.options.map((o) => o.label), ['a@shop.example', 'me@example.org', 'other@example.net']);
	assert.equal(sentTo.choice, 1);
	assert.deepEqual(sentTo.options[2].test, { type: 'sentTo', address: 'other@example.net', negate: false });
	assert.equal(sentTo.ticked, false);
	assert.equal(rows.find((r) => r.key === 'from').ticked, true);
});

test('suggestions: mail through Apple\'s Hide My Email ticks Sent to, with the relay address', () => {
	// The address it was sent to is a relay address.
	let rows = suggestions(headers({
		from: [addr('news@shop.example')],
		to: [addr('me@example.org')],
		cc: [addr('abc_123@privaterelay.appleid.com')],
	}));
	let sentTo = rows.find((r) => r.key === 'sentTo');
	assert.deepEqual(rows.filter((r) => r.ticked).map((r) => r.key), ['sentTo']);
	assert.equal(sentTo.options[sentTo.choice].label, 'abc_123@privaterelay.appleid.com');
	// The sender's address is a relay address too.
	rows = suggestions(headers({
		from: [addr('news_at_shop_example_xyz@privaterelay.appleid.com')],
		to: [addr('Abc_123@PrivateRelay.AppleID.com')],
	}));
	sentTo = rows.find((r) => r.key === 'sentTo');
	assert.deepEqual(rows.filter((r) => r.ticked).map((r) => r.key), ['sentTo']);
	assert.equal(sentTo.options[sentTo.choice].label, 'abc_123@privaterelay.appleid.com');
	// Only the sender is a relay address: Sent to, with the first other address.
	rows = suggestions(headers({ from: [addr('x@privaterelay.appleid.com')], to: [addr('me@example.org')] }));
	assert.deepEqual(rows.filter((r) => r.ticked).map((r) => r.key), ['sentTo']);
	// Not the domain merely ending in it.
	rows = suggestions(headers({ from: [addr('a@b.example')], to: [addr('me@notprivaterelay.appleid.com.example')] }));
	assert.deepEqual(rows.filter((r) => r.ticked).map((r) => r.key), ['from']);
});

test('suggestions: a mailing list is offered, but not ticked', () => {
	const rows = suggestions(headers({ listId: 'Example list <list.example.org>' }));
	const list = rows.find((r) => r.key === 'listId');
	assert.equal(list.options[0].label, 'is list.example.org');
	assert.deepEqual(list.options[0].test, { type: 'header', header: 'List-Id', match: 'contains', value: '<list.example.org>', negate: false });
	assert.deepEqual(rows.filter((r) => r.ticked).map((r) => r.key), ['from']);
});

test('suggestions: From with a single-level domain, and without a usable domain', () => {
	let from = suggestions(headers({ from: [addr('a@example.com')] })).find((r) => r.key === 'from');
	assert.equal(from.options[from.choice].label, 'domain or subdomain of example.com');
	from = suggestions(headers({ from: [addr('a@shop.co.uk')] })).find((r) => r.key === 'from');
	assert.equal(from.options[from.choice].label, 'domain or subdomain of shop.co.uk', 'not co.uk');
});

test('suggestions: Reply-To and Sender only when they differ from From', () => {
	const rows = suggestions(headers({ replyTo: [addr('help@other.example')], sender: [addr('NEWS@mail.example.com')] }));
	assert.deepEqual(rows.map((r) => r.key), ['from', 'sentTo', 'replyTo', 'subject']);
	assert.equal(rows.find((r) => r.key === 'replyTo').options[0].label, 'address is help@other.example');
});

test('suggestions: the subject, as maildrop sees it (decoded)', () => {
	const row = suggestions(headers({ subject: ' Café ouvert ' })).find((r) => r.key === 'subject');
	assert.equal(row.subject, 'Café ouvert');
	assert.deepEqual(rowTest(row, 0, ' Café '), { type: 'header', header: 'Subject', match: 'contains', value: 'Café', negate: false });
});

test('suggestions: a message without useful headers', () => {
	assert.deepEqual(suggestions(headers({ from: [], to: [], subject: '' })), []);
});

test('ruleText and ruleWords', () => {
	const condition = { op: 'or', tests: [fromDomain('example.com').tests[0], { type: 'sentTo', address: 'a@b.com', negate: false }] };
	assert.equal(ruleText(condition, toFolder('Shopping.Caf&AOk-')),
		'if (/^From:.*@example\\.com/ || hasaddr("a@b.com"))\n{\n  to "Maildir/.Shopping.Caf&AOk-"\n}');
	assert.equal(ruleWords(condition, toFolder('Shopping.Caf&AOk-')), 'From domain is example.com or Sent to a@b.com → Move to Shopping › Café');
});

// --- sections.js: choosing and placing the section ------------------------------

test('sectionChoices', () => {
	assert.deepEqual(sectionChoices(doc()).map((c) => c.label),
		['Via web UI', "Definite spam  - don't even bother archiving this stuff", 'Filter email', 'News', 'Shopping', 'Work']);
	assert.equal(sectionChoices(readVisual('if (/x/)\n{\n  exit\n}\n# A\n').doc)[0].label, '(before the first heading)');
});

test('matchSection: a section with rules for the folder comes first', () => {
	assert.deepEqual(matchSection(doc(), 'Shopping.Wine'), { index: 4, how: 'folder' });
	assert.deepEqual(matchSection(doc(), 'shopping.wine'), { index: 4, how: 'folder' }, 'any case');
	assert.deepEqual(matchSection(doc(), ''), { index: 0, how: 'folder' }, 'the inbox');
});

test('matchSection: then the section with the closest related folder', () => {
	assert.deepEqual(matchSection(doc(), 'Shopping.Cheese'), { index: 4, how: 'related' });
	assert.deepEqual(matchSection(doc(), 'Travel.Flights'), { index: 4, how: 'related' }, 'Travel.Hotels is under Shopping');
	assert.deepEqual(matchSection(doc(), 'News.Daily.Extra'), { index: 3, how: 'related' });
});

test('matchSection: then a heading matching part of the folder path', () => {
	assert.deepEqual(matchSection(doc(), 'Office.Work'), { index: 5, how: 'name' }, 'same name');
	assert.deepEqual(matchSection(doc(), 'Spam'), { index: 1, how: 'name' }, 'a word of the heading');
	assert.deepEqual(matchSection(doc(), 'Shoping'), { index: 4, how: 'name' }, 'a close spelling');
	assert.deepEqual(matchSection(doc(), 'Caf&AOk-.Shopping list'), { index: 4, how: 'name' }, 'a word, in a subfolder');
});

test('matchSection: no match', () => {
	assert.deepEqual(matchSection(doc(), 'Hobbies.Cycling'), { index: null, how: null });
	assert.deepEqual(matchSection(doc(), 'The Guardian'), { index: null, how: null }, '"the" does not count');
	assert.equal(suggestedSectionName('Hobbies.Cycling'), 'Hobbies');
	assert.equal(suggestedSectionName('Caf&AOk-.X'), 'Café');
	assert.equal(suggestedSectionName(''), 'Inbox');
});

test('addRule: after the last rule for a related folder in the section', () => {
	const { text, offset } = addRule(fixture, fromDomain('cheese.example'), toFolder('Shopping.Cheese'), { section: 4 });
	const rule = 'if (/^From:.*@cheese\\.example/)\n{\n  to "Maildir/.Shopping.Cheese"\n}';
	const wine = 'to "Maildir/.Shopping.Wine"\n}';
	assert.equal(text, fixture.replace(wine, wine + '\n\n' + rule));
	assert.ok(text.slice(offset).startsWith(rule));
});

test('addRule: at the end of the section when nothing is related', () => {
	const { text } = addRule(fixture, fromDomain('x.example'), toFolder('Other'), { section: 3 });
	const times = 'to "Maildir/.News.New York Times"\n}';
	assert.equal(text, fixture.replace(times, times + '\n\nif (/^From:.*@x\\.example/)\n{\n  to "Maildir/.Other"\n}'));
});

test('addRule: into a section with no rules, after its heading', () => {
	const { text } = addRule(fixture, fromDomain('x.example'), toFolder('Other'), { section: 2 });
	assert.equal(text, fixture.replace('# Filter email', '# Filter email\n\nif (/^From:.*@x\\.example/)\n{\n  to "Maildir/.Other"\n}'));
});

test('addRule: a new section goes at the end of the file', () => {
	const { text, offset } = addRule(fixture, fromDomain('bikes.example'), toFolder('Hobbies.Cycling'), { newSection: ' Hobbies ' });
	assert.equal(text, fixture.replace(/\n$/, '') + '\n\n# Hobbies\n\nif (/^From:.*@bikes\\.example/)\n{\n  to "Maildir/.Hobbies.Cycling"\n}\n');
	assert.ok(text.slice(offset).startsWith('if (/^From:.*@bikes'));
	// It reads back as a section of its own.
	assert.equal(sectionChoices(readVisual(text).doc).at(-1).label, 'Hobbies');
});

test('addRule: to an empty file', () => {
	assert.equal(addRule('', fromDomain('a.com'), toFolder('A')).text, 'if (/^From:.*@a\\.com/)\n{\n  to "Maildir/.A"\n}\n');
	assert.equal(addRule('', fromDomain('a.com'), toFolder('A'), { newSection: 'A' }).text, '# A\n\nif (/^From:.*@a\\.com/)\n{\n  to "Maildir/.A"\n}\n');
});

test('addRule refuses rules the visual editor cannot read', () => {
	assert.throws(() => addRule('xfilter "reformail -A x"\n', fromDomain('a.com'), toFolder('A')), /doesn't support/);
});

test('sectionNameProblem', () => {
	assert.match(sectionNameProblem('  '), /Enter a name/);
	assert.match(sectionNameProblem('a\nb'), /single line/);
	assert.equal(sectionNameProblem('Hobbies'), null);
});

// --- matcher.js: where the rules send a message ----------------------------------

const msgFrom = (from, over = {}) => messageOf(headers({ from: [addr(from)], ...over }));
const delivered = (result) => (result.action ? result.action.action : null);

test('patternResult: header lines, case, flags', () => {
	const m = msgFrom('deals@shop.example.com', { subject: 'Beer52 offer' });
	assert.equal(patternResult('^From:.*@shop\\.example\\.com', '', m), true);
	assert.equal(patternResult('^from: .*SHOP\\.example', '', m), true, 'ignores case; one space after the colon');
	assert.equal(patternResult('^from:.*SHOP', 'D', m), false, 'D: case-sensitive');
	assert.equal(patternResult('^Subject:.*Beer52', 'h', m), true);
	assert.equal(patternResult('^Subject:.*Beer52', 'b', m), null, 'the body is not known');
	assert.equal(patternResult('Beer52', 'w', m), true, 'found in the headers');
	assert.equal(patternResult('nowhere', 'w', m), null, 'might be in the body');
	assert.equal(patternResult('^Subject: Beer52 offer$', '', m), true, 'one line per header');
	assert.equal(patternResult('^From:.*$SENDER', '', m), null, 'variables');
	assert.equal(patternResult('^From:.*${SENDER}', '', m), null);
	assert.equal(patternResult('offer\\$', '', m), false, 'an escaped $ is not a variable');
	assert.equal(patternResult('offer$', '', m), true);
	assert.equal(patternResult('^From:\\h', '', m), null, 'PCRE-only escapes are not run');
	assert.equal(patternResult('[[:alpha:]]', '', m), null);
	assert.equal(patternResult('(?i)x', '', m), null);
	assert.equal(patternResult('^Subject: \\x42', '', m), true, 'two-digit \\x is the same in both');
	assert.equal(patternResult('(unclosed', '', m), null);
});

test('testResult and conditionResult', () => {
	const m = msgFrom('a@b.example', { to: [addr('Relay123@Relay.example.com')] });
	assert.equal(testResult({ type: 'sentTo', address: 'relay123@relay.example.com', negate: false }, m), true);
	assert.equal(testResult({ type: 'sentTo', address: 'a@b.example', negate: false }, m), false, 'hasaddr is To and Cc only');
	assert.equal(testResult({ type: 'header', header: 'From', match: 'domain', value: 'b.example', negate: true }, m), false);
	const t = (v) => ({ type: 'pattern', pattern: v, flags: '', negate: false });
	const yes = t('^From:'), no = t('^Nope:'), unknown = t('$X');
	assert.equal(conditionResult({ op: 'and', tests: [yes, unknown] }, m), null);
	assert.equal(conditionResult({ op: 'and', tests: [no, unknown] }, m), false);
	assert.equal(conditionResult({ op: 'or', tests: [no, unknown] }, m), null);
	assert.equal(conditionResult({ op: 'or', tests: [yes, unknown] }, m), true);
	assert.equal(conditionResult({ op: 'and', tests: [yes, yes] }, m), true);
});

test('deliver: the first delivery wins, inside nested rules too', () => {
	const d = doc();
	let r = deliver(d, msgFrom('deals@shop.example.com', { subject: 'Beer52 offer' }));
	assert.deepEqual(delivered(r), { type: 'folder', folder: 'Shopping.Beer 52' });
	assert.equal(r.rules.length, 2);
	assert.equal(topLevelOf(r), r.rules[0]);
	r = deliver(d, msgFrom('deals@shop.example.com'));
	assert.deepEqual(delivered(r), { type: 'folder', folder: 'Shopping.Shop' });
	r = deliver(d, msgFrom('me@example.com'));
	assert.deepEqual(delivered(r), { type: 'folder', folder: '' }, 'the inbox, by the first rule');
	r = deliver(d, msgFrom('x@y.example', { to: [addr('relay123@relay.example.com')] }));
	assert.deepEqual(delivered(r), { type: 'folder', folder: 'News.New York Times' });
	r = deliver(d, msgFrom('x@y.example', { listId: 'Example <list.example.org>' }));
	assert.deepEqual(delivered(r), { type: 'folder', folder: 'Lists.Example' });
	r = deliver(d, msgFrom('a@work.example.com'));
	assert.deepEqual(delivered(r), { type: 'forward', address: 'someone@example.org' });
});

test('deliver: a rule that matches but delivers nothing lets processing go on', () => {
	const r = deliver(doc(), msgFrom('boss@work.example.com'));
	assert.equal(r.action, null, 'stays in the inbox');
	assert.deepEqual(r.unknown, []);
});

test('deliver: rules that cannot be checked are reported', () => {
	const d = readVisual('if (/^Subject:.*x/:b)\n{\n  exit\n}\n\nif (/^From:.*@a\\.example/)\n{\n  to "Maildir/.A"\n}\n').doc;
	const r = deliver(d, msgFrom('x@a.example'));
	assert.deepEqual(delivered(r), { type: 'folder', folder: 'A' });
	assert.equal(r.unknown.length, 1);
	assert.equal(r.unknown[0], d.items[0]);
});

// --- move.js: other messages the new rule applies to ----------------------------

test('searchFor', () => {
	const h = (header, match, value, negate = false) => ({ type: 'header', header, match, value, negate });
	assert.deepEqual(searchFor({ op: 'and', tests: [h('From', 'domain', 'shop.example.com')] }),
		{ op: 'and', terms: [{ headers: ['From'], text: 'shop.example.com' }] });
	assert.deepEqual(searchFor({ op: 'and', tests: [{ type: 'sentTo', address: 'a@b.com', negate: false }, h('Subject', 'regex', 'x.*y')] }),
		{ op: 'and', terms: [{ headers: ['To', 'Cc', 'Resent-To', 'Resent-Cc'], text: 'a@b.com' }] }, 'and: the searchable tests are enough');
	assert.equal(searchFor({ op: 'or', tests: [h('From', 'domain', 'a.com'), h('Subject', 'regex', 'x.*y')] }), null, 'or: all must be searchable');
	assert.deepEqual(searchFor({ op: 'or', tests: [h('From', 'domain', 'a.com'), h('List-Id', 'contains', '<l.org>')] }),
		{ op: 'or', terms: [{ headers: ['From'], text: 'a.com' }, { headers: ['List-Id'], text: '<l.org>' }] });
	assert.equal(searchFor({ op: 'and', tests: [h('From', 'domain', 'a.com', true)] }), null, 'not: nothing to search for');
	assert.equal(searchFor({ op: 'and', tests: [{ type: 'pattern', pattern: 'x', flags: '', negate: false }] }), null);
});

test('movable: only messages the new rule would deliver', () => {
	const { doc, item } = placeRule(fixture, fromDomain('shop.example.com'), toFolder('Shopping.Deals'), { section: 4, before: 7 });
	assert.equal(doc.items[7], item, 'above the existing shop rule');
	const m = (uid, from, subject = 'Hi') => ({ uid, ...headers({ from: [addr(from)], subject }) });
	assert.deepEqual(movable(doc, item, [
		m('1', 'a@shop.example.com'),
		m('2', 'me@example.com'), // the first rule sends it to the inbox
		m('3', 'b@shop.example.com', 'Beer52'),
		m('4', 'c@notshop.example.com'), // found by the substring search, but no match
	]), ['1', '3']);
	const later = placeRule(fixture, fromDomain('shop.example.com'), toFolder('Shopping.Deals'), { section: 4 });
	assert.deepEqual(movable(later.doc, later.item, [m('1', 'a@shop.example.com')]), [], 'the existing rule catches it first');
});

// --- The dialog (message.min.js) ------------------------------------------------

function dialog() {
	const dom = new JSDOM('<div id="d"></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.eval(bundle);
	const calls = { save: [], create: [], reload: 0, done: 0, can: [], handoff: [], steps: [], candidates: [], move: [], result: null };
	const host = {
		saveResult: () => Promise.resolve({ hash: 'h2' }),
		save(text, hash) { calls.save.push({ text, hash }); return host.saveResult(); },
		reload() { calls.reload++; return Promise.resolve(host.reloadData); },
		createFolder(name) {
			calls.create.push(name);
			window.MailfilterMessage.setFolders([...FOLDERS, name]);
			return Promise.resolve();
		},
		openRules(h) { calls.handoff.push(plain(h)); },
		candidatesResult: () => Promise.resolve({ total: 0, messages: [] }),
		candidates(mbox, uid, search) { calls.candidates.push(plain({ mbox, uid, search })); return host.candidatesResult(); },
		moveResult: () => Promise.resolve({ count: 1 }),
		move(mbox, uids, folder) { calls.move.push(plain({ mbox, uids, folder })); return host.moveResult(); },
		setStep(step) { calls.steps.push(step); },
		setCanSubmit(b) { calls.can.push(b); },
		done(result) { calls.done++; calls.result = result ? plain(result) : null; },
	};
	const el = window.document.getElementById('d');
	const view = window.MailfilterMessage.open(el, host);
	const $ = (s) => el.querySelector(s);
	const settle = () => new Promise((r) => window.setTimeout(r, 25)); // a frame: Preact runs effects after one
	const type = (input, value) => {
		input.value = value;
		input.dispatchEvent(new window.Event('input', { bubbles: true }));
	};
	const choose = (select, value) => {
		select.value = value;
		select.dispatchEvent(new window.Event('change', { bubbles: true }));
	};
	const tick = (key, on = true) => {
		const box = $(`#mf-dialog-${key}`);
		box.checked = on;
		box.dispatchEvent(new window.Event('change', { bubbles: true }));
	};
	const open = async (d) => {
		view.load(d);
		await settle();
	};
	return {
		window, el, view, host, calls, $, settle, type, choose, tick, open,
		canSubmit: () => calls.can[calls.can.length - 1],
		words: () => $('.mf-dialog-words') && $('.mf-dialog-words').textContent,
		section: () => $('#mf-dialog-section'),
	};
}

test('dialog: loading, then the form filled from the message', async () => {
	const d = dialog();
	await d.settle();
	assert.match(d.el.textContent, /Loading/);
	assert.equal(d.canSubmit(), false);
	await d.open(data({ folder: 'Shopping.Shop' }));
	assert.equal(d.$('#mf-dialog-from').checked, true);
	assert.equal(d.$('.mf-dialog-condition-from select').value, '3', 'domain or subdomain of example.com');
	assert.equal(d.$('#mf-dialog-sentTo').checked, false);
	assert.equal(d.$('#mf-dialog-folder').value, 'Shopping/Shop');
	assert.equal(d.section().value, '4');
	assert.match(d.$('.mf-dialog-section-note').textContent, /already has rules for this folder/);
	assert.equal(d.words(), 'From domain or subdomain of example.com → Move to Shopping › Shop');
	assert.equal(d.canSubmit(), true);
	assert.equal(d.$('.mf-dialog-op'), null, 'all/any only with two or more');
	const options = [...d.el.querySelectorAll('#mf-dialog-folders option')].map((o) => o.value);
	assert.ok(options.includes('Café'), 'folder suggestions are decoded');
});

test('dialog: Add rule puts the rule in the matched section, against the hash read', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Shopping.Shop' }));
	await d.view.submit();
	await d.settle();
	assert.equal(d.calls.save.length, 1);
	assert.equal(d.calls.save[0].hash, 'h1');
	const shop = 'to "Maildir/.Shopping.Shop"\n}';
	assert.equal(d.calls.save[0].text, fixture.replace(shop, shop + '\n\nif (/^From:.*@(.*\\.)?example\\.com/)\n{\n  to "Maildir/.Shopping.Shop"\n}'));
	assert.equal(d.calls.create.length, 0, 'the folder exists');
	assert.equal(d.calls.done, 1);
});

test('dialog: several conditions, joined by all or any', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Junk', headers: headers({ listId: 'L <list.example.org>' }) }));
	assert.equal(d.$('#mf-dialog-listId').checked, false);
	assert.equal(d.$('#mf-dialog-from').checked, true);
	d.tick('listId');
	// Choosing what to match ticks the condition.
	d.tick('from', false);
	d.choose(d.$('.mf-dialog-condition-from select'), '0');
	await d.settle();
	assert.equal(d.$('#mf-dialog-from').checked, true);
	assert.equal(d.words(), 'From address is news@mail.example.com and List-Id contains <list.example.org> → Move to Junk');
	d.choose(d.$('.mf-dialog-op'), 'or');
	d.tick('sentTo');
	await d.settle();
	await d.view.submit();
	await d.settle();
	assert.match(d.calls.save[0].text,
		/if \(\/\^From:\.\*news@mail\\\.example\\\.com\/ \|\| hasaddr\("me@example\.org"\) \|\| \/\^List-Id:\.\*<list\\\.example\\\.org>\/\)/);
});

test('dialog: the subject', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Junk', headers: headers({ subject: 'Weekly digest: Café' }) }));
	d.tick('from', false);
	d.type(d.$('.mf-dialog-subject'), 'Weekly digest');
	await d.settle();
	assert.equal(d.$('#mf-dialog-subject').checked, true, 'typing ticks it');
	assert.equal(d.words(), 'Subject contains Weekly digest → Move to Junk');
});

test('dialog: nothing ticked', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Junk' }));
	d.tick('from', false);
	await d.settle();
	assert.equal(d.canSubmit(), false);
	assert.equal(d.words(), null);
	await d.view.submit();
	await d.settle();
	assert.match(d.el.textContent, /Tick at least one condition/);
	assert.equal(d.calls.save.length, 0);
});

test('dialog: the section follows the folder until chosen', async () => {
	const d = dialog();
	await d.open(data());
	assert.equal(d.$('#mf-dialog-folder').value, '', 'a message in the inbox suggests no folder');
	assert.equal(d.canSubmit(), false);
	d.type(d.$('#mf-dialog-folder'), 'News/Weekly');
	await d.settle();
	assert.equal(d.section().value, '3');
	assert.match(d.$('.mf-dialog-section-note').textContent, /related folders/);
	d.type(d.$('#mf-dialog-folder'), 'Office/Work');
	await d.settle();
	assert.equal(d.section().value, '5');
	assert.match(d.$('.mf-dialog-section-note').textContent, /heading matches/);
	d.choose(d.section(), '1');
	d.type(d.$('#mf-dialog-folder'), 'News/Weekly');
	await d.settle();
	assert.equal(d.section().value, '1', 'kept once chosen');
	assert.equal(d.$('.mf-dialog-section-note'), null);
});

test('dialog: no section matches: a new section named after the folder, and the folder created', async () => {
	const d = dialog();
	await d.open(data());
	d.type(d.$('#mf-dialog-folder'), 'Hobbies/Café');
	await d.settle();
	assert.equal(d.section().value, 'new');
	assert.equal(d.$('.mf-dialog-section-name').value, 'Hobbies');
	assert.match(d.$('.mf-dialog-section-note').textContent, /No section matches/);
	assert.match(d.el.textContent, /no folder “Hobbies\/Café” yet/);
	d.type(d.$('.mf-dialog-section-name'), 'Pastimes');
	await d.settle();
	await d.view.submit();
	await d.settle();
	assert.deepEqual(d.calls.create, ['Hobbies.Caf&AOk-']);
	assert.ok(d.calls.save[0].text.endsWith('\n\n# Pastimes\n\nif (/^From:.*@(.*\\.)?example\\.com/)\n{\n  to "Maildir/.Hobbies.Caf&AOk-"\n}\n'));
});

test('dialog: a new section needs a name', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Junk' }));
	d.choose(d.section(), 'new');
	await d.settle();
	d.type(d.$('.mf-dialog-section-name'), ' ');
	await d.settle();
	assert.equal(d.canSubmit(), false);
	await d.view.submit();
	await d.settle();
	assert.match(d.el.textContent, /Enter a name for the new section/);
});

test('dialog: if the rules changed, they are reloaded and the input kept', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Junk' }));
	d.choose(d.section(), '3');
	d.choose(d.$('.mf-dialog-condition-from select'), '3'); // domain or subdomain of example.com
	const e = new d.window.Error('Your rules were changed somewhere else.');
	e.conflict = true;
	d.host.saveResult = () => Promise.reject(e);
	d.host.reloadData = data({ folder: 'Junk', rules: '# Fresh\n', hash: 'h9' });
	await d.view.submit();
	await d.settle();
	assert.equal(d.calls.reload, 1);
	assert.equal(d.calls.done, 0);
	assert.match(d.el.textContent, /changed somewhere else/);
	assert.equal(d.$('.mf-dialog-condition-from select').value, '3');
	assert.equal(d.section().value, 'new', 'the section is chosen again');

	d.host.saveResult = () => Promise.resolve({ hash: 'h10' });
	await d.view.submit();
	await d.settle();
	assert.equal(d.calls.save[1].hash, 'h9');
	assert.equal(d.calls.save[1].text, '# Fresh\n\n# Junk\n\nif (/^From:.*@(.*\\.)?example\\.com/)\n{\n  to "Maildir/.Junk"\n}\n');
	assert.equal(d.calls.done, 1);
});

test('dialog: other save errors are shown', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Junk' }));
	d.host.saveResult = () => Promise.reject(new d.window.Error('Not saved: maildrop rejected the rules.'));
	await d.view.submit();
	await d.settle();
	assert.match(d.$('.mf-dialog-error').textContent, /maildrop rejected/);
	assert.equal(d.calls.done, 0);
	assert.equal(d.canSubmit(), true, 'can try again');
});

test('dialog: the submit button for Enter is hidden even from skins that style buttons', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Shopping.Shop' }));
	const submit = d.$('button[type=submit]');
	assert.ok(submit.hidden);
	assert.ok(submit.classList.contains('mf-implicit-submit'));
	assert.equal(submit.getAttribute('aria-hidden'), 'true');
	const css = readFileSync(new URL('../mailfilter.css', import.meta.url), 'utf8');
	assert.match(css, /\.mf-implicit-submit \{ display: none !important; \}/);
});

test('dialog: Open in rules editor hands over the rule and the placed text', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Shopping.Shop' }));
	d.$('.mf-dialog-open-rules').click();
	const [h] = d.calls.handoff;
	assert.equal(h.rule, 'if (/^From:.*@(.*\\.)?example\\.com/)\n{\n  to "Maildir/.Shopping.Shop"\n}');
	assert.equal(h.hash, 'h1');
	assert.equal(h.text, addRule(fixture, fromDomainOrSub('example.com'), toFolder('Shopping.Shop'), { section: 4 }).text);
	assert.ok(h.text.slice(h.offset).startsWith(h.rule));
	assert.equal(d.calls.save.length, 0);
});

test('dialog: rules it cannot read: no Add rule, but Open in rules editor works', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Junk', rules: 'xfilter "reformail -A x"\n' }));
	assert.match(d.$('.mf-dialog-unsupported').textContent, /can't place rules in your file/);
	assert.equal(d.section(), null);
	assert.equal(d.canSubmit(), false);
	d.$('.mf-dialog-open-rules').click();
	assert.deepEqual(d.calls.handoff, [{ rule: 'if (/^From:.*@(.*\\.)?example\\.com/)\n{\n  to "Maildir/.Junk"\n}' }]);
});

test('dialog: where the rules send the message now', async () => {
	const d = dialog();
	await d.open(data({ headers: headers({ from: [addr('deals@shop.example.com')] }) }));
	assert.equal(d.$('.mf-dialog-now').textContent,
		'Your rules move this message to Shopping › Shop, with the rule “From domain is shop.example.com” (section Shopping).');

	const e = dialog();
	await e.open(data({ headers: headers({ from: [addr('deals@shop.example.com')], subject: 'Beer52' }) }));
	assert.match(e.$('.mf-dialog-now').textContent, /move this message to Shopping › Beer 52, with the rule “From domain is shop\.example\.com” › “Subject contains Beer52”/);

	const f = dialog();
	await f.open(data());
	assert.equal(f.$('.mf-dialog-now').textContent, 'No rule matches this message, so it stays in your Inbox.');

	const g = dialog();
	await g.open(data({ rules: 'if (/^Subject:.*x/:b)\n{\n  exit\n}\n' }));
	assert.match(g.$('.mf-dialog-now').textContent, /stays in your Inbox\.1 rule before that can't be checked here/);
});

test('dialog: an earlier rule that would catch the message first, and moving above it', async () => {
	const d = dialog();
	await d.open(data({ headers: headers({ from: [addr('deals@shop.example.com')] }) }));
	d.type(d.$('#mf-dialog-folder'), 'Shopping/Deals');
	await d.settle();
	assert.equal(d.section().value, '4');
	const warning = d.$('.mf-dialog-warning');
	assert.equal(warning.querySelector('p').textContent.replace(/\s+/g, ' ').trim(),
		'An earlier rule would still catch this message first: the rule “From domain is shop.example.com” (section Shopping) '
		+ 'would move it to Shopping › Shop. The new rule would never see mail like it.');
	d.$('.mf-dialog-move-above').click();
	await d.settle();
	assert.equal(d.$('.mf-dialog-warning'), null);
	assert.match(d.$('.mf-dialog-section-note').textContent, /Above the earlier rule/);
	await d.view.submit();
	await d.settle();
	const rule = 'if (/^From:.*@(.*\\.)?example\\.com/)\n{\n  to "Maildir/.Shopping.Deals"\n}\n\n';
	assert.equal(d.calls.save[0].text, fixture.replace('if (/^From:.*@shop\\.example\\.com/)\n{\n  if', rule + 'if (/^From:.*@shop\\.example\\.com/)\n{\n  if'));

	// Changing the folder goes back to choosing the section from it.
	const e = dialog();
	await e.open(data({ headers: headers({ from: [addr('deals@shop.example.com')] }) }));
	e.type(e.$('#mf-dialog-folder'), 'Shopping/Deals');
	await e.settle();
	e.$('.mf-dialog-move-above').click();
	await e.settle();
	e.type(e.$('#mf-dialog-folder'), 'Shopping/Deals2');
	await e.settle();
	assert.ok(e.$('.mf-dialog-warning'));
});

test('dialog: a rule that does not match the message itself', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Junk' }));
	d.tick('from', false);
	d.type(d.$('.mf-dialog-subject'), 'Not in this subject');
	await d.settle();
	assert.equal(d.$('.mf-dialog-warning').textContent, "This rule doesn't match this message itself.");
	assert.equal(d.canSubmit(), true, 'still allowed');
});

test('dialog: earlier rules that cannot be checked', async () => {
	const d = dialog();
	await d.open(data({ folder: 'Junk', rules: 'if (/^Subject:.*x/:b)\n{\n  exit\n}\n' }));
	assert.match(d.$('.mf-dialog-shadow-unknown').textContent, /1 rule before the new rule can't be checked here/);
});

test('dialog: after adding, move this message and others the rule applies to', async () => {
	const d = dialog();
	await d.open(data({ mbox: 'INBOX', uid: '42', headers: headers({ from: [addr('deals@shop.example.com')] }) }));
	d.type(d.$('#mf-dialog-folder'), 'Shopping/Deals');
	await d.settle();
	d.$('.mf-dialog-move-above').click();
	await d.settle();
	let found;
	d.host.candidatesResult = () => new Promise((r) => { found = r; });
	await d.view.submit();
	await d.settle();
	assert.equal(d.calls.save.length, 1);
	assert.equal(d.calls.done, 0, 'still open');
	assert.deepEqual(d.calls.steps, ['move']);
	assert.deepEqual(d.calls.candidates, [{ mbox: 'INBOX', uid: '42', search: { op: 'and', terms: [{ headers: ['From'], text: 'example.com' }] } }]);
	assert.match(d.el.textContent, /Rule added\./);
	assert.equal(d.$('#mf-dialog-move-this').checked, true);
	assert.match(d.$('label[for=mf-dialog-move-this]').textContent, /Move this message to Shopping › Deals/);
	assert.match(d.el.textContent, /Looking for other messages in Inbox/);
	assert.equal(d.canSubmit(), true);

	const m = (uid, from) => ({ uid, ...headers({ from: [addr(from)] }) });
	found({ total: 3, messages: [m('7', 'a@shop.example.com'), m('8', 'me@example.com'), m('9', 'b@shop.example.com')] });
	await d.settle();
	assert.match(d.$('label[for=mf-dialog-move-others]').textContent, /^Also move the 2 other messages in Inbox that match this rule$/);
	assert.equal(d.$('#mf-dialog-move-others').checked, true, 'ticked at first');
	await d.settle();
	await d.view.submit();
	await d.settle();
	assert.deepEqual(d.calls.move, [{ mbox: 'INBOX', uids: ['42', '7', '9'], folder: 'Shopping.Deals' }]);
	assert.deepEqual(d.calls.result, { moved: 3, current: true });
});

test('dialog: after adding, only the others, and nothing ticked', async () => {
	const d = dialog();
	await d.open(data({ mbox: 'INBOX', uid: '42', folder: '', headers: headers({ from: [addr('x@new.example')] }) }));
	d.type(d.$('#mf-dialog-folder'), 'Junk');
	await d.settle();
	d.host.candidatesResult = () => Promise.resolve({ total: 450, messages: [{ uid: '5', ...headers({ from: [addr('y@new.example')] }) }] });
	await d.view.submit();
	await d.settle();
	assert.match(d.el.textContent, /Only the newest 1 of 450 possible matches were checked/);
	assert.equal(d.$('label[for=mf-dialog-move-others]').textContent, 'Also move the other message in Inbox that matches this rule');
	d.$('#mf-dialog-move-others').click();
	d.$('#mf-dialog-move-this').click();
	await d.settle();
	assert.equal(d.canSubmit(), false, 'nothing ticked');
	d.$('#mf-dialog-move-others').click();
	await d.settle();
	await d.view.submit();
	await d.settle();
	assert.deepEqual(d.calls.move, [{ mbox: 'INBOX', uids: ['5'], folder: 'Junk' }]);
	assert.deepEqual(d.calls.result, { moved: 1, current: false });
});

test('dialog: after adding, no others found, a search error, a move error', async () => {
	const d = dialog();
	await d.open(data({ mbox: 'INBOX', uid: '42', folder: '' }));
	d.type(d.$('#mf-dialog-folder'), 'Junk');
	await d.settle();
	await d.view.submit();
	await d.settle();
	assert.match(d.el.textContent, /No other messages in Inbox match this rule\./);
	d.host.moveResult = () => Promise.reject(new d.window.Error('The messages could not be moved.'));
	await d.view.submit();
	await d.settle();
	assert.match(d.$('.mf-dialog-error').textContent, /could not be moved/);
	assert.equal(d.calls.done, 0);

	const e = dialog();
	await e.open(data({ mbox: 'INBOX', uid: '42', folder: '' }));
	e.type(e.$('#mf-dialog-folder'), 'Junk');
	await e.settle();
	e.host.candidatesResult = () => Promise.reject(new e.window.Error('Could not look for other messages like this one.'));
	await e.view.submit();
	await e.settle();
	assert.match(e.el.textContent, /Could not look for other messages/);
	assert.equal(e.$('#mf-dialog-move-this').checked, true, 'this message can still be moved');
});

test('dialog: a message already in the rule\'s folder: nothing to move', async () => {
	const d = dialog();
	await d.open(data({ mbox: 'Junk', uid: '42', folder: 'Junk' }));
	await d.view.submit();
	await d.settle();
	assert.equal(d.calls.done, 1);
	assert.deepEqual(d.calls.result, { moved: 0 });
	assert.deepEqual(d.calls.candidates, []);
});

test('dialog: a load error is shown', async () => {
	const d = dialog();
	d.view.fail('Could not read this message.');
	await d.settle();
	assert.match(d.$('[role=alert]').textContent, /Could not read this message/);
});

// --- mail.js ---------------------------------------------------------------------

// A stand-in for rcmail and the jQuery UI dialog it opens.
function mail(env = {}) {
	const dom = new JSDOM('<body></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://mail.example/' });
	const { window } = dom;
	window.eval(bundle);
	const commands = {};
	const handlers = {};
	const listHandlers = {};
	const requests = [];
	const visited = [];
	const inserted = [];
	const commanded = [];
	const listed = [];
	const framed = [];
	const tree = new Map([['INBOX', {}], ['Shopping', {}]]);
	let selection = null;
	let dialog = null;
	const on = (map) => (name, fn) => { (map[name] = map[name] || []).push(fn); };
	const fire = (name, args) => (handlers[name] || []).forEach((fn) => fn(args));
	window.rcmail = {
		env: {
			task: 'mail', action: '', mailbox: 'INBOX', mailfilter_rules_url: '/rules', delimiter: '.',
			mailboxes: { INBOX: {}, Shopping: {}, 'Shopping.Shop': {}, Work: {} },
			mailboxes_list: ['INBOX', 'Shopping', 'Shopping.Shop', 'Work'],
			...env,
		},
		addEventListener: on(handlers),
		register_command: (name, fn, enabled) => { commands[name] = { fn, enabled }; },
		enable_command: (name, enabled) => { commands[name].enabled = enabled; },
		gettext: (s) => s,
		set_busy: () => 1,
		message_list: env.action === 'show' ? null : {
			get_single_selection: () => selection,
			addEventListener: on(listHandlers),
		},
		get_message_mailbox: () => 'Lists',
		http_get: (action, params) => { requests.push({ action, params, method: 'GET' }); },
		http_post: (action, params) => { requests.push({ action, params, method: 'POST' }); },
		location_href: (url) => visited.push(url),
		list_mailbox: (mbox, page) => listed.push([mbox, page]),
		show_contentframe: (show) => framed.push(show),
		command: (...args) => { commanded.push(args.slice(0, 2)); return false; },
		// Roundcube's folder list widget, as far as mail.js uses it.
		treelist: {
			insert: (node, parent, sort) => {
				const li = window.document.createElement('li');
				li.innerHTML = node.html;
				tree.set(node.id, li);
				inserted.push({ id: node.id, html: node.html, classes: node.classes, virtual: node.virtual, parent, sort });
			},
			get_item: (id) => tree.get(id) || null,
		},
		show_popup_dialog: (body, title, buttons, options) => {
			window.document.body.appendChild(body);
			const add = window.document.createElement('button');
			add.className = buttons[0]['class'];
			add.disabled = buttons[0].disabled;
			add.textContent = buttons[0].text;
			const cancel = window.document.createElement('button');
			cancel.className = buttons[1]['class'];
			cancel.textContent = buttons[1].text;
			dialog = {
				body, title, buttons, options, add, closed: false,
				set: {},
				dialog: (cmd, key, value) => {
					if (cmd === 'close') { dialog.closed = true; options.close(); }
					if (cmd === 'option') dialog.set[key] = value;
					if (cmd === 'widget') return { outerHeight: () => 300 }; // title bar and buttons: 300 - 200
				},
				height: () => 200,
				cancel,
				parent: () => ({
					find: (sel) => {
						const el = sel === '.mf-dialog-add' ? add : sel === '.mf-dialog-cancel' ? cancel : null;
						const self = {
							prop: (k, v) => { if (el) el[k] = v; },
							text: (t) => { if (el) el.textContent = t; },
							// As in Elastic: Bootstrap's button() plugin, which
							// replaces jQuery UI's and returns the jQuery object for
							// any argument (so button('instance') is truthy).
							button: () => self,
							data: () => undefined,
							toggleClass: (c, on) => { if (el) for (const x of c.split(' ')) el.classList.toggle(x, on); },
							attr: (k, v) => { if (el) el.setAttribute(k, v); },
						};
						return self;
					},
				}),
				remove: () => body.remove(),
			};
			return dialog;
		},
	};
	window.eval(mailjs);
	fire('init');
	const settle = () => new Promise((r) => window.setTimeout(r, 25));
	const cmd = () => commands['plugin.mailfilter.createrule'];
	return {
		window, cmd, requests, visited, fire, settle, inserted, commanded, tree, listed, framed,
		dialog: () => dialog,
		select: (uid) => { selection = uid; (listHandlers.select || []).forEach((fn) => fn()); },
	};
}

test('mail.js: the button is enabled with one message selected', () => {
	const m = mail();
	assert.equal(m.cmd().enabled, false);
	m.select('42');
	assert.equal(m.cmd().enabled, true);
	m.select(null);
	assert.equal(m.cmd().enabled, false);
});

test('mail.js: in the message view, the button is for that message', () => {
	const m = mail({ action: 'show', uid: '7', mailbox: 'Work' });
	assert.equal(m.cmd().enabled, true);
	m.cmd().fn();
	assert.deepEqual(plain(m.requests[0]), { action: 'plugin.mailfilter.message', params: { _uid: '7', _mbox: 'Work' }, method: 'GET' });
});

test('mail.js: open, load, add a rule, close', async () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	assert.equal(m.dialog().title, 'mailfilter.createrule');
	assert.deepEqual(plain(m.requests[0].params), { _uid: '42', _mbox: 'Lists' });
	assert.equal(m.dialog().add.disabled, true);

	m.fire('plugin.mailfilter_message', data({ folder: 'Shopping.Shop' }));
	await m.settle();
	assert.equal(m.dialog().add.disabled, false);
	m.dialog().buttons[0].click();
	await m.settle();
	assert.equal(m.requests[1].action, 'plugin.mailfilter.addrule');
	assert.equal(m.requests[1].method, 'POST');
	assert.equal(m.requests[1].params._hash, 'h1');
	assert.match(m.requests[1].params._rules, /\(\.\*\\\.\)\?example\\\.com\/\)\n\{\n {2}to "Maildir\/\.Shopping\.Shop"/);

	m.fire('plugin.mailfilter_saved', { hash: 'h2' });
	await m.settle();
	assert.equal(m.dialog().closed, true);
	assert.equal(m.dialog().body.isConnected, false);
});

test('mail.js: the dialog fits its content once loaded, up to the window height', async () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	Object.defineProperty(m.dialog().body, 'offsetHeight', { configurable: true, get: () => 450 });
	m.window.innerWidth = 1024;
	m.window.innerHeight = 800;
	m.fire('plugin.mailfilter_message', data({ folder: 'Junk' }));
	await m.settle();
	await m.settle();
	assert.equal(m.dialog().set.height, 450 + 100 + 2);
	assert.equal(m.dialog().set.position.my, 'center');

	const n = mail();
	n.select('42');
	n.cmd().fn();
	Object.defineProperty(n.dialog().body, 'offsetHeight', { configurable: true, get: () => 450 });
	n.window.innerWidth = 1024;
	n.window.innerHeight = 500;
	n.fire('plugin.mailfilter_message', data({ folder: 'Junk' }));
	await n.settle();
	await n.settle();
	assert.equal(n.dialog().set.height, 460, 'the window height less 40');
});

test('mail.js: a missing folder is created through the server first', async () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	m.fire('plugin.mailfilter_message', data());
	await m.settle();
	const input = m.dialog().body.querySelector('#mf-dialog-folder');
	input.value = 'Brand New';
	input.dispatchEvent(new m.window.Event('input', { bubbles: true }));
	await m.settle();
	m.dialog().buttons[0].click();
	await m.settle();
	assert.deepEqual(plain(m.requests[1]), { action: 'plugin.mailfilter.createfolder', params: { _folder: 'Brand New' }, method: 'POST' });
	m.fire('plugin.mailfilter_folders', { folders: [...FOLDERS, 'Brand New'] });
	await m.settle();
	assert.equal(m.requests[2].action, 'plugin.mailfilter.addrule');
});

test('mail.js: a created folder, and its parents, appear in the folder list', () => {
	const m = mail();
	m.fire('plugin.mailfilter_folders', {
		folders: [...FOLDERS, 'Shopping.Cheese', 'Hobbies', 'Hobbies.Caf&AOk-'],
		created: [
			{ id: 'Hobbies', name: 'Hobbies', parent: null, virtual: true },
			{ id: 'Hobbies.Caf&AOk-', name: 'Café', parent: 'Hobbies', virtual: false },
		],
	});
	m.fire('plugin.mailfilter_folders', {
		folders: [],
		created: [
			{ id: 'Shopping', name: 'Shopping', parent: null, virtual: false },
			{ id: 'Shopping.Cheese', name: 'Cheese', parent: 'Shopping', virtual: false },
		],
	});
	assert.deepEqual(plain(m.inserted), [
		{ id: 'Hobbies', html: '<a>Hobbies</a>', classes: ['mailbox', 'virtual'], virtual: true, parent: null, sort: 'mailbox' },
		{ id: 'Hobbies.Caf&AOk-', html: '<a href="./?_task=mail&amp;_mbox=Hobbies.Caf%26AOk-" rel="Hobbies.Caf&amp;AOk-">Café</a>',
			classes: ['mailbox'], virtual: false, parent: 'Hobbies', sort: 'mailbox' },
		{ id: 'Shopping.Cheese', html: '<a href="./?_task=mail&amp;_mbox=Shopping.Cheese" rel="Shopping.Cheese">Cheese</a>',
			classes: ['mailbox'], virtual: false, parent: 'Shopping', sort: 'mailbox' },
	], 'existing folders are left alone');
	// Clicking the new folder lists it, as Roundcube's own links do.
	const link = m.tree.get('Shopping.Cheese').querySelector('a');
	assert.equal(link.onclick.call(link, {}), false);
	assert.deepEqual(plain(m.commanded), [['list', 'Shopping.Cheese']]);
	// And "Move to" menus offer them.
	const env = m.window.rcmail.env;
	assert.deepEqual(plain(env.mailboxes_list), ['INBOX', 'Shopping', 'Shopping.Shop', 'Shopping.Cheese', 'Work', 'Hobbies', 'Hobbies.Caf&AOk-']);
	assert.deepEqual(plain(env.mailboxes['Hobbies.Caf&AOk-']), { id: 'Hobbies.Caf&AOk-', name: 'Café', virtual: false });
});

test('mail.js: after adding, find and move messages, then refresh the list', async () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	m.fire('plugin.mailfilter_message', data({ mbox: 'INBOX', uid: '42', folder: '', headers: headers({ from: [addr('x@new.example')] }) }));
	await m.settle();
	const input = m.dialog().body.querySelector('#mf-dialog-folder');
	input.value = 'Junk';
	input.dispatchEvent(new m.window.Event('input', { bubbles: true }));
	await m.settle();
	m.dialog().buttons[0].click();
	await m.settle();
	m.fire('plugin.mailfilter_saved', { hash: 'h2' });
	await m.settle();
	assert.equal(m.dialog().closed, false);
	assert.equal(m.dialog().add.textContent, 'mailfilter.move');
	assert.equal(m.dialog().cancel.textContent, 'close');
	const search = m.requests.at(-1);
	assert.equal(search.action, 'plugin.mailfilter.candidates');
	assert.deepEqual(JSON.parse(search.params._search), { op: 'and', terms: [{ headers: ['From'], text: 'new.example' }] });
	assert.equal(search.params._mbox, 'INBOX');
	m.fire('plugin.mailfilter_candidates', { total: 1, messages: [{ uid: '5', ...headers({ from: [addr('y@new.example')] }) }] });
	await m.settle();
	await m.settle();
	m.dialog().buttons[0].click();
	await m.settle();
	assert.deepEqual(plain(m.requests.at(-1)), { action: 'plugin.mailfilter.move', params: { _mbox: 'INBOX', _uids: '42,5', _folder: 'Junk' }, method: 'POST' });
	m.fire('plugin.mailfilter_moved', { count: 2 });
	await m.settle();
	assert.equal(m.dialog().closed, true);
	assert.deepEqual(m.framed, [false], 'the moved message is no longer shown');
	assert.deepEqual(m.listed, [['INBOX', 1]]);
});

test('mail.js: a conflict reloads the rules', async () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	m.fire('plugin.mailfilter_message', data({ folder: 'Junk' }));
	await m.settle();
	m.dialog().buttons[0].click();
	await m.settle();
	m.fire('plugin.mailfilter_save_error', { conflict: true, message: 'Your rules were changed somewhere else.' });
	await m.settle();
	assert.equal(m.requests[2].action, 'plugin.mailfilter.message', 'asked for the rules again');
	m.fire('plugin.mailfilter_message', data({ folder: 'Junk', hash: 'h5' }));
	await m.settle();
	assert.match(m.dialog().body.textContent, /changed somewhere else/);
	assert.equal(m.dialog().closed, false);
});

test('mail.js: Open in rules editor stores the rule and goes to the rules page', async () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	m.fire('plugin.mailfilter_message', data({ folder: 'Junk' }));
	await m.settle();
	m.dialog().body.querySelector('.mf-dialog-open-rules').click();
	const stored = JSON.parse(m.window.sessionStorage.getItem('mailfilter.pendingRule'));
	assert.match(stored.rule, /to "Maildir\/\.Junk"/);
	assert.equal(stored.hash, 'h1');
	assert.deepEqual(m.visited, ['/rules']);
	assert.equal(m.dialog().closed, true);
});

test('mail.js: an error loading the message is shown in the dialog', async () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	m.fire('plugin.mailfilter_message_error', { message: 'Could not read this message.' });
	await m.settle();
	assert.match(m.dialog().body.textContent, /Could not read this message/);
});

test('mail.js: only one dialog at a time', () => {
	const m = mail();
	m.select('42');
	m.cmd().fn();
	m.cmd().fn();
	assert.equal(m.requests.length, 1);
});

// --- The rules page picking up a handed-over rule (client.js) --------------------

function rulesPage(text, hash, pending, { withEditor = true } = {}) {
	const dom = new JSDOM('<form id="mailfilter-form"><textarea id="mailfilter-rules"></textarea>'
		+ `<input type="hidden" name="_hash" value="${hash}"></form>`,
	{ runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://mail.example/rules' });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	if (withEditor) window.eval(editorBundle);
	const doc = window.document;
	doc.getElementById('mailfilter-rules').value = text;
	if (pending) window.sessionStorage.setItem('mailfilter.pendingRule', JSON.stringify(pending));
	const commands = {};
	const handlers = {};
	const messages = [];
	window.rcmail = {
		env: { action: 'plugin.mailfilter.rules' },
		gui_objects: { mailfilterform: doc.getElementById('mailfilter-form'), mailfilterrules: doc.getElementById('mailfilter-rules') },
		addEventListener: (name, fn) => { handlers[name] = fn; },
		register_command: (name, fn, enabled) => { commands[name] = { fn, enabled }; },
		enable_command: (...args) => {
			const enabled = args.pop();
			for (const name of args) commands[name] = { ...commands[name], enabled };
		},
		display_message: (t, type) => messages.push([t, type]),
		gettext: (s) => s,
		set_busy: () => {},
		goto_url: () => {},
	};
	window.eval(clientjs);
	handlers.init();
	const code = () => {
		const cm = doc.querySelector('.cm-content');
		return cm ? [...doc.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n') : doc.getElementById('mailfilter-rules').value;
	};
	return { window, doc, commands, messages, code, textarea: doc.getElementById('mailfilter-rules') };
}

test('rules page: a handed-over rule goes where the dialog placed it, unsaved', () => {
	const added = addRule(fixture, fromDomain('x.example'), toFolder('Shopping.X'), { section: 4 });
	const p = rulesPage(fixture, 'h1', { rule: 'if (/x/)\n{\n  exit\n}', text: added.text, offset: added.offset, hash: 'h1' });
	assert.equal(p.textarea.value, added.text);
	assert.equal(p.commands['plugin.mailfilter.save'].enabled, true, 'unsaved');
	assert.deepEqual(p.messages, [['mailfilter.ruleplaced', 'notice']]);
	assert.equal(p.window.sessionStorage.getItem('mailfilter.pendingRule'), null, 'used once');
	assert.equal(p.doc.querySelector('.mailfilter-tab[aria-selected=true]').textContent.trim(), 'Code', 'shown in the code');
});

test('rules page: if the file changed, the rule goes at the end', () => {
	const p = rulesPage('# Mine\n\n\n', 'h2', { rule: '# New\n\nif (/x/)\n{\n  exit\n}', text: 'stale', offset: 3, hash: 'h1' });
	assert.equal(p.textarea.value, '# Mine\n\n# New\n\nif (/x/)\n{\n  exit\n}\n');
});

test('rules page: without the editor, the textarea gets the rule', () => {
	const p = rulesPage('', 'h1', { rule: 'if (/x/)\n{\n  exit\n}' }, { withEditor: false });
	assert.equal(p.textarea.value, 'if (/x/)\n{\n  exit\n}\n');
	assert.equal(p.commands['plugin.mailfilter.save'].enabled, true);
});

test('rules page: nothing handed over, nothing changed', () => {
	const p = rulesPage(fixture, 'h1', null);
	assert.equal(p.textarea.value, fixture);
	assert.deepEqual(p.messages, []);
});
