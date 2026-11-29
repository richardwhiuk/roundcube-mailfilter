# Developing the mailfilter plugin

You only need this to change the editor or the syntax checker. Installing
the plugin doesn't need Node.js (see [INSTALL.md](INSTALL.md)).

## Layout

| Path | What it is |
| --- | --- |
| `mailfilter.php` | The plugin. |
| `mail.js` | Mail-view script: the "Create rule" and "Run rules" buttons, their dialogs, and the dialogs' requests to the server. |
| `js/message/` | The "Create rule" dialog: its content (`dialog.jsx`), the conditions offered from a message's headers (`rule.js`), choosing and placing the section (`sections.js`), running the rules against the message (`matcher.js`), and finding other messages to move (`move.js`). Also the "Run rules" dialog (`run.jsx`) and its logic (`scan.js`). Built into `message.min.js`. It reuses the visual editor's model, so a rule added here is written exactly as the visual editor would write it. |
| `lib/RulesHistory.php` | Reads the helper's list of saved versions, and checks version names. |
| `lib/MessageHeaders.php` | Splits a message's raw headers into fields, unfolded as maildrop does (used by the dialog). |
| `client.js` | Rules page script: sets up the editor; the Save and Discard buttons (enabled only when there are unsaved changes; Save shows a review of the changes, `js/history/review.jsx`, and submits when confirmed); Optimize (enabled only when it has something to do); the "unsaved changes" warning on leaving; creating folders; picking up a rule from the mail view's Open in rules editor. |
| `js/maildrop-syntax.js` | The syntax checker and tokenizer (used by the editor). |
| `lib/MaildropSyntax.php` | PHP port of the checker (used when saving). |
| `js/editor.js` | The Visual/Code/History tabs, and the CodeMirror code editor (highlighting, live errors). |
| `js/history/` | The History tab (`view.jsx`, Preact), its line diff (`diff.js`), and its rule-by-rule summary (`summary.js`). Also the review shown before saving (`review.jsx`), a modal inside the settings page (Roundcube's popup may open in Elastic's outer page, without this plugin's styles). |
| `js/visual/model.js` | The visual editor's model: reads the supported subset of maildrop into sections, rules and actions, and writes it back, keeping untouched rules' text exactly. |
| `js/visual/labels.js` | Readable descriptions of rules ("From domain is example.com"). |
| `js/visual/drafts.js` | The rule form's logic: fields and matches on offer, actions (including "Sort further with sub-rules"), folder input ("Shopping/Offers"). |
| `js/visual/folders.js` | The user's mail folders (from IMAP, via the page), for suggestions and missing-folder warnings. |
| `js/visual/tidy.js` | Making a rules file smaller without changing what it does (see below). |
| `tools/tidy-rules.mjs` | Command-line tool for that. |
| `js/visual/utf7.js` | Modified UTF-7, used for folder names in `.mailfilter`. |
| `js/visual/view.jsx` | The visual view, its forms, and moving things (Preact; SortableJS for drag and drop). |
| `editor.min.js`, `message.min.js` | **Built** from `js/` by `npm run build`. Committed, so installs don't need Node. |
| `mailfilter.css` | Editor and dialog styles (light, and Elastic's dark mode). |
| `skins/*/mail.css` | The "Create rule" and "Run rules" buttons' icons in each skin. |
| `bin/mailfilter-rules` | The sudo helper, which also runs maildrop's own check before saving, and keeps and prunes earlier versions. |
| `tests/cases.mjs` | Test cases. |
| `tests/corpus.json` | Test cases plus maildrop's verdict on each. **Generated**; see below. |
| `tests/oracle/` | Builds maildrop's real parser as a reference ("oracle"). |
| `tests/fixtures/sample.mailfilter` | A small filter file with the structure of a real one (sections, nesting, every kind of rule), used by the visual editor's tests. |
| `tests/*.test.mjs` | The tests; see below. |

## The syntax checker

`js/maildrop-syntax.js` is a line-by-line port of maildrop's lexer
(`libs/maildrop/lexer.C`) and parser (`libs/maildrop/recipeparse.C`) from
**maildrop 3.2.1**. It doesn't follow the man page: maildrop has layout rules
the man page doesn't spell out. For example:

- A newline ends a statement, so `if (...) {` on one line is an error. The `{`
  goes on the next line.
- `else` must be on the line straight after the `}`. A blank or comment line
  in between is an error.
- A blank line between `if (...)` and `{` is allowed, but gives the `if` an
  empty body, so the block always runs. The checker warns about this.
- `/` starts a pattern unless it follows `=`, `to` or `cc`, or is followed
  by a space.

`lib/MaildropSyntax.php` is the same code in PHP. **Change both together.**
They differ in one way: PHP checks `/pattern/` regexes by compiling them with
PCRE2, as maildrop does at delivery time. The JS only flags errors it can be
sure PCRE2 would report.

On top of maildrop's errors, both ports add hints for common mistakes,
warnings (empty bodies, CRLF line endings, unknown pattern flags,
unterminated `${`), and regex checks.

## Tests

```sh
npm install
npm run build                  # first: most tests load the built editor.min.js
npm test                       # all the JS tests
php tests/run-php-tests.php    # PHP checker, header parser and history list (needs PHP 7.3+)
```

**Build before testing.** The editor and dialog tests run the built `editor.min.js` and `message.min.js` in
jsdom, so after changing anything in `js/` they test the old code until you
run `npm run build`.

| Test file | Covers |
| --- | --- |
| `syntax.test.mjs` | The JS syntax checker against `tests/corpus.json`. |
| `editor.test.mjs` | The code editor: attaching, keeping the textarea in sync, errors, highlighting. |
| `visual-model.test.mjs` | Reading and writing the visual model: exact round trips (of the fixture, and of `scratch/example.mailfilter` if present), pattern shapes, what isn't supported, sections, edits, and random edits. |
| `visual-drafts.test.mjs` | The rule form's logic. |
| `visual-view.test.mjs` | The tabs and the read-only view. |
| `visual-edit.test.mjs` | Editing in the visual view; each edit must change only the text it should. |
| `visual-move.test.mjs` | Drag and drop, Move up/down, Move to section, moving sections. |
| `folders.test.mjs` | Folder names (modified UTF-7), missing-folder warnings, creating folders, and alert counts. |
| `dirty.test.mjs` | Unsaved changes: the Save and Discard buttons, the markers (and tints) on sections and rules that differ from the saved file, the red tint for rules with problems, and the warning on leaving. Runs `client.js` against a small stand-in for Roundcube's `rcmail`. |
| `fit.test.mjs` | The editor filling the window, in three kinds of page layout. |
| `optimize.test.mjs` | The Optimize button: when it's enabled, what it does, Undo, and an open form. |
| `shadowed.test.mjs` | The "duplicate" and "never runs" warnings, in the visual and code views. |
| `history.test.mjs` | The helper's history: the pruning rule (with fixed dates), and `write`, `list` and `show` run against a temporary home directory. |
| `diff.test.mjs` | The History tab's line diff, including random texts checked against a plain LCS, and hunks with their section headings. |
| `summary.test.mjs` | The rule-by-rule summary: added, removed, changed, combined, moved, sections, sub-rules, and the real rules against their tidied version if present. |
| `history-view.test.mjs` | The History tab: the list and its summaries, both comparisons, the change list, Restore and Undo, Download, errors, reloading, keys, long diffs. Runs `client.js` against a stand-in `rcmail` with a fake server. |
| `tidy.test.mjs` | Tidying: which rules can never run, which can be combined, the result text, the check, and the command-line tool. |
| `run.test.mjs` | "Run rules": which headers the rules need, what they do with each message, grouping, batching and Stop, the selection, moving (ticks, batches, Stop, failures, missing folders), and `mail.js`'s command. |
| `message.test.mjs` | The "Create rule" dialog: the conditions offered, section matching and placement, running the rules against a message, warnings about earlier rules, moving messages afterwards, the form, folder creation, a file changed elsewhere, `mail.js` against a stand-in `rcmail`, and the rules page picking up a rule from Open in rules editor. |

**What the tests can't check.** jsdom has no layout and can't perform drag
gestures. So the tests either supply the measurements a browser would report
(`fit.test.mjs`) or do what SortableJS does during a drag
(`visual-move.test.mjs`). Anything about how things look (spacing, alignment,
the skin's styles), and real dragging, still needs checking in a browser.

The syntax tests run the cases in `tests/corpus.json`, as does the PHP
runner. Each case's expected result is whatever **maildrop's own parser**
printed for it, not what we think it should print.

### Regenerating the expected results

The oracle is maildrop's real `lexer.C`, `token.C`, `recipeparse.C` and
`recipe.C`, compiled against small stub headers. It needs a C++ compiler
and the maildrop source:

```sh
# from https://sourceforge.net/projects/courier/files/maildrop/
tar xf maildrop-3.2.1.tar.bz2
tests/oracle/build.sh maildrop-3.2.1   # builds tests/oracle/harness
npm run oracle                          # rewrites tests/corpus.json
```

After adding cases to `tests/cases.mjs`, run `npm run oracle` and check that
the changes to `corpus.json` make sense before committing.

### Fuzzing

```sh
npm run fuzz -- 20000          # iterations [seed]
```

This compares the JS checker with the oracle on random and mutated input.
It checks both the token stream and the error output, and prints any input
where they differ. Add such inputs to `tests/cases.mjs`.

## Building the editor

```sh
npm run build                  # writes editor.min.js and message.min.js
```

Commit both bundles with any change to `js/`. `editor.min.js` is about
470 KB (about 150 KB gzipped), mostly CodeMirror's own code.
`message.min.js`, loaded on mail pages, is about 60 KB: it has no
CodeMirror or SortableJS.

Drag and drop uses SortableJS. SortableJS moves page elements itself, and
Preact, which draws the page, doesn't expect that. So when a drag ends,
`useSortable` in `view.jsx` puts the element back and applies the move to
the model instead, and Preact redraws. jsdom can't run real drag gestures,
so `tests/visual-move.test.mjs` moves the element the way SortableJS would
and then calls SortableJS's own drop handlers.

## The visual editor

The visual editor shows files that use only:

- comments, `if (...)` rules (nested to any depth) and these actions:
  `to "Maildir"` (inbox), `to "Maildir/.Folder"`, `to "!address"` (forward)
  and `exit` (discard)
- conditions built from `/pattern/` and `hasaddr(...)` tests, optionally
  negated with `!`, and joined all by `&&` or all by `||`

Anything else (`else`, `elsif`, variables, `cc`, other mailboxes, …) opens in
the Code tab only. The Visual tab then explains why, with a link to the line.
`readVisual()` in `js/visual/model.js` decides this.

Edits made in the visual editor are written back by `printVisual()`. It
keeps the original text of every rule you haven't touched. To test it on a
real file, put the file at `scratch/example.mailfilter` (git ignores
`scratch/`) and run `npm test`. The round-trip test then checks that file too.
**Never commit a real filter file**: they're full of personal addresses.

How it behaves, and why:

- **The text is the document.** The Code tab's text is always the real
  rules. A visual edit changes the model, prints it, and applies the
  smallest change to that text as one step in the code editor's undo
  history. Undo in either tab is the same undo. Editing in the Code tab is
  picked up when you switch back to Visual.
- **Sections** come from top-level comments. Comment lines directly above
  each other form one heading; a blank line between comments starts a new
  section. They're only for display: the file isn't restructured.
- **New "domain or subdomain" rules** use the precise
  `@(.*\.)?example\.com`. The looser `@.*example\.com` also matches
  `notexample.com`. It's shown as "domain ends with", and only offered for
  rules that already use it.
- **What to match and what to do are chosen separately** in the rule form
  ("If" rows, then "Then"). "Sort further with sub-rules" is an action, with
  an optional "Otherwise" for mail no sub-rule matches.
- **Alerts.** A rule after an action at the same level is "never reached":
  `to` and `exit` stop processing. A rule whose mail an earlier rule always
  catches first is a "duplicate" if that rule does the same, else "never
  runs" (`shadowedRules()` in `tidy.js`, the check the tidy tool uses). The
  code view marks these too, on the rule's first line, naming the line of
  the rule that catches it. A delivery to a folder that doesn't exist
  is flagged too. maildrop doesn't create folders: it writes the mail to a
  plain file of that name, which IMAP clients don't show. Collapsed rules,
  section headings and the toolbar show counts of the alerts inside them.
  A card with a problem of its own (or with its inline action's) is tinted
  red, and so is the heading of a section with any alerts in it.
- **Unsaved changes.** The view gets the saved text (`api.savedText`) and
  reads it once.
  - A section is marked, and its heading tinted amber (unless it is red), if
    its contents, ignoring layout, differ from the saved section with the
    same heading.
  - Within each list of items (a section's items, or one rule's sub-rules,
    keyed by section and the conditions of the rules it's inside), the
    items are lined up with the saved list's using the History tab's
    `diffLines`. Each item is compared on one line: a rule's condition plus
    its own actions, an action, or a comment. Items that don't line up are
    marked "● Unsaved" and tinted amber: new, edited, or moved, including
    within the list.
  - Collapsed rules say "● Unsaved inside". A deleted item shows only on its
    section.
  - After a rejected save the saved text isn't known, so nothing is marked
    except the top of the page.
- **Folder names** in `.mailfilter` are Dovecot's on-disk Maildir++ names,
  which use modified UTF-7 (`Café` is `Caf&AOk-`, `&` is `&-`). The form
  shows and accepts ordinary text. The list of real folders comes from
  Roundcube over IMAP (`maildir_folders()` in `mailfilter.php`).
- **Sizing.** The editor fills the window. Skins lay pages out differently,
  so `fit()` in `editor.js` makes the editor as tall as the window, finds
  the enclosing element that then overflows, and takes the overflow off. It
  only re-fits on window resize and page load, never in response to size
  changes around it, which would react to its own resizing.

## The "Create rule" dialog

The mail view's **Create rule** button (added to the `toolbar` container)
opens a Roundcube dialog. One request (`plugin.mailfilter.message`) returns
the message's headers, the user's rules, a SHA-256 hash of the rules, and the
folder list. The browser adds the rule using the visual editor's model, then
posts the whole new file with that hash (`plugin.mailfilter.addrule`).

- **Saving checks the file hasn't changed.** Every save, from the dialog
  or the rules page (a hidden `_hash` field), says which version of the file
  it started from. If the file has changed since, the save is refused:
  the dialog reloads the rules and asks you to press Add rule again, and the
  rules page keeps your edits and says that saving again will replace the
  other change. The helper itself isn't involved, so a save landing between
  that check and the write could still be lost. That window is a fraction
  of a second.
- **Headers are passed as maildrop sees them.** maildrop 3.x matches a
  pattern against each header line written as `Name: value`, with one space
  after the colon. Values are decoded to UTF-8 (`=?UTF-8?…?=` becomes text),
  folded lines are joined with spaces, and address headers (From, To, Cc,
  Bcc, In-Reply-To, Resent-*) are written out as address lists.
  `message_headers()` in `mailfilter.php` prepares the lines the same way.
  It also sends the addresses `hasaddr` checks (To, Cc, Resent-To,
  Resent-Cc). See `search.C`, `rfc2045decodemsgtoutf8.c` and `recipenode.C`
  in the maildrop source.
- **Conditions offered** (`suggestions()` in `rule.js`): the From address,
  its domain, or "domain or subdomain of" that domain or any domain above it
  (registries like `co.uk` are left out); every To and Cc address as "Sent
  to" (`hasaddr`), not only the user's own, because relay services such as
  Apple's Hide My Email give each sender its own address; the List-Id;
  Reply-To and Sender when they differ from From; and Subject contains
  (decoded, as maildrop matches it). One condition is ticked at first:
  "Sent to" the relay address for mail through Apple's Hide My Email (a
  From, To or Cc address at `privaterelay.appleid.com`), otherwise "From
  domain or subdomain of" the highest-level domain (`bar.com` for
  `news@foo.bar.com`). The mailing list is offered but not ticked: in
  practice it was rarely the right choice.
- **Where the message goes now, and shadowing** (`matcher.js`). The dialog
  runs the rules against the message as maildrop would: the first delivery
  wins, nested rules included, and mail nothing delivers stays in the inbox.
  It says which rule decides that. It also runs the rules with the new rule
  in place. If an earlier rule would still catch the message, it says so
  and offers to put the new rule just above that rule. Patterns run as
  JavaScript regular expressions, except ones using PCRE-only syntax (`\h`,
  `[:alpha:]`, `(?i)`, …) or needing the body (flags `b`, `w`). Those, and
  variables, count as "can't be checked", and the dialog says how many such
  rules come first. All 823 tests in a real 820-rule file could be checked.
  Only the message's own headers are known. maildrop also searches the
  headers of MIME parts (such as an attached message), so a pattern can
  rarely match there and not here.
- **The section** follows the folder until you choose one
  (`matchSection()` in `sections.js`). It's the first of: a section that
  already delivers to that folder; a section delivering to the closest
  related folder (most leading path parts in common); a section whose
  heading matches part of the folder's path (the same, a word in common, or
  a close spelling). Otherwise it's a **new section** named after the
  folder's top level, added at the end of the file. On a real 820-rule file,
  existing folders went to their own section 506 times out of 507, and a
  new subfolder to its siblings' section 483 times out of 502. All 19 misses
  were folder trees spread over several sections.
- **Within the section**, the rule goes after the last rule for the same
  folder, else for the closest related folder, else at the end.
- **Moving mail afterwards** (`move.js`). Once the rule is saved, the
  dialog offers to move this message to the rule's folder (unless it's
  already there), and other messages in the same folder that the rule
  applies to. The server narrows the folder down with an IMAP search built
  from the rule's conditions (`candidates_action()`: substring searches on
  the headers, so a superset). It sends the newest 200 with their headers
  as maildrop sees them. The browser runs the whole rule file against each,
  and a message counts only if the new rule is the one that delivers it,
  with no earlier rule it can't check. Rules whose conditions are all
  patterns, or "or" conditions with a pattern, can't be searched for, so
  only this message is offered. Moving uses Roundcube's own move
  (`move_action()`), then updates the unread counts and reloads the list.
- **Open in rules editor** goes to the rules page with the rule in
  `sessionStorage` (not the URL). `client.js` adds it as an unsaved change
  and shows it in the Code tab: where the dialog placed it if the file's hash
  is unchanged, otherwise at the end. This is also the way to add a rule
  from a message when the visual editor can't read the file.
- **Folders that don't exist are created** before the rule is saved, through
  the same `plugin.mailfilter.createfolder` action as the rules page.
  Roundcube draws the mail view's folder list only when the page loads, so
  `mail.js` adds the new folder (and any parents) to it with Roundcube's
  tree widget (`rcmail.treelist.insert`), and to `env.mailboxes` for "Move
  to" menus.

## "Run rules"

The **Run rules** button sits next to Select / Threads / Options above the
message list (the `listcontrols` template container). It checks the
folder's messages, or the selected ones if there are several, against the
rules, shows what the rules would do, and moves the groups you tick.

- `scan_action()` lists the folder's message UIDs and reads the rules.
  `scanheaders_action()` then returns batches of 200 with their headers as
  maildrop sees them, plus sender, subject and date to show. Each batch is
  one IMAP `UID FETCH … (BODY.PEEK[HEADER])`, whose raw headers Roundcube
  keeps in `->bodypart['HEADER']`. Fetching only some header fields
  (`HEADER.FIELDS`) isn't possible this way: Roundcube parses those and
  drops the raw text.
- To keep the batches small, the browser sends the names of the headers
  the rules look at (`neededHeaders()` in `scan.js`), and the server leaves
  out the rest. If any pattern doesn't start with `^Name:`, it could look at
  any header, so all are sent.
- Each message is run through the same matcher as the Create rule dialog,
  and grouped (`outcome()` in `scan.js`). **Move** applies only when a rule
  delivers to a folder other than the one the message is in, including a
  rule that delivers to the Inbox. Messages no rule delivers stay where they
  are: maildrop would leave them in the inbox, but they've been filed
  already. Messages a rule forwards or discards are listed, never acted on.
  Messages where an earlier rule can't be checked are left alone.
- The scan runs one batch at a time with progress. **Stop**, changing
  between the selection and the whole folder, or closing the dialog
  abandons the batch in flight.
- **Moving** is enabled once the check has finished or been stopped. Each
  "Move to" group has a tick (on by default), and the main button says how
  many will move. Groups move one after another in batches of 500 through
  `move_action()` (with `_quiet`, so there's one report at the end rather
  than one per batch). A folder that doesn't exist is created first. Moved
  messages leave their group, so after **Stop** or a failure, what's still
  listed is what's left, and Move again picks it up. Stop takes effect
  before the next batch: a batch already sent can't be called back. The
  message list and unread counts refresh afterwards.
- It's off in searches across several folders, where the list has no
  single folder.

## The rules history

The helper keeps earlier versions of `~/.mailfilter` (INSTALL.md step 3 has
the pruning table).

- **Kept on write, by the helper,** so every save is covered: the rules page,
  the "Create rule" dialog, Optimize then Save. A version is named by its own
  modification time, so a file edited by hand outside Roundcube gets the time
  it was really saved.
- **Pruned on write.** The rule is an awk program (`PRUNE`), working only from
  the timestamps in the names. `tests/history.test.mjs` cuts it out of the
  helper (between `# BEGIN prune` and `# END prune`) and runs it with fixed
  dates. The same file runs the whole helper against a temporary home
  directory, with the `home=` line replaced, which works on macOS too.
- **Read with `list` and `show`.** `show` reads the version's name from
  stdin, so the sudoers rule lists exact commands. The helper and
  `RulesHistory::is_backup()` both accept only `.mailfilter.` plus a
  timestamp.
- **Server side:** `plugin.mailfilter.history` (the list, with dates in the
  user's timezone) and `plugin.mailfilter.version` (one version's text). They
  reply with `plugin.mailfilter_history`, `plugin.mailfilter_version` or
  `plugin.mailfilter_history_error`. If `list` fails, most likely because the
  helper or the sudoers rule predates it, the error says to update them.
  `version` also serves the current file (`.mailfilter`, via `read`), so the
  tab compares against the file as it is now, even if it was saved
  elsewhere after the page opened.
- **The tab** (`js/history/view.jsx`) gets the list each time it is opened,
  and each version's text when first needed (the current file's again each
  time). "What this save changed" diffs a version against the next older
  one; "Compared with your rules now" diffs it against the editor's text,
  unsaved edits included. Restore goes through the editor's `setText`, so
  it's one undo step, then shows the tab used last (the code tab if the
  visual view can't read the version). `client.js` supplies the requests
  (`options.history`) and the message after a restore (`options.onRestore`).
- **The summary** (`js/history/summary.js`) reads both versions with the
  visual model and pairs up rules, in this order:
  1. The same rule (where it is nested, its condition and its actions): kept, or moved if its section changed.
  2. The same condition with other actions: changed.
  3. A new rule whose tests are exactly those of several removed rules with the same action: combined (Optimize).
  4. The same action in the same section, testing the same headers, sharing a test or replacing a single one: changed.

  What's left over is added or removed. Sections are matched by heading,
  and a section whose rules all moved to a new heading counts as renamed.
  Rules the visual editor can't read get line counts instead. The tab loads
  every version in the background, one at a time, to show each one's
  summary in the list. On the real rules, comparing a whole Optimize takes
  about 50ms.
- **Download** makes a `Blob` of the version's text and clicks a link with
  `download="mailfilter-<timestamp>.txt"`.
- **The diff** (`js/history/diff.js`) is Myers' algorithm in linear space,
  so diffing a whole rewrite (such as Optimize's) of a 256 KB file is quick.
  Hunks are labelled with the nearest `# heading` above, as git labels them
  with a function name. The split view pairs each change's removed and
  added lines row by row (`splitRows`). The unified or split choice is kept
  in `localStorage` (`mailfilter.diffLayout`). Diffs over 1,500 lines are shown in part until
  asked.

## Tidying a rules file

The rules page's **Optimize** button does this to the rules being edited,
as one step that Undo reverses; nothing is saved until you press Save. It
is enabled only when there is something to do (checked a moment after each
edit) and the visual editor can read the rules. The same can be done from
the command line, with extra checks:

```sh
node tools/tidy-rules.mjs ~/.mailfilter tidied.mailfilter
```

Either way, it makes a rules file smaller without changing what it does:

- **Rules that can never run are removed.** These are rules where an
  earlier rule at the same level always catches their mail first. "Always"
  is decided only where it's certain: for tests that need some literal text
  in a header (the forms the visual editor writes). For example,
  `domain is shop.example.com` after `domain or subdomain of example.com`.
  The report says whether the catching rule does the same thing. If it
  does something different, the removed rule was probably meant to come
  first.
- **Neighbouring rules that do the same single thing are combined** into
  one rule with their conditions joined by "or". A comment ends a run, so
  sections stay as they are. A rule with a test the editor wouldn't accept
  as typed is left alone.

Everything else keeps its original text. The command-line tool writes the new file only if
it passes the syntax check, maildrop's own parser (if
`tests/oracle/harness` is built), and gives the same delivery as the
original for messages made from every test in the file
(`verifyTidy()`). The report gives line numbers in the original rather
than rule contents.

On a real 820-rule file it removed 8 rules and combined 439 into 172,
going from 65,456 to 53,690 bytes.

## Another maildrop version

The ports match 3.2.1. To support another version, diff its
`libs/maildrop/lexer.C` and `recipeparse.C` against 3.2.1 and port any
changes to both checkers. Then build the oracle from that version's source,
run `npm run oracle`, `npm test` and `npm run fuzz`.
