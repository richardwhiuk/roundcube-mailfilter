// Mail view: the "Create rule" toolbar button. It opens a dialog (built
// from js/message/ into message.min.js) for adding a rule to the user's
// .mailfilter based on the selected message.
rcmail.addEventListener('init', function () {
	var CMD = 'plugin.mailfilter.createrule';
	if (rcmail.env.task !== 'mail' || !window.MailfilterMessage) {
		return;
	}

	// The message the button is for: the one shown, or the one selected in
	// the list (null unless exactly one is).
	function current() {
		if (rcmail.env.action === 'show') {
			return rcmail.env.uid ? { uid: rcmail.env.uid, mbox: rcmail.env.mailbox } : null;
		}
		var list = rcmail.message_list;
		var uid = list && list.get_single_selection();
		return uid ? { uid: uid, mbox: rcmail.get_message_mailbox(uid) } : null;
	}

	function update() {
		rcmail.enable_command(CMD, !!current());
	}

	// Requests to the server, answered by commands the plugin sends back
	// (plugin.mailfilter_*). One of each kind is in flight at a time.
	var pending = {};
	function request(kind, action, params, post) {
		return new Promise(function (resolve, reject) {
			pending[kind] = { resolve: resolve, reject: reject };
			var lock = rcmail.set_busy(true, post ? 'saving' : 'loading');
			var xhr = post ? rcmail.http_post(action, params, lock) : rcmail.http_get(action, params, lock);
			// No answer (a server error, or a response without the command).
			var noAnswer = function () {
				if (pending[kind] && pending[kind].reject === reject) {
					delete pending[kind];
					reject(new Error(rcmail.gettext('mailfilter.noresponse')));
				}
			};
			if (xhr && xhr.always) {
				xhr.always(function () { setTimeout(noAnswer, 0); });
			}
		});
	}
	function answer(kind, ok) {
		return function (args) {
			var p = pending[kind];
			delete pending[kind];
			if (!p) {
				return;
			}
			if (ok) {
				p.resolve(args);
			} else {
				var e = new Error(args && args.message);
				e.conflict = !!(args && args.conflict);
				p.reject(e);
			}
		};
	}
	rcmail.addEventListener('plugin.mailfilter_message', answer('message', true));
	rcmail.addEventListener('plugin.mailfilter_message_error', answer('message', false));
	rcmail.addEventListener('plugin.mailfilter_saved', answer('save', true));
	rcmail.addEventListener('plugin.mailfilter_save_error', answer('save', false));
	rcmail.addEventListener('plugin.mailfilter_folders', function (args) {
		window.MailfilterMessage.setFolders(args.folders);
		answer('folder', true)(args);
	});
	rcmail.addEventListener('plugin.mailfilter_folder_error', answer('folder', false));

	var open = null; // the dialog, while it is open

	rcmail.register_command(CMD, function () {
		var msg = current();
		if (!msg || open) {
			return;
		}
		var load = function () {
			return request('message', 'plugin.mailfilter.message', { _uid: msg.uid, _mbox: msg.mbox });
		};

		var body = document.createElement('div');
		body.className = 'mf-message-dialog';
		var view = null;
		var popup = rcmail.show_popup_dialog(body, rcmail.gettext('mailfilter.createrule'), [
			{
				text: rcmail.gettext('mailfilter.addrule'),
				'class': 'mainaction save btn btn-primary mf-dialog-add',
				disabled: true,
				click: function () { view.submit(); }
			},
			{
				text: rcmail.gettext('cancel'),
				'class': 'cancel btn btn-secondary',
				click: function () { popup.dialog('close'); }
			}
		], {
			width: 620,
			close: function () {
				if (observer) {
					observer.disconnect();
				}
				view.destroy();
				open = null;
				pending = {};
				popup.remove();
			}
		});
		open = popup;

		// Roundcube sizes the dialog to its content once, when it opens
		// (showing "Loading…"). Fit it to the form instead, whenever the
		// form's size changes, up to the window's height. The form's own
		// height doesn't depend on the dialog's, so this can't loop.
		var fitting = false;
		function fit() {
			fitting = false;
			if (!open || window.innerWidth < 480) {
				return; // small screens: Elastic shows dialogs full screen
			}
			var widget = popup.dialog('widget');
			var chrome = widget.outerHeight() - popup.height();
			var height = Math.min(window.innerHeight - 40, Math.ceil(body.offsetHeight + chrome + 2));
			popup.dialog('option', 'height', height);
			popup.dialog('option', 'position', { my: 'center', at: 'center', of: window });
		}
		function queueFit() {
			if (!fitting) {
				fitting = true;
				window.requestAnimationFrame(fit);
			}
		}
		var observer = window.ResizeObserver ? new window.ResizeObserver(queueFit) : null;
		if (observer) {
			observer.observe(body);
		}

		view = window.MailfilterMessage.open(body, {
			rulesUrl: rcmail.env.mailfilter_rules_url,
			setCanSubmit: function (can) {
				popup.parent().find('.mf-dialog-add').prop('disabled', !can);
			},
			save: function (text, hash) {
				return request('save', 'plugin.mailfilter.addrule', { _rules: text, _hash: hash }, true);
			},
			reload: load,
			createFolder: function (name) {
				return request('folder', 'plugin.mailfilter.createfolder', { _folder: name }, true);
			},
			// To the rules page, which adds the rule as an unsaved change (see
			// client.js). sessionStorage keeps it out of the URL.
			openRules: function (handoff) {
				try {
					window.sessionStorage.setItem('mailfilter.pendingRule', JSON.stringify(handoff));
				} catch (e) {
					// Without storage, the rules page just opens.
				}
				popup.dialog('close');
				rcmail.location_href(rcmail.env.mailfilter_rules_url, window);
			},
			done: function () {
				popup.dialog('close');
			}
		});
		load().then(view.load, function (e) { view.fail(e.message); }).then(queueFit);
	}, false);

	update();
	if (rcmail.message_list) {
		rcmail.message_list.addEventListener('select', update);
	}
	rcmail.addEventListener('listupdate', update);
});
