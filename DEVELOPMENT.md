# Developing the mailfilter plugin

You only need this to change the editor or the syntax checker. Installing
the plugin doesn't need Node.js (see [INSTALL.md](INSTALL.md)).

## Layout

| Path | What it is |
| --- | --- |
| `mailfilter.php` | The plugin. |
| `client.js` | Page script: sets up the editor and the Save command. |
| `js/maildrop-syntax.js` | The syntax checker and tokenizer (used by the editor). |
| `lib/MaildropSyntax.php` | PHP port of the checker (used when saving). |
| `js/editor.js` | The Visual/Code tabs, and the CodeMirror code editor (highlighting, live errors). |
| `js/visual/model.js` | The visual editor's model: reads the supported subset of maildrop into sections, rules and actions, and writes it back, keeping untouched rules' text exactly. |
| `js/visual/labels.js` | Readable descriptions of rules ("From domain is example.com"). |
| `js/visual/drafts.js` | The rule form's logic: fields and matches on offer, actions (including "Sort further with sub-rules"), folder input ("Shopping/Offers"). |
| `js/visual/folders.js` | The user's mail folders (from IMAP, via the page), for suggestions and missing-folder warnings. |
| `js/visual/utf7.js` | Modified UTF-7, used for folder names in `.mailfilter`. |
| `js/visual/view.jsx` | The visual view, its forms, and moving things (Preact; SortableJS for drag and drop). |
| `editor.min.js` | **Built** from `js/` by `npm run build`. Committed, so installs don't need Node. |
| `mailfilter.css` | Editor colours (light, and Elastic's dark mode). |
| `bin/mailfilter-rules` | The sudo helper, which also runs maildrop's own check before saving. |
| `tests/cases.mjs` | Test cases. |
| `tests/corpus.json` | Test cases plus maildrop's verdict on each. **Generated**; see below. |
| `tests/oracle/` | Builds maildrop's real parser as a reference ("oracle"). |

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
npm test                       # JS checker + editor smoke tests
php tests/run-php-tests.php    # PHP checker (needs PHP 7.3+)
```

Both run the cases in `tests/corpus.json`. Each case's expected result is
whatever **maildrop's own parser** printed for it, not what we think it
should print.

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
npm run build                  # writes editor.min.js
```

Commit `editor.min.js` with any change to `js/`. The bundle is about 470 KB
(about 150 KB gzipped), mostly CodeMirror's own code.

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

## Another maildrop version

The ports match 3.2.1. To support another version, diff its
`libs/maildrop/lexer.C` and `recipeparse.C` against 3.2.1 and port any
changes to both checkers. Then build the oracle from that version's source,
run `npm run oracle`, `npm test` and `npm run fuzz`.
