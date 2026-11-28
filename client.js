rcmail.addEventListener('init', function () {
	if (rcmail.env.action.indexOf('plugin.mailfilter') !== 0) {
		return;
	}

	var form = rcmail.gui_objects.mailfilterform;
	var textarea = rcmail.gui_objects.mailfilterrules;
	var editor = null;

	// Upgrade the textarea to the syntax-checking editor if it loaded.
	if (textarea && window.MailfilterEditor) {
		try {
			editor = window.MailfilterEditor.attach(textarea, {
				serverErrors: (rcmail.env.mailfilter_errors || []).filter(function (e) {
					return e.line > 0;
				})
			});
		} catch (e) {
			// Fall back to the plain textarea.
			textarea.style.display = '';
			window.console && console.error('mailfilter: editor failed to load', e);
		}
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
		rcmail.set_busy(true, 'saving');
		form.submit();
	}, !!form);
});
