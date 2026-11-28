rcmail.addEventListener('init', function () {
	if (rcmail.env.action.indexOf('plugin.mailfilter') !== 0) {
		return;
	}

	rcmail.register_command('plugin.mailfilter.save', function () {
		var form = rcmail.gui_objects.mailfilterform;
		if (form) {
			rcmail.set_busy(true, 'saving');
			form.submit();
		}
	}, !!rcmail.gui_objects.mailfilterform);
});
