rcmail.addEventListener('init', function () {
	if (rcmail.env.action.indexOf('plugin.mailfilter') !== 0) {
		return;
	}

	var form = rcmail.gui_objects.mailfilterform;
	var textarea = rcmail.gui_objects.mailfilterrules;
	var editor = null;
	var dirty = false;
	var submitting = false;
	// Whether Optimize has something to do (see the editor's optimize()).
	var optimizable = false;
	function setOptimizable(can) {
		optimizable = can;
		rcmail.enable_command('plugin.mailfilter.optimize', !!form && !!editor && optimizable);
	}

	// Save is only enabled when there is something to save.
	function setDirty(d) {
		dirty = d;
		rcmail.enable_command('plugin.mailfilter.save', 'plugin.mailfilter.discard', !!form && dirty);
	}

	// Creating a folder: ask the server, which replies with the new list of
	// folders (or an error).
	var pendingFolder = null;
	function createFolder(name) {
		return new Promise(function (resolve, reject) {
			pendingFolder = { resolve: resolve, reject: reject };
			rcmail.http_post('plugin.mailfilter.createfolder', { _folder: name }, rcmail.set_busy(true, 'loading'));
		});
	}
	rcmail.addEventListener('plugin.mailfilter_folders', function (args) {
		window.MailfilterEditor && window.MailfilterEditor.setFolders(args.folders);
		if (pendingFolder) pendingFolder.resolve();
		pendingFolder = null;
	});
	rcmail.addEventListener('plugin.mailfilter_folder_error', function (args) {
		if (pendingFolder) pendingFolder.reject(new Error(args.message));
		pendingFolder = null;
	});

	// The History tab's requests: the saved versions, and one version's
	// text. Each answers with a command (or an error command, with the
	// version's name for a version), or not at all if the request failed.
	var historyPending = { list: [], load: {} };
	function historyRequest(action, params, key) {
		return new Promise(function (resolve, reject) {
			var waiting = { resolve: resolve, reject: reject };
			if (key === null) {
				historyPending.list.push(waiting);
			} else {
				(historyPending.load[key] = historyPending.load[key] || []).push(waiting);
			}
			var xhr = rcmail.http_get(action, params, false);
			if (xhr && xhr.always) {
				xhr.always(function () {
					setTimeout(function () {
						settleHistory(key, false, { message: rcmail.gettext('mailfilter.noresponse') }, waiting);
					}, 0);
				});
			}
		});
	}
	// Settles the requests waiting for key (null: the list), or only one.
	function settleHistory(key, ok, args, only) {
		var queue = key === null ? historyPending.list : (historyPending.load[key] || []);
		for (var i = queue.length - 1; i >= 0; i--) {
			if (only && queue[i] !== only) {
				continue;
			}
			var w = queue.splice(i, 1)[0];
			if (ok) {
				w.resolve(args);
			} else {
				w.reject(new Error(args.message));
			}
		}
	}
	rcmail.addEventListener('plugin.mailfilter_history', function (args) {
		settleHistory(null, true, args.versions || []);
	});
	rcmail.addEventListener('plugin.mailfilter_version', function (args) {
		settleHistory(args.name, true, args.text);
	});
	rcmail.addEventListener('plugin.mailfilter_history_error', function (args) {
		settleHistory(args.name || null, false, args);
	});
	var historySource = {
		list: function () {
			return historyRequest('plugin.mailfilter.history', {}, null);
		},
		load: function (name) {
			return historyRequest('plugin.mailfilter.version', { _name: name }, name);
		}
	};

	// Upgrade the textarea to the syntax-checking editor if it loaded.
	if (textarea && window.MailfilterEditor) {
		try {
			editor = window.MailfilterEditor.attach(textarea, {
				serverErrors: (rcmail.env.mailfilter_errors || []).filter(function (e) {
					return e.line > 0;
				}),
				// After a rejected save, the rules shown aren't the saved ones.
				unsaved: !!rcmail.env.mailfilter_unsaved,
				onDirtyChange: setDirty,
				// The mail folders that exist (missing if IMAP couldn't be asked).
				folders: rcmail.env.mailfilter_folders || null,
				createFolder: createFolder,
				history: form ? historySource : null,
				onRestore: function (version) {
					rcmail.display_message(rcmail.gettext('mailfilter.restored').replace('$date', version.full), 'confirmation');
				},
				onOptimizableChange: function (can) {
					optimizable = can;
					if (editor) {
						setOptimizable(can);
					}
				}
			});
			dirty = editor.isDirty();
		} catch (e) {
			// Fall back to the plain textarea.
			editor = null;
			textarea.style.display = '';
			window.console && console.error('mailfilter: editor failed to load', e);
		}
	}

	// Without the editor, compare the textarea with what it started as.
	if (textarea && !editor) {
		var original = textarea.value;
		dirty = !!rcmail.env.mailfilter_unsaved;
		textarea.addEventListener('input', function () {
			setDirty(!!rcmail.env.mailfilter_unsaved || textarea.value !== original);
		});
	}

	// A rule from the mail view's "Create rule" dialog (Open in rules
	// editor), added as an unsaved change: where the dialog placed it if
	// the file hasn't changed since, else at the end.
	var pending = null;
	try {
		pending = JSON.parse(window.sessionStorage.getItem('mailfilter.pendingRule') || 'null');
		window.sessionStorage.removeItem('mailfilter.pendingRule');
	} catch (e) {
		pending = null;
	}
	if (pending && typeof pending.rule === 'string' && form && textarea) {
		var current = editor ? editor.view.state.doc.toString() : textarea.value;
		var hash = form.elements._hash ? form.elements._hash.value : null;
		var text, offset;
		if (typeof pending.text === 'string' && pending.hash && pending.hash === hash) {
			text = pending.text;
			offset = pending.offset;
		} else {
			var kept = current.replace(/\s+$/, '');
			text = (kept ? kept + '\n\n' : '') + pending.rule + '\n';
			offset = kept ? kept.length + 2 : 0;
		}
		if (editor) {
			editor.replaceText(text, offset);
		} else {
			textarea.value = text;
			setDirty(true);
		}
		rcmail.display_message(rcmail.gettext('mailfilter.ruleplaced'), 'notice');
	}

	// Optimize: remove rules that can never run and combine neighbouring
	// rules that do the same thing. Not saved: it's an edit like any other.
	rcmail.register_command('plugin.mailfilter.optimize', function () {
		if (!editor || !optimizable) {
			return;
		}
		if (editor.isEditing()) {
			rcmail.display_message(rcmail.gettext('mailfilter.finishfirst'), 'warning');
			return;
		}
		var result = editor.optimize();
		rcmail.display_message(result.message, result.ok ? 'confirmation' : 'error');
	}, !!form && !!editor && optimizable);

	rcmail.register_command('plugin.mailfilter.save', function () {
		if (!form) {
			return;
		}
		// A rule being edited in the visual view isn't in the rules yet.
		if (editor && editor.isEditing()) {
			rcmail.display_message(rcmail.gettext('mailfilter.finishediting'), 'warning');
			return;
		}
		// The server would reject these rules anyway; say so straight away.
		if (editor && editor.hasErrors()) {
			rcmail.display_message(rcmail.gettext('mailfilter.fixerrors'), 'error');
			editor.focusFirstError();
			return;
		}
		if (!editor) {
			submit();
			return;
		}
		// Show what will change, and save only when confirmed. Compared with
		// the saved rules; after a rejected save the page doesn't have them,
		// so fetch the file as it is now.
		if (reviewing) {
			return;
		}
		reviewing = true;
		var after = editor.view.state.doc.toString();
		var show = function (before, note) {
			window.MailfilterEditor.reviewChanges({
				before: before,
				after: after,
				note: note,
				onSave: function () {
					reviewing = false;
					submit();
				},
				onCancel: function () {
					reviewing = false;
				}
			});
		};
		var saved = editor.savedText();
		if (saved !== null) {
			show(saved, null);
		} else {
			historySource.load('.mailfilter').then(function (text) {
				show(text, null);
			}, function (e) {
				show(null, rcmail.gettext('mailfilter.reviewunavailable') + ' ' + e.message);
			});
		}
	}, !!form && dirty);

	var reviewing = false;
	function submit() {
		submitting = true;
		rcmail.set_busy(true, 'saving');
		form.submit();
	}

	// Discard changes: put back the saved rules. In the editor this is one
	// step Undo can reverse, so it needn't ask first. Otherwise (no editor,
	// or after a rejected save, when only the server has the saved rules)
	// ask, then reset the textarea or reload the page.
	rcmail.register_command('plugin.mailfilter.discard', function () {
		if (!dirty) {
			return;
		}
		if (editor && editor.discard()) {
			rcmail.display_message(rcmail.gettext('mailfilter.discarded'), 'confirmation');
			return;
		}
		if (!window.confirm(rcmail.gettext('mailfilter.discardconfirm'))) {
			return;
		}
		if (!editor && !rcmail.env.mailfilter_unsaved) {
			textarea.value = original;
			setDirty(false);
			return;
		}
		submitting = true; // no "unsaved changes" warning for this
		rcmail.goto_url('plugin.mailfilter.rules');
	}, !!form && dirty);

	// Warn before leaving the page (e.g. for another settings section) with
	// unsaved changes.
	window.addEventListener('beforeunload', function (e) {
		if (dirty && !submitting) {
			e.preventDefault();
			e.returnValue = '';
		}
	});
});
