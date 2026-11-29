# Roundcube mailfilter plugin

A [Roundcube](https://roundcube.net) plugin for managing your
[maildrop](https://www.courier-mta.org/maildrop/) filter rules
(`~/.mailfilter`) from the browser. You can edit them, create a rule from the
message you're reading, and sort a folder's existing mail with them.

It's for servers where mail is delivered by maildrop to local system
accounts. You keep your filter rules as a plain maildrop file, and manage
them without logging in to the server.

## Features

### In your mail

- **Create a rule from a message.** A toolbar button opens a dialog that
  adds a rule for mail like the message you're reading, without leaving
  your inbox. It suggests conditions from the message's headers (sender,
  domain, the address it was sent to, subject) and a section of your rules
  that fits the folder. It shows which rule handles that message now, and
  warns if an earlier rule would catch it before the new one. Once the rule
  is added, it can move the message, and others like it, into the folder
  straight away.
- **Run rules on a folder.** A button above the message list checks the
  folder's messages, or just the selected ones, against your rules, shows
  what the rules would do with them, and moves them into the folders the
  rules choose.

### The rules page

**Settings → Mail filter rules** has three tabs.

- **Visual.** Rules are shown as cards ("From domain is example.com → move
  to Shopping"), in collapsible sections made from the comments in your
  file, with nested rules inside their parent. You can add, edit, delete
  and drag rules and sections into place without writing maildrop syntax.
  Edits change only the lines they affect, so the rest of the file stays
  exactly as you wrote it.
- **Code.** The file itself, with syntax highlighting and errors marked as
  you type. Changes in either tab show up in the other.
- **History.** Earlier versions are kept: everything from today, then one a
  day for a week, one a month for a year, and one a year after that. For
  each version you can see what that save changed, rule by rule ("2 rules
  added, 1 changed") and line by line (unified or side by side), or how it
  differs from your rules now. Any version can be downloaded, or restored
  ready to save.

**Unsaved changes** are marked at the top of the page and on each section
and rule they touch. Save shows you what will change and asks you to
confirm. Discard puts back the saved rules, and you're warned before
leaving the page with changes unsaved.

The visual editor supports the patterns most filter files use: matching
headers by regex or address (`/^From:.*@example\.com/`, `hasaddr(...)`),
delivering to `Maildir` folders, `exit`, and nested `if` blocks. A file that
uses other maildrop features (variables, backticks, `xfilter`, piping to
programs, and so on) opens in the code editor instead, which supports the
whole language.

### Keeping your rules right

- **Exact syntax checking.** The checker is a line-by-line port of maildrop
  3.2.1's own lexer and parser, in both JavaScript (as you type) and PHP (on
  save), tested against maildrop's real parser. It also catches common
  mistakes maildrop accepts silently, such as an `if` whose body always runs.
- **Warnings.** Rules are flagged, and tinted red, when they:
  - deliver to a folder that doesn't exist, with a button to create it.
    maildrop would otherwise write a plain file in its place, which doesn't
    show up as a folder;
  - can never run, because an earlier rule always catches their mail first
    (marked as a duplicate if it does the same thing), or an earlier action
    at the same level always stops processing first.
- **Optimize.** One button removes the rules that can never run and combines
  neighbouring rules that do the same thing, without changing where any
  mail goes. Like any other edit, it's only saved when you press Save.
- **Safe saving.** The server checks the file again when you save, and
  maildrop itself checks it before it replaces the old one. A file maildrop
  would reject is never saved, and a file changed elsewhere since you opened
  it (for example, by a rule added from a message) isn't overwritten
  without asking.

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
