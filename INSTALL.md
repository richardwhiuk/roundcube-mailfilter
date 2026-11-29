# Installing the mailfilter plugin

This plugin lets Roundcube users view and edit their maildrop `~/.mailfilter`
file from **Settings → Mail filter rules**.

The web server can't write a user's `.mailfilter` file directly, because
maildrop requires the file to be owned by the user and not writable by
anyone else. Instead, the plugin runs a small helper (`mailfilter-rules`)
through `sudo` as the mail user. The helper can only read or replace that
user's own `~/.mailfilter`, and read the earlier versions of it that it
keeps.

The rules page has three tabs:

- **Visual**: the rules as cards, grouped into collapsible sections by the
  file's comments. Rules can be edited in forms, added, deleted and
  reordered (drag and drop, or Move up/down). Rules that point at a folder
  that doesn't exist, or that can never run (including duplicates), are
  flagged and tinted red. Rules and sections with unsaved changes are
  marked, and the rules tinted amber. Files using maildrop
  features beyond simple rules open in the Code tab instead.
- **Code**: the file itself, with highlighting, and syntax errors marked as
  you type.
- **History**, on the right: the saved versions (see step 3), each with a
  summary of what that save changed ("2 rules added, 1 changed"). For the
  one selected, it lists the changes rule by rule, then line by line
  (unified, or split side by side), or compares it with the rules being
  edited. **Download** saves a version as a
  file. **Restore this version** puts it in the editor; like any other edit,
  it isn't saved until you press Save, and Undo takes it back.

**Save** first shows what will change, rule by rule and line by line, and
saves only when you confirm. (Rules added from the mail view's Create rule
dialog are saved straight away.)

**Optimize** removes rules that can never run and combines neighbouring
rules that do the same thing, without changing where any mail goes. Like
any other edit, it isn't saved until you press Save.

In the mail view, a **Create rule** button opens a dialog that adds a rule
for mail like the selected message. It offers conditions from the message's
headers (sender, domain, mailing list, the address it was sent to, subject),
and puts the rule in the section of your rules that best fits its folder.
A **Run rules** button above the message list checks a folder's messages
against your rules, shows what they would do, and moves the ones you choose.

Changes are checked before they are saved. The server checks again on save,
then has maildrop itself check the new file before it replaces the old one. A
file maildrop would reject is never saved.

## Requirements

- **Roundcube 1.4 or later.** Templates are included for the Elastic, Larry
  and Classic skins.
- **PHP with `proc_open` enabled.** Check that it isn't listed in
  `disable_functions` in your `php.ini` or php-fpm pool config.
- **sudo** installed on the host that runs PHP.
- **Mail users are local system accounts** (in `/etc/passwd`, LDAP/NSS or
  similar) with home directories, and **maildrop** reads `~/.mailfilter`
  for delivery.
- **Roundcube runs on the same host as those home directories.** It must be
  able to `sudo` to the users. Stock Roundcube containers, which have no
  local users, won't work unless the homes and accounts are available inside
  them.
- **The Roundcube login equals the system username**, or equals it once
  `@domain` is removed (see `mailfilter_strip_domain` below). Usernames may
  only contain `A-Z a-z 0-9 . _ -`.
- The helper uses `/bin/sh`, `getent`, `head -c`, `mktemp`, `cp`, `mv`,
  `chmod` and `awk`. These are present on any normal Linux system.
- **maildrop at `/usr/bin/maildrop`** for the final check before saving.
  If maildrop is installed elsewhere, change `MAILDROP` at the top of the
  helper. If it isn't found, that check is skipped and only the plugin's
  own syntax check applies.
- **Node.js is not needed.** The editor is shipped pre-built as
  `editor.min.js`. See [DEVELOPMENT.md](DEVELOPMENT.md) to rebuild it.

## 1. Install the plugin files

```sh
cd /path/to/roundcube/plugins
git clone <this repository> mailfilter
```

The directory **must** be named `mailfilter`.

## 2. Configure the plugin (optional)

```sh
cd mailfilter
cp config.inc.php.dist config.inc.php
```

| Option | Default | Meaning |
| --- | --- | --- |
| `mailfilter_sudo` | `/usr/bin/sudo` | Path to sudo. |
| `mailfilter_helper` | `/usr/local/bin/mailfilter-rules` | Path to the helper. Must match the sudoers rule exactly. |
| `mailfilter_strip_domain` | `false` | Set to `true` if users log in as `alice@example.com` but the system account is `alice`. |
| `mailfilter_gdbm` | `true` | Set to `false` if `maildrop -v` doesn't say "GDBM/DB extensions enabled". The syntax check then rejects `gdbmopen()` and the other GDBM functions, as maildrop does. |
| `mailfilter_folders` | `true` | Check rules against the user's mail folders (listed over IMAP) and offer to create missing ones. Set to `false` if mail isn't stored as Maildir++ folders in `~/Maildir` (e.g. Dovecot's `LAYOUT=fs`). |

You can skip this step if the defaults suit you.

**Why missing folders matter:** maildrop doesn't create folders. If a rule
delivers to `Maildir/.Some.Folder` and that folder doesn't exist, maildrop
creates a plain file called `.Some.Folder` and appends the mail to it. IMAP
clients won't show that file, and it then stops the real folder being created.
The editor flags such rules and offers a **Create folder** button, which
creates the folder over IMAP the same way Roundcube's own folder settings do.
Folder names in `.mailfilter` must match Dovecot's names on disk, which use
modified UTF-7 for anything other than plain ASCII (`Café` is `Caf&AOk-`, and
`&` is `&-`). The editor converts them for you.

## 3. Install the helper

Install the helper as root, somewhere only root can write to:

```sh
install -o root -g root -m 0755 bin/mailfilter-rules /usr/local/bin/mailfilter-rules
```

Don't point the sudoers rule at the copy inside the Roundcube directory. If
the web server user can modify the helper, it can run anything as any mail
user.

**When you update the plugin**, run the `install` command again if
`bin/mailfilter-rules` changed. The copy sudo runs is the one in
`/usr/local/bin`, not the one in the plugin directory. If the helper gained
new commands, add them to the sudoers rule too (step 5). The `list` and
`show` commands, for the history of saved versions, are new in this
version.

The helper limits rule files to 256 KB (`MAX_BYTES`). The plugin enforces the
same limit as `mailfilter::MAX_BYTES`. If you change one, change the other.

Before replacing `~/.mailfilter`, the helper runs maildrop on the new rules
with `exit;` added to the start of line 1. maildrop parses the whole file
before running any of it, so a syntax error is reported but nothing runs and
no mail is delivered. Given a file name, maildrop doesn't read
`/etc/maildroprc`. If maildrop rejects the file, the helper exits with code 3,
the old file is kept, and the user sees maildrop's message.

**Earlier versions.** Before replacing `~/.mailfilter`, the helper keeps the
old version as `~/.mailfilter.YYYYMMDDTHHMMSSZ`, named by when it was saved
(its modification time, in UTC). Saving without changing anything keeps
nothing new. After each save, old versions are deleted, by UTC day:

| Saved | Kept |
| --- | --- |
| Today | Every version |
| In the previous 7 days | The newest from each day |
| Earlier, within the last 12 months | The newest from each month |
| Before that | The newest from each year |

That is about 20 files, plus one for each year and today's. The helper's
`list` command lists them and `show` prints one (it reads the name from
standard input, so the sudoers rule needs no wildcards). Only files named
exactly like this are ever listed, shown or deleted. Earlier versions of the
helper kept a single `~/.mailfilter.bak`; the first save moves it into the
history.

## 4. Create the `mailfilter` group

The sudoers rule only lets the web server act as members of this group.

```sh
groupadd --system mailfilter
usermod -aG mailfilter alice
usermod -aG mailfilter bob
```

> **Security:** anyone who controls a user's `.mailfilter` can run commands
> as that user, because maildrop runs backtick commands and `to "|program"`
> deliveries when mail arrives. In effect, the web server can run code as
> every member of this group. Add **only ordinary mail accounts**. Never add
> root, admin accounts, accounts with sudo rights, or service accounts.

Users who aren't in the group see an error on the rules page instead of the
editor.

## 5. Install the sudoers rule

Copy `sudoers.example` to `/etc/sudoers.d/roundcube-mailfilter`. Then
replace `www-data` with the user PHP runs as: `apache` on RHEL/Fedora, or
your php-fpm pool's `user =` setting. Install it with:

```sh
install -o root -g root -m 0440 sudoers.example /etc/sudoers.d/roundcube-mailfilter
visudo -cf /etc/sudoers.d/roundcube-mailfilter
```

The rule:

```sudoers
Cmnd_Alias MAILFILTER = /usr/local/bin/mailfilter-rules read, \
                        /usr/local/bin/mailfilter-rules write, \
                        /usr/local/bin/mailfilter-rules list, \
                        /usr/local/bin/mailfilter-rules show
www-data ALL = (%mailfilter) NOPASSWD: MAILFILTER
```

Without `list` and `show` the editor still works, but the history of saved
versions isn't available.

- `(%mailfilter)` only allows switching to members of that group. Don't use
  `(ALL)` or `(ALL, !root)`; the second was bypassable in older sudo
  versions (CVE-2019-14287).
- The arguments `read` and `write` are listed exactly, so sudo rejects any
  other arguments.
- Check that `/etc/sudoers` contains `#includedir /etc/sudoers.d` (or
  `@includedir`). Most distributions include it by default.
- `visudo -cf` must report the file as valid. Ubuntu 25.10 and later use
  sudo-rs, which supports fewer settings than classic sudo; if a line in the
  file is invalid, the plugin is refused with "I'm sorry www-data".
- Only on old systems running classic sudo with `Defaults requiretty` in
  `/etc/sudoers` (e.g. RHEL/CentOS 6): add
  `Defaults!MAILFILTER !requiretty` to this file. Don't add it on sudo-rs,
  which rejects it.

## 5a. Check the web server's systemd sandbox

The helper runs inside the web server's systemd sandbox (`apache2.service`,
or your php-fpm unit), whatever its sudoers rule allows. Hardened units can
block it in two ways:

- `InaccessiblePaths=` hides `/etc/sudoers` and `/etc/sudoers.d`. sudo then
  sees no rules and refuses everything.
- `ProtectHome=read-only` stops the helper writing `~/.mailfilter`.

Check what your unit sets, including drop-ins:

```sh
systemctl cat apache2
systemctl show apache2 -p InaccessiblePaths -p ProtectHome -p ProtectSystem -p NoNewPrivileges
```

If either applies, add a drop-in with `sudo systemctl edit apache2`.
`InaccessiblePaths` is a list: the empty assignment clears it, and the next
line adds back everything you still want hidden, minus the sudoers paths.

```ini
[Service]
ProtectHome=no
InaccessiblePaths=
InaccessiblePaths=/etc/apt /etc/ssh
```

Then run `sudo systemctl restart apache2`.

This lets the web server use sudo, but only for this plugin's sudoers rule.
To see what the sandbox actually hides, look at the filesystem from inside
it:

```sh
sudo nsenter -t "$(systemctl show -p MainPID --value apache2)" -m -- findmnt -R /etc
```

## 6. Enable the plugin

In `config/config.inc.php`:

```php
$config['plugins'] = ['mailfilter', /* ... */];
```

## 7. Verify

As root, test the helper directly. Replace `www-data` and `alice` as needed:

```sh
sudo -u www-data sudo -n -u alice /usr/local/bin/mailfilter-rules read
```

This should print Alice's rules, or nothing if she has no `.mailfilter`
yet, and must not ask for a password. So should `list`, which prints her
current file and any earlier versions, one per line. These should both be
refused:

```sh
sudo -u www-data sudo -n -u root /usr/local/bin/mailfilter-rules read
sudo -u www-data sudo -n -u alice /usr/local/bin/mailfilter-rules read /etc/shadow
```

Then log in to Roundcube as that user, open **Settings → Mail filter rules**,
make a change and click **Save**. The file should be updated with mode
`-rw-------`, owned by the user, and the previous version kept as
`~/.mailfilter.` followed by when it was saved (for example
`~/.mailfilter.20261129T143005Z`).

## Troubleshooting

When the plugin can't read or save, it logs the helper's exit code and error
output to Roundcube's error log (`logs/errors.log` or syslog).

| Logged error | Cause |
| --- | --- |
| `sudo: I'm sorry www-data. I'm afraid I can't do that` | sudo-rs (Ubuntu's default sudo since 25.10) found no matching rule. If the step 7 test passes from a shell, the web server's sandbox is probably hiding the sudoers files (step 5a). Otherwise, check the same things as the row below. |
| `sudo: a password is required` | The sudoers rule doesn't match: wrong web server user, user not in `mailfilter`, or a helper path that differs from `mailfilter_helper`. |
| `sudo: unknown user` | The Roundcube login isn't a system account. Try `mailfilter_strip_domain`. |
| `effective uid is not 0` / `no new privileges` | PHP is running with `NoNewPrivileges`, so sudo can't gain privileges. Look for `NoNewPrivileges=true` (or options that imply it) in the php-fpm/httpd systemd unit and remove it with a drop-in override. |
| `mktemp: ... Read-only file system` on save (rules still load) | The web server's systemd unit has `ProtectHome=read-only` (or `ProtectSystem=strict`). The helper inherits that sandbox. See step 5a. Unix permissions still stop the web server user writing to home directories itself. |
| `proc_open failed` | `proc_open` is disabled in PHP. |
| Permission denied running sudo (RHEL/Fedora) | SELinux stops httpd/php-fpm from running sudo. Allow it with a local policy module, or run in permissive mode to confirm. |
| `rules exceed 262144 bytes` | The file is over the size limit. See step 3. |
| "Not saved: maildrop rejected the rules" although the editor showed no errors | maildrop disagrees with the plugin's syntax check. That shouldn't happen for maildrop 3.2.1; please report it with the rules that triggered it. For other maildrop versions, see [DEVELOPMENT.md](DEVELOPMENT.md). |

If the rules page shows "Could not read your mail filter rules", the editor
is disabled on purpose. Saving would otherwise overwrite the real file with
an empty one.
