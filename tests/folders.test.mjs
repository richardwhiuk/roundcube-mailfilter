// Tests for folders: modified UTF-7 names, the folder list from the
// server, missing-folder warnings (visual and code views), and creating a
// folder through client.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { encodeMUTF7, decodeMUTF7 } from '../js/visual/utf7.js';
import { folderToInput, folderFromInput, folderInputProblem } from '../js/visual/drafts.js';
import { folderLabel } from '../js/visual/labels.js';

const bundle = readFileSync(new URL('../editor.min.js', import.meta.url), 'utf8');
const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('./fixtures/sample.mailfilter', import.meta.url), 'utf8');

// The folders in the fixture, as Roundcube would report them.
const ALL = ['News.Daily', 'News.Paper', 'News.New York Times', 'Shopping.Beer 52', 'Shopping.Shop',
	'Shopping.Wine', 'Travel.Hotels', 'Lists.Example', 'Work.Cron', 'Junk'];

// --- Modified UTF-7 -----------------------------------------------------------

test('modified UTF-7 (RFC 3501 examples and others)', () => {
	const cases = [
		['Café', 'Caf&AOk-'],
		['A & B', 'A &- B'],
		['日本語', '&ZeVnLIqe-'],
		['~peter/mail/台北/日本語', '~peter/mail/&U,BTFw-/&ZeVnLIqe-'],
		['Beer 52', 'Beer 52'],
		['😀', '&2D3eAA-'],
	];
	for (const [plain, encoded] of cases) {
		assert.equal(encodeMUTF7(plain), encoded, plain);
		assert.equal(decodeMUTF7(encoded), plain, encoded);
	}
	assert.equal(decodeMUTF7('broken &AOk'), 'broken &AOk', 'invalid input is left alone');
});

test('folder input uses readable names, files use modified UTF-7', () => {
	assert.equal(folderFromInput('Voyages/Café'), 'Voyages.Caf&AOk-');
	assert.equal(folderToInput('Voyages.Caf&AOk-'), 'Voyages/Café');
	assert.equal(folderLabel('Voyages.Caf&AOk-'), 'Voyages › Café');
	assert.equal(folderFromInput('R&D'), 'R&-D');
	assert.equal(folderInputProblem('Voyages/Café'), null);
});

// --- In the page ----------------------------------------------------------------

function page(text, { folders = ALL, withClient = false } = {}) {
	const dom = new JSDOM('<form id="mailfilter-form"><textarea id="mailfilter-rules"></textarea></form>',
		{ runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	window.Range.prototype.getClientRects = () => [];
	window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
	window.eval(bundle);
	const doc = window.document;
	const textarea = doc.getElementById('mailfilter-rules');
	textarea.value = text;
	const $ = (s, root = doc) => root.querySelector(s);
	const $$ = (s, root = doc) => [...root.querySelectorAll(s)];
	const settle = (ms = 0) => new Promise((r) => window.setTimeout(r, ms));
	const out = { window, doc, $, $$, settle, posts: [] };
	if (withClient) {
		const handlers = {};
		window.rcmail = {
			env: { action: 'plugin.mailfilter.rules', mailfilter_folders: folders },
			gui_objects: { mailfilterform: doc.getElementById('mailfilter-form'), mailfilterrules: textarea },
			addEventListener: (name, fn) => { handlers[name] = fn; },
			register_command: () => {},
			enable_command: () => {},
			display_message: () => {},
			gettext: (s) => s,
			set_busy: () => 1,
			http_post: (action, data) => out.posts.push({ action, data }),
		};
		window.eval(client);
		handlers.init();
		out.server = (name, args) => handlers[name](args);
	} else {
		out.ed = window.MailfilterEditor.attach(textarea, { folders });
	}
	return out;
}

test('rules for folders that exist get no warning', async () => {
	const p = page(fixture);
	p.$('.mf-expand-all').click();
	await p.settle();
	assert.equal(p.$$('.mf-missing').length, 0);
});

test('a rule for a missing folder is flagged', async () => {
	const p = page(fixture, { folders: ALL.filter((f) => f !== 'Shopping.Wine') });
	p.$('.mf-expand-all').click();
	await p.settle();
	const flagged = p.$$('.mf-missing').map((m) => m.closest('.mf-rule-row').textContent);
	assert.equal(flagged.length, 1);
	assert.match(flagged[0], /Shopping › Wine/);
});

test('without a folder list nothing is flagged', async () => {
	const p = page(fixture, { folders: null });
	p.$('.mf-expand-all').click();
	await p.settle();
	assert.equal(p.$$('.mf-missing').length, 0);
});

test('the folder field suggests the real folders', async () => {
	const p = page(fixture, { folders: [...ALL, 'Archive.2024', 'Voyages.Caf&AOk-'] });
	const options = p.$$('#mf-folders option').map((o) => o.value);
	assert.equal(options[0], 'Inbox');
	assert.ok(options.includes('Archive/2024'), 'folders not used in any rule too');
	assert.ok(options.includes('Voyages/Café'), 'decoded');
});

test('the code view warns about missing folders', async () => {
	// Short, so it's all drawn (jsdom has no layout, so CodeMirror only draws
	// the first lines).
	const text = 'if (/^From:.*@a\\.com/)\n{\n  to "Maildir/.Junk"\n}\n\nto "Maildir/.News.Daily"\nto Maildir\n';
	const p = page(text, { folders: ALL.filter((f) => f !== 'Junk') });
	p.ed.showTab('code');
	await p.settle(400); // linting is debounced
	const warnings = p.$$('.cm-lintRange-warning').map((e) => e.textContent);
	assert.deepEqual(warnings, ['"Maildir/.Junk"']);
});

test('the form offers to create a missing folder', async () => {
	const p = page(fixture, { withClient: true });
	p.$('.mf-expand-all').click();
	await p.settle();
	const card = p.$$('.mf-rule-row').find((r) => r.textContent.includes('wine.example.com'));
	card.click();
	await p.settle();
	const input = p.$('.mf-folder-input');
	input.value = 'Shopping/Café';
	input.dispatchEvent(new p.window.Event('input', { bubbles: true }));
	await p.settle();
	assert.match(p.$('.mf-warning').textContent, /There's no folder “Shopping\/Café”/);
	p.$('.mf-create-folder').click();
	await p.settle();
	// (As JSON: the objects come from the page's own JavaScript world.)
	assert.equal(JSON.stringify(p.posts), JSON.stringify([{ action: 'plugin.mailfilter.createfolder', data: { _folder: 'Shopping.Caf&AOk-' } }]));
	assert.equal(p.$('.mf-create-folder').textContent, 'Creating…');
	// The server replies with the new list.
	p.server('plugin.mailfilter_folders', { folders: [...ALL, 'Shopping.Caf&AOk-'] });
	await p.settle();
	assert.equal(p.$('.mf-warning'), null, 'warning gone');
	p.$('.mf-done').click();
	await p.settle();
	assert.ok(p.doc.getElementById('mailfilter-rules').value.includes('to "Maildir/.Shopping.Caf&AOk-"'));
});

test('a failed create shows the reason', async () => {
	const p = page(fixture, { withClient: true });
	p.$('.mf-expand-all').click();
	await p.settle();
	p.$$('.mf-rule-row').find((r) => r.textContent.includes('wine.example.com')).click();
	await p.settle();
	const input = p.$('.mf-folder-input');
	input.value = 'Shopping/New';
	input.dispatchEvent(new p.window.Event('input', { bubbles: true }));
	await p.settle();
	p.$('.mf-create-folder').click();
	p.server('plugin.mailfilter_folder_error', { message: 'The folder could not be created.' });
	await p.settle();
	assert.match(p.$('.mf-warning').textContent, /could not be created/);
	assert.equal(p.$('.mf-create-folder').disabled, false, 'can try again');
});

// --- Alerts on sections, collapsed rules, and the toolbar ---------------------

const alertsFixture = `# Shop

if (/^From:.*@a\\.com/)
{
  to "Maildir/.Missing"
}

if (/^From:.*@b\\.com/)
{
  if (/^Subject:.*x/)
  {
    to "Maildir/.Also.Missing"
  }

  to "Maildir/.Junk"
}

# Fine

if (/^From:.*@c\\.com/)
{
  to "Maildir/.Junk"

  exit
}
`;

test('collapsed sections show how many alerts they hide', async () => {
	const p = page(alertsFixture);
	await p.settle();
	const badge = (title) => p.$$('.mf-section').find((s) => s.querySelector('.mf-section-title').textContent === title)
		?.querySelector('.mf-alert-count');
	assert.equal(badge('Shop').textContent, '⚠ 2');
	assert.equal(badge('Shop').title, "2 folders that don't exist");
	assert.equal(badge('Fine').textContent, '⚠ 1');
	assert.equal(badge('Fine').title, '1 rule that is never reached');
});

test('a collapsed rule shows the alerts of its sub-rules', async () => {
	const p = page(alertsFixture);
	p.$('.mf-expand-all').click();
	await p.settle();
	const rule = p.$$('li.mf-rule').find((r) => r.querySelector('.mf-rule-row').textContent.includes('b.com'));
	assert.equal(rule.querySelector('.mf-rule-line .mf-alert-count'), null, 'open: the sub-rule shows its own');
	rule.querySelector('.mf-toggle').click();
	await p.settle();
	assert.equal(rule.querySelector('.mf-rule-line .mf-alert-count').textContent, '⚠ 1');
});

test('the toolbar counts alerts, and shows only those rules when pressed', async () => {
	const p = page(alertsFixture);
	await p.settle();
	const button = p.$('.mf-problems');
	assert.equal(button.textContent.trim(), '⚠ 3 need attention');
	button.click();
	await p.settle();
	assert.equal(p.$('.mf-problems').getAttribute('aria-pressed'), 'true');
	const rows = p.$$('.mf-sections > .mf-section > ul > li.mf-rule > .mf-rule-row');
	assert.equal(rows.length, 3, 'only rules with alerts, sections open');
	assert.equal(p.$('.mf-summary').textContent, '3 of 3 rules shown');
	p.$('.mf-problems').click();
	await p.settle();
	assert.equal(p.$('.mf-problems').getAttribute('aria-pressed'), 'false');
});

test('no alerts, no toolbar button', async () => {
	const p = page(fixture);
	await p.settle();
	assert.equal(p.$('.mf-problems'), null);
	assert.equal(p.$$('.mf-alert-count').length, 0);
});
