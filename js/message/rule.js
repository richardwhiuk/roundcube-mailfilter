// Building a rule from a message: the conditions on offer (from its
// headers), and the rule's text. The logic of the "Create rule" dialog,
// kept apart from the view for testing.

import { testProblem, conditionText, actionText } from '../visual/model.js';
import { MATCH_LABELS, testParts, actionParts, joinWord } from '../visual/labels.js';

/** The domain of an email address, lower-cased ('' if there is none). */
export function domainOf(address) {
	const at = (address || '').lastIndexOf('@');
	return at < 0 ? '' : address.slice(at + 1).trim().toLowerCase();
}

/**
 * The folder to suggest: the message's own folder ('' is the inbox, null
 * unknown) unless that is the inbox, where new mail lands anyway.
 */
export function suggestedFolder(folder) {
	return folder ? folder : null;
}

// Second-level labels under country codes that are registries, not
// organisations ("co.uk", "com.au"): never offered as a domain to match.
const REGISTRY_LABELS = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ltd', 'plc', 'me', 'ne', 'or', 'gv', 'nhs', 'sch']);

function isRegistry(domain) {
	const labels = domain.split('.');
	return labels.length === 2 && labels[1].length === 2 && REGISTRY_LABELS.has(labels[0]);
}

/** A domain and the domains above it, most specific first ("a.b.com" -> ["a.b.com", "b.com"]). */
export function domainAndParents(domain) {
	const labels = domain.split('.');
	const out = [];
	for (let i = 0; i <= labels.length - 2; i++) {
		const d = labels.slice(i).join('.');
		if (!isRegistry(d)) out.push(d);
	}
	return out;
}

const valid = (test) => !testProblem(test);
const header = (name, match, value) => ({ type: 'header', header: name, match, value, negate: false });

// The matches offered for an address header: the address, its domain, and
// "domain or subdomain of" the domain and each domain above it.
function addressOptions(name, address) {
	const options = [];
	const add = (test) => {
		if (valid(test)) options.push({ label: `${MATCH_LABELS[test.match]} ${test.value}`, test });
	};
	add(header(name, 'address', address));
	const domain = domainOf(address);
	if (domain) {
		add(header(name, 'domain', domain));
		for (const d of domainAndParents(domain)) add(header(name, 'domainOrSub', d));
	}
	return options;
}

// Apple's Hide My Email relay.
const isRelay = (address) => /privaterelay\.appleid\.com$/i.test(address || '');

const sameAddress = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * The conditions the dialog offers for a message, as rows: [{ key, label,
 * options: [{ label, test }], choice (index of the option chosen at first),
 * ticked (at first) }]. The subject row has `subject` (the text to start
 * with) instead of options.
 */
export function suggestions(headers) {
	const rows = [];
	const from = headers.from[0] && headers.from[0].address.toLowerCase();

	if (from) {
		const options = addressOptions('From', from);
		// "Domain or subdomain of" the highest-level domain (bar.com for
		// news@foo.bar.com): the options list domains above last.
		let choice = options.map((o) => o.test.match).lastIndexOf('domainOrSub');
		if (choice < 0) choice = Math.max(options.findIndex((o) => o.test.match === 'domain'), 0);
		if (options.length) rows.push({ key: 'from', label: 'From', options, choice });
	}

	// Every To and Cc address, not only the user's own: forwarding services
	// (such as Apple's Hide My Email) give each sender its own address.
	const sentTo = [];
	for (const a of [...headers.to, ...headers.cc]) {
		const address = a.address.toLowerCase();
		const test = { type: 'sentTo', address, negate: false };
		if (valid(test) && !sentTo.some((o) => o.test.address === address)) sentTo.push({ label: address, test });
	}
	if (sentTo.length) {
		// A relay address if there is one, else the first that isn't the sender.
		const relay = sentTo.findIndex((o) => isRelay(o.test.address));
		const notFrom = sentTo.findIndex((o) => !sameAddress(o.test.address, from));
		rows.push({ key: 'sentTo', label: 'Sent to', options: sentTo, choice: relay >= 0 ? relay : Math.max(notFrom, 0) });
	}

	// The list's identifier: "Name <list.example.org>" -> "<list.example.org>".
	const listId = headers.listId.trim();
	if (listId) {
		const m = /<[^<>\s]+>/.exec(listId);
		const value = m ? m[0] : listId;
		const test = header('List-Id', 'contains', value);
		if (valid(test)) rows.push({ key: 'listId', label: 'Mailing list', options: [{ label: `is ${value.replace(/^<|>$/g, '')}`, test }], choice: 0 });
	}

	// Reply-To and Sender, when they say something From doesn't (common
	// with bulk-mail services).
	for (const [key, label, name, list] of [['replyTo', 'Reply-To', 'Reply-To', headers.replyTo], ['sender', 'Sender', 'Sender', headers.sender]]) {
		const address = list[0] && list[0].address.toLowerCase();
		if (address && !sameAddress(address, from)) {
			const options = addressOptions(name, address);
			if (options.length) rows.push({ key, label, options, choice: 0 });
		}
	}

	// maildrop matches the subject decoded (see matcher.js), so the text
	// shown is the text to match.
	const subject = headers.subject.trim();
	if (subject) rows.push({ key: 'subject', label: 'Subject contains', subject, choice: 0 });

	// Tick the most telling condition. Mail through Apple's Hide My Email
	// comes from and to relay addresses: the address it was sent to is the
	// one that identifies the sender. Otherwise, the sender's domain. (The
	// mailing list is offered, but rarely turned out to be the right
	// choice.)
	const relayed = (from && isRelay(from)) || [...headers.to, ...headers.cc].some((a) => isRelay(a.address));
	const first = (relayed && rows.find((r) => r.key === 'sentTo')) || rows.find((r) => r.key === 'from') || rows.find((r) => r.key === 'sentTo');
	for (const r of rows) r.ticked = r === first;
	return rows;
}

/** The test a row stands for, given the option chosen or the subject text. */
export function rowTest(row, choice, subject) {
	if (row.key === 'subject') return header('Subject', 'contains', subject.trim());
	return row.options[choice].test;
}

/** The rule as text: "if (...)\n{\n  to ...\n}". */
export function ruleText(condition, action) {
	return `if (${conditionText(condition)})\n{\n  ${actionText(action)}\n}`;
}

/** A condition in words: "From domain is example.com and Sent to a@b.com". */
export function conditionWords(condition) {
	return condition.tests.map((t) => testParts(t).map((p) => p.text).join(' ')).join(` ${joinWord(condition)} `);
}

/** An action in words: "Move to Shopping › Offers". */
export function actionWords(action) {
	const a = actionParts(action);
	return a.verb + (a.target ? ' ' + a.target : '');
}

/** The rule in words: "From domain is example.com → Move to Shopping › Offers". */
export function ruleWords(condition, action) {
	return `${conditionWords(condition)} → ${actionWords(action)}`;
}
