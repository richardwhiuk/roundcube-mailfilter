<?php

/**
 * Mailfilter plugin
 *
 * @version 0.1.0
 * @author Richard Whitehouse <richard@whiuk.com>
 * @license GNU GPL v3+
 */
class mailfilter extends rcube_plugin
{
	public $version = '0.1.0';

	/**
	 * Plugin initialization
	 */
	public function init()
	{
		$this->add_hook('settings_actions', array($this, 'settings_hook'));

                $this->register_action('plugin.mailfilter.rules', array($this, 'rules_action'));

//		$this->include_script('client.js');
	}

        public function settings_hook($data) {
                $data["actions"][] = [
                    "label" => "mailfilter.rules",
                    "title" => "mailfilter.rules",
                    "class" => "rcmMailfilterRules",
                    "type" => "link",
                    "action" => "plugin.mailfilter.rules"  
               ];
	       return $data;
        }

	public function rules_action() {
		$rcmail  = rcmail::get_instance();
		$rcmail->output->set_pagetitle($rcmail->gettext('plugin.mailfilters.rules'));
                $rcmail->output->add_handlers(['ruleform' => [$this, 'rule_form']]);
		$rcmail->output->send('mailfilter.rules');
        }

	public function rule_form($attrib) {
		$rcmail = rcmail::get_instance();
		$out = "";
		$rules = @file_get_contents("/home/" . $rcmail->get_user_name() . "/.mailfilter");
		$attrib = ["cols"=>"70", "rows" => "40", "class" => "form-control", "tabindex" => "1"];
                $textarea = new html_textarea($attrib);
                $out .= $textarea->show($rules);
		return $out;
	}
}
