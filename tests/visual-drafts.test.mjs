// Tests for js/visual/drafts.js: the rule form's logic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	folderToInput, folderFromInput, folderInputProblem, matchOptions, changeField, fieldOf,
	draftFromRule, draftProblems, conditionFromDraft, actionFromDraft, blankDraft, subrulesAction,
} from '../js/visual/drafts.js';
import { readVisual, patternFor } from '../js/visual/model.js';

test('folder input', () => {
	assert.equal(folderToInput(''), 'Inbox');
	assert.equal(folderToInput('Shopping.Beer 52'), 'Shopping/Beer 52');
	assert.equal(folderFromInput(' Shopping / Beer 52 '), 'Shopping.Beer 52');
	assert.equal(folderFromInput('inbox'), '');
	assert.equal(folderInputProblem('Inbox'), null);
	assert.equal(folderInputProblem('Shopping/Beer 52'), null);
	assert.match(folderInputProblem(''), /Enter a folder/);
	assert.match(folderInputProblem('Shopping.Beer'), /dot/);
	assert.match(folderInputProblem('Shopping//Beer'), /Use \//);
	assert.match(folderInputProblem('A/"B"'), /cannot contain/);
});

test('matches offered depend on the field', () => {
	const from = { type: 'header', header: 'From', match: 'domain', value: '', negate: false };
	assert.deepEqual(matchOptions(from).map(([m]) => m), ['domain', 'domainOrSub', 'subdomain', 'address', 'contains', 'regex']);
	assert.ok(matchOptions({ ...from, match: 'endsWith' }).some(([m]) => m === 'endsWith'), 'kept for old rules');
	assert.ok(!matchOptions(from).some(([m]) => m === 'endsWith'), 'not offered for new rules');
	assert.deepEqual(matchOptions({ ...from, header: 'Subject', match: 'contains' }).map(([m]) => m), ['contains', 'regex']);
});

test('changing the field keeps what fits', () => {
	const from = { type: 'header', header: 'From', match: 'domain', value: 'example.com', negate: true };
	assert.deepEqual(changeField(from, 'To'), { ...from, header: 'To' });
	assert.deepEqual(changeField(from, 'Subject'), { ...from, header: 'Subject', match: 'contains' });
	assert.deepEqual(changeField({ ...from, match: 'address', value: 'a@b.com' }, '@sentTo'), { type: 'sentTo', address: 'a@b.com', negate: true });
	assert.deepEqual(changeField(from, '@sentTo'), { type: 'sentTo', address: '', negate: true });
	const p = changeField(from, '@pattern');
	assert.equal(p.type, 'pattern');
	assert.equal('/' + p.pattern + '/', patternFor(from), 'same meaning as a pattern');
	assert.equal(changeField(from, '@other').header, '');
	assert.equal(fieldOf({ type: 'header', header: 'X-Spam', match: 'contains', value: 'y' }), '@other');
	assert.equal(fieldOf({ type: 'header', header: 'list-id', match: 'contains', value: 'y' }), 'List-Id');
});

test('drafts from rules, and back', () => {
	const doc = readVisual('if (/^From:.*@a\\.com/ || hasaddr("x@y.com"))\n{\n  to "Maildir/.A.B"\n}\n').doc;
	const d = draftFromRule(doc.items[0]);
	assert.equal(d.op, 'or');
	assert.deepEqual(d.action, { type: 'folder', folderInput: 'A/B' });
	assert.deepEqual(actionFromDraft(d.action), { type: 'folder', folder: 'A.B' });
	assert.deepEqual(conditionFromDraft(d), doc.items[0].condition);
	assert.equal(draftProblems(d).any, false);
});

test('typed values are trimmed, except text and patterns', () => {
	const d = {
		op: 'and', action: null,
		tests: [
			{ type: 'header', header: ' From ', match: 'domain', value: ' a.com ', negate: false },
			{ type: 'header', header: 'Subject', match: 'contains', value: ' [x] ', negate: false },
			{ type: 'sentTo', address: ' a@b.com ', negate: false },
		],
	};
	assert.equal(draftProblems(d).any, false);
	const c = conditionFromDraft(d);
	assert.equal(c.tests[0].header, 'From');
	assert.equal(c.tests[0].value, 'a.com');
	assert.equal(c.tests[1].value, ' [x] ');
	assert.equal(c.tests[2].address, 'a@b.com');
	assert.equal(conditionFromDraft({ ...d, op: 'or', tests: [d.tests[0]] }).op, 'and', 'one test: op is and');
});

test('a new rule starts blank and asks for its values', () => {
	const d = blankDraft();
	assert.equal(d.tests[0].header, 'From');
	assert.equal(d.tests[0].match, 'domain');
	assert.equal(d.action.type, 'folder');
	const p = draftProblems(d);
	assert.ok(p.tests[0], 'wants a domain');
	assert.ok(p.action, 'wants a folder');
});

test('"sort further with sub-rules" checks only its "otherwise"', () => {
	const d = { ...blankDraft(), tests: [{ type: 'header', header: 'From', match: 'domain', value: 'a.com', negate: false }] };
	// Switching keeps what was already chosen as the "otherwise".
	const typed = { type: 'folder', folderInput: 'Shop' };
	assert.deepEqual(subrulesAction(typed), { type: 'subrules', otherwise: typed });
	assert.equal(draftProblems({ ...d, action: subrulesAction({ type: 'none' }) }).any, false, 'carry on: nothing to fill in');
	assert.equal(draftProblems({ ...d, action: subrulesAction(typed) }).any, false);
	assert.match(draftProblems({ ...d, action: subrulesAction({ type: 'folder', folderInput: '' }) }).action, /Enter a folder/);
});
