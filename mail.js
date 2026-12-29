// Mail view: the "Create rule" toolbar button, which opens a dialog for
// adding a rule to the user's .mailfilter based on the selected message,
// and "Run rules" in the message list's toolbar, which checks a folder's
// messages against the rules. The dialogs are built from js/message/ into
// message.min.js.
rcmail.addEventListener('init', function () {
	var CMD = 'plugin.mailfilter.createrule';
	var RUN = 'plugin.mailfilter.runrules';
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

	// "Run rules" needs a folder listed: not a search across folders.
	function canRun() {
		return !!(rcmail.message_list && rcmail.env.mailbox && !rcmail.env.multifolder_listing);
	}

	function update() {
		rcmail.enable_command(CMD, !!current());
		rcmail.enable_command(RUN, canRun());
	}

	// After moving messages: show the list without them. If the message
	// on screen was moved, leave it.
	function refresh(currentMoved) {
		if (rcmail.env.action === 'show') {
			if (currentMoved) {
				rcmail.command('list');
			}
			return;
		}
		if (currentMoved && rcmail.show_contentframe) {
			rcmail.show_contentframe(false);
		}
		if (rcmail.list_mailbox) {
			rcmail.list_mailbox(rcmail.env.mailbox, rcmail.env.current_page || 1);
		}
	}

	// Requests to the server, answered by commands the plugin sends back
	// (plugin.mailfilter_*). One of each kind is in flight at a time.
	var pending = {};
	// quiet: without Roundcube's busy message (for many requests in a row).
	function request(kind, action, params, post, quiet) {
		return new Promise(function (resolve, reject) {
			pending[kind] = { resolve: resolve, reject: reject };
			var lock = quiet ? false : rcmail.set_busy(true, post ? 'saving' : 'loading');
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
		if (args.created) {
			addToFolderList(args.created);
		}
		answer('folder', true)(args);
	});

	// Shows created folders (and any parents not yet there) in the folder
	// list, which Roundcube otherwise only draws when the page loads, and
	// offers them in "Move to" menus. nodes: top first, as folder_path() in
	// mailfilter.php gives them.
	function addToFolderList(nodes) {
		var tree = rcmail.treelist;
		for (var i = 0; i < nodes.length; i++) {
			var n = nodes[i];
			if (tree && tree.insert && tree.get_item && !tree.get_item(n.id)) {
				var a = document.createElement('a');
				a.textContent = n.name;
				if (!n.virtual) {
					a.href = './?_task=mail&_mbox=' + encodeURIComponent(n.id);
					a.rel = n.id;
				}
				var parent = n.parent && tree.get_item(n.parent) ? n.parent : null;
				tree.insert({
					id: n.id,
					html: a.outerHTML,
					classes: n.virtual ? ['mailbox', 'virtual'] : ['mailbox'],
					virtual: !!n.virtual
				}, parent, 'mailbox');
				var li = tree.get_item(n.id);
				var link = li && li.querySelector && li.querySelector('a');
				if (link && !n.virtual) {
					link.onclick = listFolder(n.id);
				}
			}
			addToMailboxes(n);
		}
	}

	function listFolder(id) {
		return function (e) {
			return rcmail.command('list', id, this, e);
		};
	}

	// rcmail.env.mailboxes(_list): the folders "Move to" menus offer.
	function addToMailboxes(n) {
		var boxes = rcmail.env.mailboxes;
		var list = rcmail.env.mailboxes_list;
		if (!boxes || boxes[n.id]) {
			return;
		}
		boxes[n.id] = { id: n.id, name: n.name, virtual: !!n.virtual };
		if (list && list.push) {
			// After the parent and everything already under it.
			var at = list.length;
			var p = n.parent ? list.indexOf(n.parent) : -1;
			if (p >= 0) {
				at = p + 1;
				var under = n.parent + (rcmail.env.delimiter || '.');
				while (at < list.length && list[at].indexOf(under) === 0) {
					at++;
				}
			}
			list.splice(at, 0, n.id);
		}
	}
	rcmail.addEventListener('plugin.mailfilter_folder_error', answer('folder', false));
	rcmail.addEventListener('plugin.mailfilter_candidates', answer('candidates', true));
	rcmail.addEventListener('plugin.mailfilter_candidates_error', answer('candidates', false));
	rcmail.addEventListener('plugin.mailfilter_moved', answer('move', true));
	rcmail.addEventListener('plugin.mailfilter_move_error', answer('move', false));
	rcmail.addEventListener('plugin.mailfilter_scan', answer('scan', true));
	rcmail.addEventListener('plugin.mailfilter_scan_error', answer('scan', false));
	rcmail.addEventListener('plugin.mailfilter_scanheaders', answer('scanheaders', true));
	rcmail.addEventListener('plugin.mailfilter_scanheaders_error', answer('scanheaders', false));

	var open = null; // the dialog, while one is open

	// Opens a Roundcube dialog for one of the views in message.min.js:
	// { popup, body, fit() }. onClose runs when it closes.
	// Enables or disables a dialog button, and optionally relabels it.
	// Roundcube's dialog buttons are jQuery UI button widgets, whose own
	// state (the ui-state-disabled class: faded and, in Larry, not
	// clickable) must change too, not just the disabled property. Find the
	// widget by its stored instance, not by calling button('instance'):
	// in Elastic, Bootstrap's button() plugin replaces jQuery UI's, and
	// returns the jQuery object for any argument.
	function setButton(b, enabled, text) {
		var widget = b.data ? (b.data('ui-button') || b.data('uiButton')) : null;
		if (widget && widget.option) {
			widget.option('disabled', !enabled);
			if (text != null) {
				widget.option('label', text);
			}
		}
		// Always, so it holds whichever button() plugin is loaded.
		b.prop('disabled', !enabled);
		if (b.toggleClass) {
			b.toggleClass('ui-state-disabled ui-button-disabled', !enabled);
		}
		if (b.attr) {
			b.attr('aria-disabled', enabled ? 'false' : 'true');
		}
		if (text != null && !(widget && widget.option)) {
			b.text(text);
		}
	}

	function openDialog(title, className, buttons, onClose) {
		var body = document.createElement('div');
		body.className = className;
		var observer = null;
		var popup = rcmail.show_popup_dialog(body, title, buttons, {
			width: 620,
			close: function () {
				if (observer) {
					observer.disconnect();
				}
				onClose();
				open = null;
				pending = {};
				popup.remove();
			}
		});
		open = popup;

		// Roundcube sizes the dialog to its content once, when it opens
		// (showing "Loading…"). Fit it to the content instead, whenever the
		// content's size changes, up to the window's height. The content's
		// own height doesn't depend on the dialog's, so this can't loop.
		var fitting = false;
		function fit() {
			fitting = false;
			if (open !== popup || window.innerWidth < 480) {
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
		observer = window.ResizeObserver ? new window.ResizeObserver(queueFit) : null;
		if (observer) {
			observer.observe(body);
		}
		return { popup: popup, body: body, fit: queueFit };
	}

	rcmail.register_command(CMD, function () {
		var msg = current();
		if (!msg || open) {
			return;
		}
		var load = function () {
			return request('message', 'plugin.mailfilter.message', { _uid: msg.uid, _mbox: msg.mbox });
		};

		var view = null;
		var dialog = openDialog(rcmail.gettext('mailfilter.createrule'), 'mf-message-dialog', [
			{
				text: rcmail.gettext('mailfilter.addrule'),
				'class': 'mainaction save btn btn-primary mf-dialog-add',
				disabled: true,
				click: function () { view.submit(); }
			},
			{
				text: rcmail.gettext('cancel'),
				'class': 'cancel btn btn-secondary mf-dialog-cancel',
				click: function () { dialog.popup.dialog('close'); }
			}
		], function () {
			view.destroy();
		});
		var popup = dialog.popup;

		view = window.MailfilterMessage.open(dialog.body, {
			rulesUrl: rcmail.env.mailfilter_rules_url,
			setCanSubmit: function (can) {
				setButton(popup.parent().find('.mf-dialog-add'), can);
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
			// After saving: offer to move messages (see dialog.jsx).
			candidates: function (mbox, uid, search) {
				return request('candidates', 'plugin.mailfilter.candidates', { _mbox: mbox, _uid: uid, _search: JSON.stringify(search) });
			},
			move: function (mbox, uids, folder) {
				return request('move', 'plugin.mailfilter.move', { _mbox: mbox, _uids: uids.join(','), _folder: folder }, true);
			},
			setStep: function () {
				var pane = popup.parent();
				pane.find('.mf-dialog-add').text(rcmail.gettext('mailfilter.move'));
				pane.find('.mf-dialog-cancel').text(rcmail.gettext('close'));
			},
			done: function (result) {
				popup.dialog('close');
				if (result && result.moved) {
					refresh(result.current);
				}
			}
		});
		load().then(view.load, function (e) { view.fail(e.message); }).then(dialog.fit);
	}, false);

	// "Run rules": the selected messages (if several) or the whole folder.
	rcmail.register_command(RUN, function () {
		if (!canRun() || open || !window.MailfilterRun) {
			return;
		}
		var mbox = rcmail.env.mailbox;
		var selection = (rcmail.message_list.get_selection() || []).filter(function (uid) {
			return /^\d+$/.test(String(uid));
		});
		var view = null;
		var dialog = openDialog(rcmail.gettext('mailfilter.runrules'), 'mf-run-dialog', [
			{
				text: rcmail.gettext('mailfilter.move'),
				'class': 'mainaction btn btn-primary mf-dialog-add',
				disabled: true,
				click: function () { view.submit(); }
			},
			{
				text: rcmail.gettext('close'),
				'class': 'cancel btn btn-secondary mf-dialog-cancel',
				click: function () { dialog.popup.dialog('close'); }
			}
		], function () {
			view.stop();
			view.destroy();
		});
		view = window.MailfilterRun.open(dialog.body, {
			selection: selection,
			mboxName: mbox,
			rulesUrl: rcmail.env.mailfilter_rules_url,
			scan: function () {
				return request('scan', 'plugin.mailfilter.scan', { _mbox: mbox });
			},
			headers: function (uids, fields) {
				return request('scanheaders', 'plugin.mailfilter.scanheaders',
					{ _mbox: mbox, _uids: uids.join(','), _fields: JSON.stringify(fields) }, true, true);
			},
			move: function (uids, folder) {
				return request('move', 'plugin.mailfilter.move',
					{ _mbox: mbox, _uids: uids.join(','), _folder: folder, _quiet: 1 }, true, true);
			},
			createFolder: function (name) {
				return request('folder', 'plugin.mailfilter.createfolder', { _folder: name }, true);
			},
			setSubmit: function (button) {
				setButton(dialog.popup.parent().find('.mf-dialog-add'), button.enabled, button.text);
			},
			// Moved messages may include the one being shown.
			refresh: function () {
				refresh(true);
			}
		});
	}, false);

	update();
	if (rcmail.message_list) {
		rcmail.message_list.addEventListener('select', update);
	}
	rcmail.addEventListener('listupdate', update);
});
