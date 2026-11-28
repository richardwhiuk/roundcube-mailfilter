rcmail.addEventListener('init', function () {
	if (rcmail.env.action.indexOf('plugin.mailfilter') !== 0) {
		return;
	}

	var form = rcmail.gui_objects.mailfilterform;
	var textarea = rcmail.gui_objects.mailfilterrules;
	var editor = null;
	var dirty = false;
	var submitting = false;

	// Save is only enabled when there is something to save.
	function setDirty(d) {
		dirty = d;
		rcmail.enable_command('plugin.mailfilter.save', !!form && dirty);
	}

	// Upgrade the textarea to the syntax-checking editor if it loaded.
	if (textarea && window.MailfilterEditor) {
		try {
			editor = window.MailfilterEditor.attach(textarea, {
				serverErrors: (rcmail.env.mailfilter_errors || []).filter(function (e) {
					return e.line > 0;
				}),
				// After a rejected save, the rules shown aren't the saved ones.
				unsaved: !!rcmail.env.mailfilter_unsaved,
				onDirtyChange: setDirty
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
		submitting = true;
		rcmail.set_busy(true, 'saving');
		form.submit();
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
