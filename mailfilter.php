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
 * @license GNU GPL v3+
 */
require_once __DIR__ . '/lib/MaildropSyntax.php';

class mailfilter extends rcube_plugin
{
	public $task = 'settings';
	public $version = '0.1.0';

	/** Must not exceed MAX_BYTES in bin/mailfilter-rules. */
	const MAX_BYTES = 65536;

	/** Helper exit code meaning maildrop rejected the new rules. */
	const HELPER_REJECTED = 3;

	/** Rules to show instead of the file contents (after a failed save). */
	private $rules_override = null;

	/** Problems found in rejected rules: [['line' => int, 'message' => string], ...] */
	private $problems = [];

	/**
	 * Plugin initialization
	 */
	public function init()
	{
		$this->load_config();
		$this->add_texts('localization/');

		$this->add_hook('settings_actions', [$this, 'settings_hook']);

		$this->register_action('plugin.mailfilter.rules', [$this, 'rules_action']);
		$this->register_action('plugin.mailfilter.save', [$this, 'save_action']);

		$rcmail = rcmail::get_instance();
		if (strpos((string) $rcmail->action, 'plugin.mailfilter') === 0) {
			// editor.min.js is optional: without it the plain textarea is used.
			if (is_file($this->home . '/editor.min.js')) {
				$this->include_script('editor.min.js');
			}
			$this->include_script('client.js');
			$this->include_stylesheet('mailfilter.css');
		}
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
		$rcmail->output->add_label('mailfilter.fixerrors', 'mailfilter.finishediting');
		$rcmail->output->add_handlers(['ruleform' => [$this, 'rule_form']]);
		$rcmail->output->send('mailfilter.rules');
	}

	public function save_action()
	{
		$rcmail = rcmail::get_instance();

		if ($_SERVER['REQUEST_METHOD'] !== 'POST' || !$rcmail->check_request()) {
			$rcmail->output->show_message('invalidrequest', 'error');
			return $this->rules_action();
		}

		$rules = (string) rcube_utils::get_input_value('_rules', rcube_utils::INPUT_POST, true);
		$rules = str_replace(["\r\n", "\r"], "\n", $rules);
		if ($rules !== '' && substr($rules, -1) !== "\n") {
			$rules .= "\n";
		}

		if (strlen($rules) > self::MAX_BYTES) {
			$this->rules_override = $rules;
			$rcmail->output->show_message('mailfilter.toolarge', 'error');
			return $this->rules_action();
		}

		// Check the syntax before going near the real file. The same checker
		// runs in the browser, so this only fires without JavaScript or if
		// the user saved despite the errors shown there.
		$check = MaildropSyntax::check($rules, (bool) $rcmail->config->get('mailfilter_gdbm', true));
		if (!$check['ok']) {
			$this->rules_override = $rules;
			foreach ($check['errors'] as $e) {
				$this->problems[] = [
					'line'    => $e['line'],
					'message' => $e['message'] . (!empty($e['hint']) ? ' ' . $e['hint'] : ''),
				];
			}
			$first = $this->problems[0];
			$rcmail->output->show_message('mailfilter.invalidrules', 'error', $first);
			return $this->rules_action();
		}

		$result = $this->run_helper('write', $rules);
		if ($result === null) {
			$rcmail->output->show_message('mailfilter.invaliduser', 'error');
		} elseif ($result['code'] === self::HELPER_REJECTED) {
			// maildrop itself rejected the file (see bin/mailfilter-rules).
			$this->rules_override = $rules;
			$this->problems = $this->parse_maildrop_errors($result['stderr']);
			$rcmail->output->set_env('mailfilter_errors', $this->problems);
			$rcmail->output->show_message('mailfilter.rejected', 'error', [
				'message' => $this->problems ? $this->problems[0]['message'] : $result['stderr'],
			]);
		} elseif ($result['code'] !== 0) {
			$this->log_failure('write', $result);
			$this->rules_override = $rules;
			$rcmail->output->show_message('mailfilter.savefailed', 'error');
		} else {
			$rcmail->output->show_message('successfullysaved', 'confirmation');
		}

		return $this->rules_action();
	}

	public function rule_form($attrib)
	{
		$rcmail = rcmail::get_instance();

		if ($this->rules_override !== null) {
			// A save failed: show the user's edits, which aren't saved.
			$rules = $this->rules_override;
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
		}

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
		], $textarea->show($rules) . $problems);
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

		if (!preg_match('/^[A-Za-z0-9_][A-Za-z0-9._-]*$/', $user)) {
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

		// Inputs and outputs are bounded (64KB) and the helper only reads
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
