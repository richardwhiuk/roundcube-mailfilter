# Roundcube mailfilter plugin

A [Roundcube](https://roundcube.net) plugin for viewing and editing your
[maildrop](https://www.courier-mta.org/maildrop/) `~/.mailfilter` file from
**Settings → Mail filter rules**.

It's for servers where mail is delivered by maildrop to local system
accounts. You keep your filter rules as a plain maildrop file, and can edit
them from the browser without logging in to the server.

## Features

- **Visual editor.** Rules are shown as cards ("From domain is example.com →
  move to Shopping"). Comments in the file divide the cards into collapsible
  sections, and `if` blocks nest. You can add, edit, delete and drag rules
  and sections into place without writing maildrop syntax. Edits change only
  the affected lines, so the rest of the file stays byte-for-byte as you
  wrote it.
- **Code editor.** The file itself, with syntax highlighting and errors
  marked as you type. Changes in either tab show up in the other.
- **Exact syntax checking.** The checker is a line-by-line port of maildrop
  3.2.1's own lexer and parser, in both JavaScript (as you type) and PHP (on
  save). It is tested against maildrop's real parser. It also catches common
  mistakes maildrop accepts silently, such as an `if` whose body always runs.
- **Safe saving.** The server checks the file again on save, and maildrop
  itself checks it before it replaces the old one. A file maildrop would
  reject is never saved.
- **History.** Earlier versions are kept (everything from today, then one a
  day for a week, one a month for a year, and one a year). The History tab
  shows what each save changed, rule by rule ("2 rules added, 1 changed")
  and line by line, or how a version differs from your rules now. Any
  version can be downloaded, or restored, ready to save.
- **Folder checks.** Rules that deliver to a folder that doesn't exist are
  flagged, with a button to create the folder. Without this, maildrop would
  create a plain file in its place, and the mail wouldn't show up in IMAP.
  Rules that can never run, because an earlier unconditional delivery or
  `exit` at the same level always stops first, are flagged too.
- **Create a rule from a message.** A toolbar button in the mail view opens
  a dialog that adds a rule for mail like the selected message, without
  leaving your inbox. It shows which of your rules handles that message now,
  and warns if an earlier rule would catch it before the new one. Once the
  rule is added, it can move the message, and others the rule applies to,
  into the folder straight away.
- **Run rules on a folder.** A button above the message list checks the
  folder's messages, or the selected ones, against your rules, shows what
  they would do, and moves the messages into the folders the rules choose.
- **Optimize.** One button removes rules that can never run and combines
  neighbouring rules that do the same thing, without changing where any
  mail goes. Rules that can never run are also flagged as you edit.
- **Unsaved changes** are marked, with Save and Discard buttons and a warning
  before you leave the page.

The visual editor supports the patterns most filter files use: matching
headers by regex or address (`/^From:.*@example\.com/`, `hasaddr(...)`),
delivering to `Maildir` folders, `exit`, and nested `if` blocks. A file that
uses other maildrop features (variables, backticks, `xfilter`, piping to
programs, and so on) opens in the code editor instead, which supports the
whole language.

## How it works

maildrop requires `~/.mailfilter` to be owned by the user and writable by no
one else, so the web server can't write it. The plugin instead runs a small
helper, `mailfilter-rules`, through `sudo` as the logged-in user. A sudoers
rule allows only that helper, with only the arguments `read`, `write`,
`list` and `show` (the last two list and read earlier versions), and only for
members of a `mailfilter` group.

Anyone who can change a user's `.mailfilter` can run commands as that user
when mail arrives. Installing this plugin therefore lets the web server do so
for every member of the group. [INSTALL.md](INSTALL.md) explains who should
and shouldn't be in it.

## Requirements

- Roundcube 1.4 or later (Elastic, Larry and Classic skins)
- maildrop delivering to local system accounts on the same host as Roundcube
- sudo, and PHP with `proc_open`
- For the folder checks: Maildir++ folders in `~/Maildir`, as Dovecot and
  Courier store them by default

Node.js isn't needed to install the plugin: the built editor is committed.

## Documentation

- [INSTALL.md](INSTALL.md): installation, configuration, the sudoers rule,
  systemd sandboxing and troubleshooting.
- [DEVELOPMENT.md](DEVELOPMENT.md): code layout, rebuilding the editor,
  and running the tests.

## Licence

[MIT](LICENSE). The bundled editor (`editor.min.js`) includes CodeMirror,
Preact and SortableJS, which are also MIT-licensed. Their licence notices are
at the top of that file.
