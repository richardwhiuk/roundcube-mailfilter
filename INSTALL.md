# Installing the mailfilter plugin

This plugin lets Roundcube users view and edit their maildrop `~/.mailfilter`
file from **Settings → Mail filter rules**.

The web server can't write a user's `.mailfilter` file directly, because
maildrop requires the file to be owned by the user and not writable by
anyone else. Instead, the plugin runs a small helper (`mailfilter-rules`)
through `sudo` as the mail user. The helper can only read or replace that
user's own `~/.mailfilter`.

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
- The helper uses `/bin/sh`, `getent`, `head -c`, `mktemp`, `cp`, `mv` and
  `chmod`. These are present on any normal Linux system.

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

You can skip this step if the defaults suit you.

## 3. Install the helper

Install the helper as root, somewhere only root can write to:

```sh
install -o root -g root -m 0755 bin/mailfilter-rules /usr/local/bin/mailfilter-rules
```

Don't point the sudoers rule at the copy inside the Roundcube directory. If
the web server user can modify the helper, it can run anything as any mail
user.

The helper limits rule files to 64 KB (`MAX_BYTES`). The plugin enforces the
same limit as `mailfilter::MAX_BYTES`. If you change one, change the other.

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
                        /usr/local/bin/mailfilter-rules write
Defaults!MAILFILTER !requiretty
www-data ALL = (%mailfilter) NOPASSWD: MAILFILTER
```

- `(%mailfilter)` only allows switching to members of that group. Don't use
  `(ALL)` or `(ALL, !root)`; the second was bypassable in older sudo
  versions (CVE-2019-14287).
- The arguments `read` and `write` are listed exactly, so sudo rejects any
  other arguments.
- Check that `/etc/sudoers` contains `#includedir /etc/sudoers.d` (or
  `@includedir`). Most distributions include it by default.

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
yet, and must not ask for a password. These should both be refused:

```sh
sudo -u www-data sudo -n -u root /usr/local/bin/mailfilter-rules read
sudo -u www-data sudo -n -u alice /usr/local/bin/mailfilter-rules read /etc/shadow
```

Then log in to Roundcube as that user, open **Settings → Mail filter rules**,
make a change and click **Save**. The file should be updated with mode
`-rw-------`, owned by the user, and the previous version kept as
`~/.mailfilter.bak`.

## Troubleshooting

When the plugin can't read or save, it logs the helper's exit code and error
output to Roundcube's error log (`logs/errors.log` or syslog).

| Logged error | Cause |
| --- | --- |
| `sudo: a password is required` | The sudoers rule doesn't match: wrong web server user, user not in `mailfilter`, or a helper path that differs from `mailfilter_helper`. |
| `sudo: unknown user` | The Roundcube login isn't a system account. Try `mailfilter_strip_domain`. |
| `effective uid is not 0` / `no new privileges` | PHP is running with `NoNewPrivileges`, so sudo can't gain privileges. Look for `NoNewPrivileges=true` (or options that imply it) in the php-fpm/httpd systemd unit and remove it with a drop-in override. |
| `proc_open failed` | `proc_open` is disabled in PHP. |
| Permission denied running sudo (RHEL/Fedora) | SELinux stops httpd/php-fpm from running sudo. Allow it with a local policy module, or run in permissive mode to confirm. |
| `rules exceed 65536 bytes` | The file is over the size limit. See step 3. |

If the rules page shows "Could not read your mail filter rules", the editor
is disabled on purpose. Saving would otherwise overwrite the real file with
an empty one.
