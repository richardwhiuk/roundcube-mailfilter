<?php

/**
 * Mailfilter plugin
 *
 * Lets users view and edit their ~/.mailfilter (maildrop) file. The file is
 * read and written by a small helper run via sudo as the mail user; see
 * INSTALL.md.
 *
 * @version 0.1.0
 * @author Richard Whitehouse <richard@whiuk.com>
 * @license MIT
 */
require_once __DIR__ . '/lib/MaildropSyntax.php';
require_once __DIR__ . '/lib/MessageHeaders.php';
require_once __DIR__ . '/lib/RulesHistory.php';

class mailfilter extends rcube_plugin
{
	public $task = 'mail|settings';
	public $version = '0.1.0';

	/** Must not exceed MAX_BYTES in bin/mailfilter-rules. */
	const MAX_BYTES = 262144;

	/** Helper exit code meaning maildrop rejected the new rules. */
	const HELPER_REJECTED = 3;

	/** Helper exit code meaning the version asked for doesn't exist (any more). */
	const HELPER_NO_VERSION = 4;

	/** The raw headers sent to the "Create rule" dialog are cut at this size. */
	const MAX_HEADER_BYTES = 65536;

	/** Rules to show instead of the file contents (after a failed save). */
	private $rules_override = null;

	/** With $rules_override: the hash of the file those edits started from. */
	private $base_hash = '';

	/** Problems found in rejected rules: [['line' => int, 'message' => string], ...] */
	private $problems = [];

	/**
	 * Plugin initialization
	 */
	public function init()
	{
		$this->load_config();
		$this->add_texts('localization/');

		$rcmail = rcmail::get_instance();

		if ($rcmail->task === 'settings') {
			$this->add_hook('settings_actions', [$this, 'settings_hook']);
			$this->register_action('plugin.mailfilter.rules', [$this, 'rules_action']);
			$this->register_action('plugin.mailfilter.save', [$this, 'save_action']);
			$this->register_action('plugin.mailfilter.createfolder', [$this, 'createfolder_action']);
			$this->register_action('plugin.mailfilter.history', [$this, 'history_action']);
			$this->register_action('plugin.mailfilter.version', [$this, 'version_action']);

			if (strpos((string) $rcmail->action, 'plugin.mailfilter') === 0) {
				// editor.min.js is optional: without it the plain textarea is used.
				if (is_file($this->home . '/editor.min.js')) {
					$this->include_script('editor.min.js');
				}
				$this->include_script('client.js');
				$this->include_stylesheet('mailfilter.css');
			}
			return;
		}

		// Mail: the "Create rule" button and its dialog (see mail.js).
		$this->register_action('plugin.mailfilter.message', [$this, 'message_action']);
		$this->register_action('plugin.mailfilter.addrule', [$this, 'addrule_action']);
		$this->register_action('plugin.mailfilter.createfolder', [$this, 'createfolder_action']);
		$this->register_action('plugin.mailfilter.candidates', [$this, 'candidates_action']);
		$this->register_action('plugin.mailfilter.move', [$this, 'move_action']);
		$this->register_action('plugin.mailfilter.scan', [$this, 'scan_action']);
		$this->register_action('plugin.mailfilter.scanheaders', [$this, 'scanheaders_action']);

		if ($rcmail->output->type === 'html' && in_array((string) $rcmail->action, ['', 'index', 'show'], true)) {
			$this->mail_ui();
		}
	}

	/**
	 * Adds the "Create rule" toolbar button to the message list and view,
	 * and "Run rules" next to Select / Threads / Options in the list.
	 */
	private function mail_ui()
	{
		$rcmail = rcmail::get_instance();
		// Without the dialog's script the button would do nothing.
		if (!is_file($this->home . '/message.min.js')) {
			return;
		}

		$this->add_button([
			'type'       => 'link',
			'command'    => 'plugin.mailfilter.createrule',
			'label'      => 'mailfilter.createrule',
			'title'      => 'mailfilter.createruletitle',
			'class'      => 'button mailfilter disabled',
			'classact'   => 'button mailfilter',
			'innerclass' => 'inner',
		], 'toolbar');

		if ((string) $rcmail->action !== 'show') {
			$this->add_button([
				'type'       => 'link',
				'command'    => 'plugin.mailfilter.runrules',
				'label'      => 'mailfilter.runrules',
				'title'      => 'mailfilter.runrulestitle',
				'class'      => 'runrules disabled',
				'classact'   => 'runrules',
				'innerclass' => 'inner',
			], 'listcontrols');
		}

		$this->include_script('message.min.js');
		$this->include_script('mail.js');
		$this->include_stylesheet('mailfilter.css');
		$skin = $this->local_skin_path();
		if (is_file($this->home . '/' . $skin . '/mail.css')) {
			$this->include_stylesheet($skin . '/mail.css');
		}
		$rcmail->output->add_label('mailfilter.createrule', 'mailfilter.addrule', 'mailfilter.ruleadded',
			'mailfilter.noresponse', 'mailfilter.move', 'mailfilter.runrules', 'cancel', 'close');
		$rcmail->output->set_env('mailfilter_rules_url', $rcmail->url(['_task' => 'settings', '_action' => 'plugin.mailfilter.rules']));
	}

	public function settings_hook($data)
	{
		$data['actions'][] = [
			'label'  => 'mailfilter.rules',
			'title'  => 'mailfilter.rules',
			'class'  => 'rcmMailfilterRules',
			'type'   => 'link',
			'action' => 'plugin.mailfilter.rules',
		];
		return $data;
	}

	public function rules_action()
	{
		$rcmail = rcmail::get_instance();
		$rcmail->output->set_pagetitle($this->gettext('rules'));
		$rcmail->output->add_label('mailfilter.fixerrors', 'mailfilter.finishediting', 'mailfilter.discarded', 'mailfilter.discardconfirm',
			'mailfilter.ruleplaced', 'mailfilter.finishfirst', 'mailfilter.restored', 'mailfilter.noresponse',
			'mailfilter.reviewunavailable');
		$folders = $this->maildir_folders();
		if ($folders !== null) {
			$rcmail->output->set_env('mailfilter_folders', $folders);
		}
		$rcmail->output->add_handlers(['ruleform' => [$this, 'rule_form']]);
		$rcmail->output->send('mailfilter.rules');
	}

	/**
	 * The user's mail folders as .mailfilter names them: Maildir++ names
	 * relative to ~/Maildir ("Shopping.Beer 52"), in modified UTF-7 as
	 * Dovecot stores them on disk. The inbox is left out (it is "Maildir").
	 *
	 * Returns null if they can't be listed, or the check is turned off.
	 */
	private function maildir_folders()
	{
		$rcmail = rcmail::get_instance();
		if (!$rcmail->config->get('mailfilter_folders', true)) {
			return null;
		}
		try {
			$storage = $rcmail->get_storage();
			$list = $storage->list_folders('', '*', 'mail');
		} catch (Exception $e) {
			return null;
		}
		if (!is_array($list)) {
			return null;
		}
		$out = [];
		foreach ($list as $imap) {
			$name = $this->maildir_name($storage, $imap);
			if ($name !== null && $name !== '') {
				$out[] = $name;
			}
		}
		sort($out);
		return $out;
	}

	/**
	 * An IMAP folder's name as .mailfilter names it: '' for the inbox, a
	 * Maildir++ name for the user's own folders, or null for folders that
	 * aren't in the user's Maildir (shared and other users' folders).
	 */
	private function maildir_name($storage, $imap)
	{
		if (strtoupper($imap) === 'INBOX') {
			return '';
		}
		foreach ($this->other_namespaces($storage) as $p) {
			if ($p !== '' && strpos($imap, $p) === 0) {
				return null;
			}
		}
		list($prefix, $delimiter) = $this->personal_namespace($storage);
		if ($prefix !== '') {
			if (strpos($imap, $prefix) !== 0) {
				return null;
			}
			$imap = substr($imap, strlen($prefix));
		}
		return $delimiter === '.' ? $imap : str_replace($delimiter, '.', $imap);
	}

	/** [prefix, delimiter] of the personal IMAP namespace. */
	private function personal_namespace($storage)
	{
		$delimiter = (string) $storage->get_hierarchy_delimiter();
		$prefix = '';
		$ns = $storage->get_namespace('personal');
		if (is_array($ns) && !empty($ns[0]) && is_array($ns[0])) {
			$prefix = (string) $ns[0][0];
			if (!empty($ns[0][1])) {
				$delimiter = (string) $ns[0][1];
			}
		}
		return [$prefix, $delimiter !== '' ? $delimiter : '.'];
	}

	/** Prefixes of the shared and other-users IMAP namespaces. */
	private function other_namespaces($storage)
	{
		$out = [];
		foreach (['other', 'shared'] as $type) {
			$ns = $storage->get_namespace($type);
			if (is_array($ns)) {
				foreach ($ns as $n) {
					if (is_array($n) && isset($n[0])) {
						$out[] = (string) $n[0];
					}
				}
			}
		}
		return $out;
	}

	/**
	 * AJAX: creates a mail folder, named as .mailfilter names it
	 * ("Shopping.Beer 52"), and replies with the new list of folders.
	 */
	public function createfolder_action()
	{
		$rcmail = rcmail::get_instance();
		$name = (string) rcube_utils::get_input_value('_folder', rcube_utils::INPUT_POST, true);

		// Same rules as the visual editor: Maildir++ segments separated by
		// dots, none empty, no characters that would break the rule.
		if ($name === '' || !preg_match('/^[^.\/"\\\\$\r\n]+(\.[^.\/"\\\\$\r\n]+)*$/D', $name)) {
			return $this->folder_error($this->gettext('folderinvalid'));
		}

		$storage = $rcmail->get_storage();
		list($prefix, $delimiter) = $this->personal_namespace($storage);
		$imap = $this->imap_name($storage, $name);

		if (!$storage->folder_exists($imap) && !$storage->create_folder($imap, true)) {
			return $this->folder_error($this->gettext('foldercreatefailed'));
		}

		$rcmail->output->command('plugin.mailfilter_folders', [
			'folders' => $this->maildir_folders() ?: [],
			'created' => $this->folder_path($storage, $name, $prefix, $delimiter),
		]);
		$rcmail->output->show_message('mailfilter.foldercreated', 'confirmation');
		$rcmail->output->send();
	}

	/** The IMAP name of a folder named as .mailfilter names it ('' is the inbox). */
	private function imap_name($storage, $name)
	{
		if ($name === '') {
			return 'INBOX';
		}
		list($prefix, $delimiter) = $this->personal_namespace($storage);
		return $prefix . ($delimiter === '.' ? $name : str_replace('.', $delimiter, $name));
	}

	/**
	 * A created folder and the folders above it, top first, for adding to
	 * the mail view's folder list: [['id' => IMAP name, 'name' => shown
	 * name, 'parent' => IMAP name or null, 'virtual' => true if it isn't a
	 * real folder (a parent that only exists as part of the path)], ...].
	 */
	private function folder_path($storage, $name, $prefix, $delimiter)
	{
		$out = [];
		// With a prefix like "INBOX.", top-level folders are under INBOX.
		$parent = $prefix !== '' ? rtrim($prefix, $delimiter) : null;
		$id = null;
		foreach (explode('.', $name) as $part) {
			$id = $id === null ? $prefix . $part : $id . $delimiter . $part;
			$out[] = [
				'id'      => $id,
				'name'    => rcube_charset::convert($part, 'UTF7-IMAP'),
				'parent'  => $parent,
				'virtual' => !$storage->folder_exists($id),
			];
			$parent = $id;
		}
		return $out;
	}

	private function folder_error($message)
	{
		$rcmail = rcmail::get_instance();
		$rcmail->output->command('plugin.mailfilter_folder_error', ['message' => $message]);
		$rcmail->output->send();
	}

	public function save_action()
	{
		$rcmail = rcmail::get_instance();

		if ($_SERVER['REQUEST_METHOD'] !== 'POST' || !$rcmail->check_request()) {
			$rcmail->output->show_message('invalidrequest', 'error');
			return $this->rules_action();
		}

		$rules = (string) rcube_utils::get_input_value('_rules', rcube_utils::INPUT_POST, true);
		$hash = (string) rcube_utils::get_input_value('_hash', rcube_utils::INPUT_POST);
		$result = $this->save_rules($rules, $hash);

		if ($result['status'] !== 'ok') {
			// Show the user's edits again, which aren't saved.
			$this->rules_override = $result['rules'];
			$this->base_hash = $hash;
		}

		switch ($result['status']) {
		case 'ok':
			$rcmail->output->show_message('successfullysaved', 'confirmation');
			break;
		case 'conflict':
			// Saving again replaces the file as it is now.
			$this->base_hash = $result['hash'];
			$rcmail->output->show_message('mailfilter.changed', 'warning');
			break;
		case 'invalid':
			$this->problems = $result['problems'];
			$rcmail->output->show_message('mailfilter.invalidrules', 'error', $this->problems[0]);
			break;
		case 'rejected':
			$this->problems = $result['problems'];
			$rcmail->output->set_env('mailfilter_errors', $this->problems);
			$rcmail->output->show_message('mailfilter.rejected', 'error', ['message' => $result['message']]);
			break;
		case 'invaliduser':
			$this->rules_override = null;
			$rcmail->output->show_message('mailfilter.invaliduser', 'error');
			break;
		default: // toolarge, failed
			$rcmail->output->show_message('mailfilter.' . ($result['status'] === 'toolarge' ? 'toolarge' : 'savefailed'), 'error');
		}

		return $this->rules_action();
	}

	/**
	 * Checks and saves new rules, unless the file has changed since the
	 * editor read it (its hash is no longer $base_hash): then saving would
	 * lose the other change, such as a rule added from a message while the
	 * rules page was open.
	 *
	 * @return array ['status' => 'ok'|'conflict'|'toolarge'|'invalid'|'rejected'|'failed'|'invaliduser',
	 *                'rules' => the rules as normalized, 'problems' => [...], 'message' => string,
	 *                'hash' => hash of the file now (after saving, or on conflict)]
	 */
	private function save_rules($rules, $base_hash)
	{
		$rcmail = rcmail::get_instance();
		$out = ['status' => 'failed', 'rules' => '', 'problems' => [], 'message' => '', 'hash' => ''];

		$rules = str_replace(["\r\n", "\r"], "\n", (string) $rules);
		if ($rules !== '' && substr($rules, -1) !== "\n") {
			$rules .= "\n";
		}
		$out['rules'] = $rules;

		if (strlen($rules) > self::MAX_BYTES) {
			$out['status'] = 'toolarge';
			return $out;
		}

		// Check the syntax before going near the real file. The same checker
		// runs in the browser, so this only fires without JavaScript or if
		// the user saved despite the errors shown there.
		$check = MaildropSyntax::check($rules, (bool) $rcmail->config->get('mailfilter_gdbm', true));
		if (!$check['ok']) {
			foreach ($check['errors'] as $e) {
				$out['problems'][] = [
					'line'    => $e['line'],
					'message' => $e['message'] . (!empty($e['hint']) ? ' ' . $e['hint'] : ''),
				];
			}
			$out['status'] = 'invalid';
			$out['message'] = $out['problems'][0]['message'];
			return $out;
		}

		// Has the file changed since the editor read it?
		$current = $this->run_helper('read');
		if ($current === null) {
			$out['status'] = 'invaliduser';
			return $out;
		}
		if ($current['code'] !== 0) {
			$this->log_failure('read', $current);
			return $out;
		}
		$out['hash'] = hash('sha256', $current['stdout']);
		if (!hash_equals($out['hash'], (string) $base_hash)) {
			$out['status'] = 'conflict';
			return $out;
		}

		$result = $this->run_helper('write', $rules);
		if ($result === null) {
			$out['status'] = 'invaliduser';
		} elseif ($result['code'] === self::HELPER_REJECTED) {
			// maildrop itself rejected the file (see bin/mailfilter-rules).
			$out['status'] = 'rejected';
			$out['problems'] = $this->parse_maildrop_errors($result['stderr']);
			$out['message'] = $out['problems'] ? $out['problems'][0]['message'] : $result['stderr'];
		} elseif ($result['code'] !== 0) {
			$this->log_failure('write', $result);
		} else {
			$out['status'] = 'ok';
			$out['hash'] = hash('sha256', $rules);
		}
		return $out;
	}

	/**
	 * AJAX, for the History tab: the saved versions of the rules, the
	 * current file first, then the backups the helper keeps, newest first.
	 */
	public function history_action()
	{
		$rcmail = rcmail::get_instance();
		$result = $this->run_helper('list');
		if ($result === null) {
			return $this->history_error('invaliduser');
		}
		if ($result['code'] !== 0) {
			// Most likely the helper or the sudoers rule predates "list".
			$this->log_failure('list', $result);
			return $this->history_error('historyunavailable');
		}

		$versions = [];
		foreach (RulesHistory::parse($result['stdout']) as $v) {
			$versions[] = $v + [
				'date' => $rcmail->format_date($v['time']),
				'full' => $rcmail->format_date($v['time'], $rcmail->config->get('date_long', 'Y-m-d H:i')),
			];
		}
		$rcmail->output->command('plugin.mailfilter_history', ['versions' => $versions]);
		$rcmail->output->send();
	}

	/**
	 * AJAX, for the History tab: one version's text (_name, as listed by
	 * history_action: ".mailfilter" for the current file).
	 */
	public function version_action()
	{
		$rcmail = rcmail::get_instance();
		$name = rcube_utils::get_input_value('_name', rcube_utils::INPUT_GET);
		if (!RulesHistory::is_version($name)) {
			return $this->history_error('versionmissing', $name);
		}

		$result = $name === '.mailfilter' ? $this->run_helper('read') : $this->run_helper('show', $name . "\n");
		if ($result === null) {
			return $this->history_error('invaliduser', $name);
		}
		if ($result['code'] === self::HELPER_NO_VERSION) {
			return $this->history_error('versionmissing', $name);
		}
		if ($result['code'] !== 0) {
			$this->log_failure($name === '.mailfilter' ? 'read' : 'show', $result);
			return $this->history_error('historyunavailable', $name);
		}
		if (!mb_check_encoding($result['stdout'], 'UTF-8')) {
			return $this->history_error('versionnotutf8', $name);
		}

		$rcmail->output->command('plugin.mailfilter_version', ['name' => $name, 'text' => $result['stdout']]);
		$rcmail->output->send();
	}

	private function history_error($label, $name = null)
	{
		$rcmail = rcmail::get_instance();
		$rcmail->output->command('plugin.mailfilter_history_error', [
			'name'    => is_string($name) ? $name : null,
			'message' => $this->gettext($label),
		]);
		$rcmail->output->send();
	}

	/**
	 * AJAX, for the "Create rule" dialog: the selected message's headers,
	 * the user's rules and the hash to save them against, and their folders.
	 */
	public function message_action()
	{
		$rcmail = rcmail::get_instance();
		$fail = function ($label) use ($rcmail) {
			$rcmail->output->command('plugin.mailfilter_message_error', ['message' => $this->gettext($label)]);
			$rcmail->output->send();
		};

		$uids = rcmail::get_uids(null, null, $multi, rcube_utils::INPUT_GET);
		$mbox = is_array($uids) && count($uids) === 1 ? (string) key($uids) : '';
		$list = $mbox !== '' ? (array) current($uids) : [];
		if (count($list) !== 1 || !preg_match('/^\d+$/D', (string) $list[0])) {
			return $fail('messagefailed');
		}
		$uid = (string) $list[0];

		$storage = $rcmail->get_storage();
		$storage->set_folder($mbox);
		$raw = $storage->get_raw_headers($uid);
		if (!is_string($raw) || trim($raw) === '') {
			return $fail('messagefailed');
		}

		$result = $this->run_helper('read');
		if ($result === null) {
			return $fail('invaliduser');
		}
		if ($result['code'] !== 0) {
			$this->log_failure('read', $result);
			return $fail('readfailed');
		}
		$rules = $result['stdout'];
		if (!mb_check_encoding($rules, 'UTF-8')) {
			return $fail('notutf8');
		}

		$folders = $this->maildir_folders();
		$rcmail->output->command('plugin.mailfilter_message', [
			'headers' => $this->message_headers(substr($raw, 0, self::MAX_HEADER_BYTES)),
			// The message's folder as .mailfilter names it ('' for the inbox,
			// null if unknown or not in the user's Maildir).
			'folder'  => $folders === null ? null : $this->maildir_name($storage, $mbox),
			// For moving messages afterwards (see candidates_action).
			'mbox'    => $mbox,
			'uid'     => $uid,
			'folders' => $folders,
			'rules'   => $rules,
			'hash'    => hash('sha256', $rules),
		]);
		$rcmail->output->send();
	}

	/**
	 * The message's headers for the dialog:
	 * - from, to, cc, replyTo, sender: decoded address lists, for the
	 *   conditions offered;
	 * - listId, subject: values as maildrop matches them (decoded);
	 * - lines: every header as maildrop matches patterns against it,
	 *   [[name, value], ...]: values decoded to UTF-8, address headers
	 *   written as address lists, folded lines joined;
	 * - hasaddr: the lower-cased addresses hasaddr() looks for.
	 * Any bytes that aren't UTF-8 are dropped.
	 */
	private function message_headers($raw)
	{
		$fields = MessageHeaders::parse($raw);
		$decode = function ($value) {
			$out = [];
			foreach ((array) rcube_mime::decode_address_list($value, null, true) as $a) {
				$address = isset($a['mailto']) ? trim((string) $a['mailto']) : '';
				if ($address === '' || strpos($address, '@') === false || isset($out[strtolower($address)])) {
					continue;
				}
				$out[strtolower($address)] = [
					'name'    => rcube_charset::clean(isset($a['name']) ? trim((string) $a['name']) : ''),
					'address' => rcube_charset::clean($address),
				];
			}
			return array_values($out);
		};
		$addresses = function ($name) use ($fields, $decode) {
			$value = MessageHeaders::joined($fields, $name);
			return $value === '' ? [] : $decode($value);
		};
		$text = function ($value) {
			return rcube_charset::clean(trim(str_replace(["\r", "\n"], ' ', (string) rcube_mime::decode_header($value))));
		};

		return array_merge([
			'from'    => $addresses('from'),
			'to'      => $addresses('to'),
			'cc'      => $addresses('cc'),
			'replyTo' => $addresses('reply-to'),
			'sender'  => $addresses('sender'),
			'listId'  => $text(MessageHeaders::first($fields, 'list-id')),
			'subject' => $text(MessageHeaders::first($fields, 'subject')),
		], $this->maildrop_view($raw));
	}

	/**
	 * How maildrop sees a message's headers (see message_headers()):
	 * ['lines' => [[name, value], ...], 'hasaddr' => [address, ...]].
	 */
	private function maildrop_view($raw, $only = null)
	{
		$fields = MessageHeaders::parse($raw);
		$decode = function ($value) {
			$out = [];
			foreach ((array) rcube_mime::decode_address_list($value, null, true) as $a) {
				$address = isset($a['mailto']) ? trim((string) $a['mailto']) : '';
				if ($address === '' || strpos($address, '@') === false || isset($out[strtolower($address)])) {
					continue;
				}
				$name = isset($a['name']) ? trim((string) $a['name']) : '';
				$out[strtolower($address)] = rcube_charset::clean($name !== '' ? $name . ' <' . $address . '>' : $address);
			}
			return $out;
		};

		$lines = [];
		foreach (MessageHeaders::lines($raw) as $line) {
			list($name, $value) = $line;
			// Only the headers the rules look at, if they are known.
			if ($only !== null && !in_array(strtolower($name), $only, true)) {
				continue;
			}
			if (in_array(strtolower($name), MessageHeaders::ADDRESS_HEADERS, true)) {
				$value = implode(', ', $decode($value));
			} else {
				$value = rcube_charset::clean(trim(str_replace(["\r", "\n"], ' ', (string) rcube_mime::decode_header($value))));
			}
			$lines[] = [rcube_charset::clean($name), $value];
		}

		$hasaddr = [];
		foreach (MessageHeaders::HASADDR_HEADERS as $name) {
			$value = MessageHeaders::joined($fields, $name);
			if ($value !== '') {
				$hasaddr = array_merge($hasaddr, array_keys($decode($value)));
			}
		}

		return ['lines' => $lines, 'hasaddr' => array_values(array_unique($hasaddr))];
	}

	/** Most messages scanheaders_action() returns at once. */
	const SCAN_BATCH = 200;

	/**
	 * AJAX, for "Run rules": the messages in a folder (UIDs, oldest
	 * first), the user's rules and folders, and the folder as .mailfilter
	 * names it ('' for the inbox, null if it isn't in the user's Maildir).
	 */
	public function scan_action()
	{
		$rcmail = rcmail::get_instance();
		$fail = function ($label) use ($rcmail) {
			$rcmail->output->command('plugin.mailfilter_scan_error', ['message' => $this->gettext($label)]);
			$rcmail->output->send();
		};

		$mbox = (string) rcube_utils::get_input_value('_mbox', rcube_utils::INPUT_GET, true);
		$storage = $rcmail->get_storage();
		if ($mbox === '' || !$storage->check_connection()) {
			return $fail('searchfailed');
		}
		$index = $storage->conn->search($mbox, 'UNDELETED', true);
		if (!$index || $index->is_error()) {
			return $fail('searchfailed');
		}
		$uids = array_map('intval', (array) $index->get());
		sort($uids, SORT_NUMERIC);

		$result = $this->run_helper('read');
		if ($result === null) {
			return $fail('invaliduser');
		}
		if ($result['code'] !== 0) {
			$this->log_failure('read', $result);
			return $fail('readfailed');
		}
		if (!mb_check_encoding($result['stdout'], 'UTF-8')) {
			return $fail('notutf8');
		}

		$rcmail->output->command('plugin.mailfilter_scan', [
			'uids'    => $uids,
			'folder'  => $this->maildir_name($storage, $mbox),
			'folders' => $this->maildir_folders(),
			'rules'   => $result['stdout'],
		]);
		$rcmail->output->send();
	}

	/**
	 * AJAX, for "Run rules": a batch of messages (_uids, in _mbox) with
	 * their headers as maildrop sees them, and the sender, subject and date
	 * to show. _fields: a JSON list of the (lower-case) header names the
	 * rules look at, or null for all; other header lines aren't sent.
	 */
	public function scanheaders_action()
	{
		$rcmail = rcmail::get_instance();
		$fail = function () use ($rcmail) {
			$rcmail->output->command('plugin.mailfilter_scanheaders_error', ['message' => $this->gettext('searchfailed')]);
			$rcmail->output->send();
		};

		$mbox = (string) rcube_utils::get_input_value('_mbox', rcube_utils::INPUT_POST, true);
		$uids = array_values(array_filter(explode(',', (string) rcube_utils::get_input_value('_uids', rcube_utils::INPUT_POST)), 'strlen'));
		$only = json_decode((string) rcube_utils::get_input_value('_fields', rcube_utils::INPUT_POST, true), true);
		if ($mbox === '' || !$uids || count($uids) > self::SCAN_BATCH || preg_grep('/^\d+$/', $uids, PREG_GREP_INVERT)) {
			return $fail();
		}
		if (is_array($only)) {
			$only = array_values(array_filter(array_map('strtolower', array_filter($only, 'is_string')), function ($h) {
				return preg_match('/^[a-z][a-z0-9-]*$/D', $h);
			}));
		} else {
			$only = null;
		}

		$storage = $rcmail->get_storage();
		if (!$storage->check_connection()) {
			return $fail();
		}
		// One FETCH for the whole batch. The raw header block of each
		// message is in ->bodypart['HEADER'] (see rcube_imap_generic::fetch).
		$raw = [];
		$fetched = $storage->conn->fetch($mbox, implode(',', $uids), true, ['BODY.PEEK[HEADER]']);
		if (is_array($fetched)) {
			foreach ($fetched as $m) {
				if (isset($m->uid, $m->bodypart['HEADER'])) {
					$raw[(string) $m->uid] = (string) $m->bodypart['HEADER'];
				}
			}
		} else {
			// Fall back to one message at a time.
			$storage->set_folder($mbox);
			foreach ($uids as $uid) {
				$h = $storage->get_raw_headers($uid);
				if (is_string($h)) {
					$raw[$uid] = $h;
				}
			}
		}

		$messages = [];
		foreach ($uids as $uid) {
			if (!isset($raw[$uid]) || trim($raw[$uid]) === '') {
				continue;
			}
			$headers = substr($raw[$uid], 0, self::MAX_HEADER_BYTES);
			$fields = MessageHeaders::parse($headers);
			$from = (array) rcube_mime::decode_address_list(MessageHeaders::joined($fields, 'from'), 1, true);
			$from = $from ? array_values($from)[0] : [];
			$messages[] = ['uid' => $uid] + $this->maildrop_view($headers, $only) + [
				'from'    => rcube_charset::clean(!empty($from['name']) ? $from['name'] : (isset($from['mailto']) ? $from['mailto'] : '')),
				'subject' => rcube_charset::clean(trim((string) rcube_mime::decode_header(MessageHeaders::first($fields, 'subject')))),
				'date'    => rcube_charset::clean(MessageHeaders::first($fields, 'date')),
			];
		}

		$rcmail->output->command('plugin.mailfilter_scanheaders', ['messages' => $messages]);
		$rcmail->output->send();
	}

	/** Most messages candidates_action() sends for checking. */
	const MAX_CANDIDATES = 200;

	/** Most messages move_action() moves at once. */
	const MAX_MOVE = 1000;

	/**
	 * AJAX, for the "Create rule" dialog after adding a rule: messages in
	 * a folder that might match it, found by an IMAP search, with their
	 * headers as maildrop sees them. The browser then checks each against
	 * the rules (IMAP's substring search only narrows them down).
	 *
	 * _search: {"op": "and"|"or", "terms": [{"headers": [name, ...],
	 * "text": string}, ...]}. A term matches if any of its headers contains
	 * the text; terms are joined by op.
	 */
	public function candidates_action()
	{
		$rcmail = rcmail::get_instance();
		$fail = function () use ($rcmail) {
			$rcmail->output->command('plugin.mailfilter_candidates_error', ['message' => $this->gettext('searchfailed')]);
			$rcmail->output->send();
		};

		$mbox = (string) rcube_utils::get_input_value('_mbox', rcube_utils::INPUT_GET, true);
		$skip = (string) rcube_utils::get_input_value('_uid', rcube_utils::INPUT_GET);
		$search = json_decode((string) rcube_utils::get_input_value('_search', rcube_utils::INPUT_GET, true), true);
		$criteria = $this->search_criteria($search);
		if ($mbox === '' || $criteria === null) {
			return $fail();
		}

		$storage = $rcmail->get_storage();
		if (!$storage->check_connection()) {
			return $fail();
		}
		// The connection's own search: rcube_imap::search() would replace
		// the message list's search.
		$charset = preg_match('/[\x80-\xff]/', $criteria) ? 'CHARSET UTF-8 ' : '';
		$index = $storage->conn->search($mbox, $charset . 'UNDELETED ' . $criteria, true);
		if (!$index || $index->is_error()) {
			return $fail();
		}
		$uids = array_values(array_filter(array_map('strval', (array) $index->get()), function ($u) use ($skip) {
			return $u !== $skip;
		}));
		// The newest first.
		rsort($uids, SORT_NUMERIC);
		$total = count($uids);

		$storage->set_folder($mbox);
		$messages = [];
		foreach (array_slice($uids, 0, self::MAX_CANDIDATES) as $uid) {
			$raw = $storage->get_raw_headers($uid);
			if (is_string($raw) && trim($raw) !== '') {
				$messages[] = ['uid' => $uid] + $this->maildrop_view(substr($raw, 0, self::MAX_HEADER_BYTES));
			}
		}

		$rcmail->output->command('plugin.mailfilter_candidates', [
			'total'    => $total,
			'messages' => $messages,
		]);
		$rcmail->output->send();
	}

	/** An IMAP SEARCH key for a search from the dialog (see candidates_action), or null. */
	private function search_criteria($search)
	{
		if (!is_array($search) || !isset($search['terms']) || !is_array($search['terms']) || !$search['terms']
			|| count($search['terms']) > 20) {
			return null;
		}
		$or = function ($keys) {
			// OR takes two keys: OR a (OR b c).
			$out = array_pop($keys);
			while ($keys) {
				$out = 'OR ' . array_pop($keys) . ' ' . $out;
			}
			return $out;
		};
		$terms = [];
		foreach ($search['terms'] as $term) {
			$text = isset($term['text']) ? (string) $term['text'] : '';
			$headers = isset($term['headers']) && is_array($term['headers']) ? $term['headers'] : [];
			if ($text === '' || strlen($text) > 500 || !$headers || count($headers) > 4 || preg_match('/[\r\n]/', $text)) {
				return null;
			}
			$keys = [];
			foreach ($headers as $h) {
				if (!is_string($h) || !preg_match('/^[A-Za-z][A-Za-z0-9-]*$/D', $h)) {
					return null;
				}
				$keys[] = 'HEADER ' . $h . ' ' . rcube_imap_generic::escape($text);
			}
			$terms[] = count($keys) > 1 ? '(' . $or($keys) . ')' : $keys[0];
		}
		$op = isset($search['op']) && $search['op'] === 'or' ? 'or' : 'and';
		return $op === 'or' && count($terms) > 1 ? '(' . $or($terms) . ')' : '(' . implode(' ', $terms) . ')';
	}

	/**
	 * AJAX, for the "Create rule" dialog: moves messages (_uids, from
	 * _mbox) to a folder named as .mailfilter names it (_folder).
	 */
	public function move_action()
	{
		$rcmail = rcmail::get_instance();
		$fail = function () use ($rcmail) {
			$rcmail->output->command('plugin.mailfilter_move_error', ['message' => $this->gettext('movefailed')]);
			$rcmail->output->send();
		};
		if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
			return $fail();
		}

		$mbox = (string) rcube_utils::get_input_value('_mbox', rcube_utils::INPUT_POST, true);
		$folder = (string) rcube_utils::get_input_value('_folder', rcube_utils::INPUT_POST, true);
		$uids = array_values(array_filter(explode(',', (string) rcube_utils::get_input_value('_uids', rcube_utils::INPUT_POST)), 'strlen'));
		if ($mbox === '' || !$uids || count($uids) > self::MAX_MOVE || preg_grep('/^\d+$/', $uids, PREG_GREP_INVERT)
			|| ($folder !== '' && !preg_match('/^[^.\/"\\\\$\r\n]+(\.[^.\/"\\\\$\r\n]+)*$/D', $folder))) {
			return $fail();
		}

		$storage = $rcmail->get_storage();
		$target = $this->imap_name($storage, $folder);
		if ($target === $mbox || !$storage->folder_exists($target) || !$storage->move_message($uids, $target, $mbox)) {
			return $fail();
		}

		// Update the unread counts shown in the folder list.
		foreach ([$mbox, $target] as $f) {
			$rcmail->output->command('set_unread_count', $f, (int) $storage->count($f, 'UNSEEN', true), $f === 'INBOX');
		}
		$rcmail->output->command('plugin.mailfilter_moved', ['count' => count($uids)]);
		// "Run rules" moves in many batches and reports once at the end.
		if (!rcube_utils::get_input_value('_quiet', rcube_utils::INPUT_POST)) {
			$rcmail->output->show_message('mailfilter.moved', 'confirmation', ['count' => count($uids)]);
		}
		$rcmail->output->send();
	}

	/**
	 * AJAX, for the "Create rule" dialog: saves the rules with the new rule
	 * added (the browser adds it, as the visual editor would).
	 */
	public function addrule_action()
	{
		$rcmail = rcmail::get_instance();
		if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
			$rcmail->output->command('plugin.mailfilter_save_error', ['message' => $rcmail->gettext('invalidrequest')]);
			return $rcmail->output->send();
		}

		$rules = (string) rcube_utils::get_input_value('_rules', rcube_utils::INPUT_POST, true);
		$hash = (string) rcube_utils::get_input_value('_hash', rcube_utils::INPUT_POST);
		$result = $this->save_rules($rules, $hash);

		switch ($result['status']) {
		case 'ok':
			$rcmail->output->command('plugin.mailfilter_saved', ['hash' => $result['hash']]);
			$rcmail->output->show_message('mailfilter.ruleadded', 'confirmation');
			break;
		case 'conflict':
			$rcmail->output->command('plugin.mailfilter_save_error', [
				'conflict' => true,
				'message'  => $this->gettext('changedsince'),
			]);
			break;
		case 'invalid':
			$rcmail->output->command('plugin.mailfilter_save_error', [
				'message' => $this->gettext(['name' => 'invalidrules', 'vars' => $result['problems'][0]]),
			]);
			break;
		case 'rejected':
			$rcmail->output->command('plugin.mailfilter_save_error', [
				'message' => $this->gettext(['name' => 'rejected', 'vars' => ['message' => $result['message']]]),
			]);
			break;
		default:
			$label = ['invaliduser' => 'invaliduser', 'toolarge' => 'toolarge'];
			$rcmail->output->command('plugin.mailfilter_save_error', [
				'message' => $this->gettext(isset($label[$result['status']]) ? $label[$result['status']] : 'savefailed'),
			]);
		}
		$rcmail->output->send();
	}

	public function rule_form($attrib)
	{
		$rcmail = rcmail::get_instance();

		if ($this->rules_override !== null) {
			// A save failed: show the user's edits, which aren't saved.
			$rules = $this->rules_override;
			$hash = $this->base_hash;
			$rcmail->output->set_env('mailfilter_unsaved', true);
		} else {
			$result = $this->run_helper('read');
			if ($result === null) {
				return html::p(['class' => 'boxerror'], rcube::Q($this->gettext('invaliduser')));
			}
			if ($result['code'] !== 0) {
				// Don't render an editable form: saving it would overwrite
				// the real rules with an empty file.
				$this->log_failure('read', $result);
				return html::p(['class' => 'boxerror'], rcube::Q($this->gettext('readfailed')));
			}
			$rules = $result['stdout'];
			$hash = hash('sha256', $rules);
		}

		// Saving checks the file is still the one these rules came from.
		$hidden = new html_hiddenfield(['name' => '_hash', 'value' => $hash]);

		$textarea = new html_textarea([
			'name'       => '_rules',
			'id'         => 'mailfilter-rules',
			'cols'       => '70',
			'rows'       => '40',
			'class'      => 'form-control',
			'tabindex'   => '1',
			'spellcheck' => 'false',
		]);

		$rcmail->output->add_gui_object('mailfilterform', 'mailfilter-form');
		$rcmail->output->add_gui_object('mailfilterrules', 'mailfilter-rules');

		$problems = '';
		if ($this->problems) {
			$items = '';
			foreach ($this->problems as $p) {
				$items .= html::tag('li', null, rcube::Q(
					$p['line'] ? $this->gettext(['name' => 'problemline', 'vars' => $p]) : $p['message']
				));
			}
			$problems = html::tag('ul', ['id' => 'mailfilter-problems', 'role' => 'alert'], $items);
		}

		return $rcmail->output->form_tag([
			'id'     => 'mailfilter-form',
			'name'   => 'mailfilter-form',
			'method' => 'post',
			'action' => './?_task=settings&_action=plugin.mailfilter.save',
		], $textarea->show($rules) . $hidden->show() . $problems);
	}

	/**
	 * Turns maildrop's error output, as relayed by the helper, into problems.
	 * Lines look like ".mailfilter(12): Syntax error."; other lines (such as
	 * "maildrop: Missing ', \", or `.") are kept without a line number.
	 */
	private function parse_maildrop_errors($stderr)
	{
		$problems = [];
		foreach (preg_split('/\R/', trim($stderr)) as $line) {
			if ($line === '') {
				continue;
			}
			if (preg_match('/^\.mailfilter\((\d+)\): (.*)$/', $line, $m)) {
				$problems[] = ['line' => (int) $m[1], 'message' => $m[2]];
			} else {
				$problems[] = ['line' => 0, 'message' => $line];
			}
		}
		// Put line-numbered problems first: they are the actionable ones.
		usort($problems, function ($a, $b) {
			return ($a['line'] === 0) - ($b['line'] === 0);
		});
		return $problems;
	}

	/**
	 * Map the Roundcube login to a system account name, or null if it is not
	 * a safe/valid account name.
	 */
	private function system_user()
	{
		$rcmail = rcmail::get_instance();
		$user = (string) $rcmail->get_user_name();

		if ($rcmail->config->get('mailfilter_strip_domain', false)) {
			$user = explode('@', $user, 2)[0];
		}

		if (!preg_match('/^[A-Za-z0-9_][A-Za-z0-9._-]*$/D', $user)) {
			return null;
		}

		return $user;
	}

	/**
	 * Run the helper as the current user via sudo.
	 *
	 * @return array|null ['code' => int, 'stdout' => string, 'stderr' => string],
	 *                    or null if the user has no valid system account name.
	 */
	private function run_helper($mode, $input = '')
	{
		$user = $this->system_user();
		if ($user === null) {
			return null;
		}

		// No "--" is needed before the helper: its path is absolute, and
		// system_user() rejects a leading "-" in the username. Keep this
		// argument list identical to the commands in the sudoers rule.
		$rcmail = rcmail::get_instance();
		$cmd = implode(' ', array_map('escapeshellarg', [
			$rcmail->config->get('mailfilter_sudo', '/usr/bin/sudo'),
			'-n',
			'-u', $user,
			$rcmail->config->get('mailfilter_helper', '/usr/local/bin/mailfilter-rules'),
			$mode,
		]));

		$spec = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
		$proc = @proc_open($cmd, $spec, $pipes);
		if (!is_resource($proc)) {
			return ['code' => -1, 'stdout' => '', 'stderr' => 'proc_open failed'];
		}

		// Inputs and outputs are bounded (MAX_BYTES) and the helper only reads
		// stdin in write mode / only writes stdout in read mode, so plain
		// sequential I/O cannot deadlock.
		if ($input !== '') {
			fwrite($pipes[0], $input);
		}
		fclose($pipes[0]);

		$stdout = stream_get_contents($pipes[1]);
		$stderr = stream_get_contents($pipes[2]);
		fclose($pipes[1]);
		fclose($pipes[2]);

		return [
			'code'   => proc_close($proc),
			'stdout' => (string) $stdout,
			'stderr' => trim((string) $stderr),
		];
	}

	private function log_failure($mode, $result)
	{
		rcube::raise_error([
			'code'    => 500,
			'file'    => __FILE__,
			'line'    => __LINE__,
			'message' => sprintf(
				'mailfilter: helper %s failed for %s (exit %d): %s',
				$mode,
				rcmail::get_instance()->get_user_name(),
				$result['code'],
				$result['stderr']
			),
		], true, false);
	}
}
