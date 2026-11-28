rcmail.addEventListener('init', function(evt) {
	var button = $('<A>').attr('id', 'rcmMailfilter').html(rcmail.gettext('buttontitle', 'mailfilter'));
	rcmail.add_element(button, 'userprefs');
	rcmail.register_button('plugin.mailfilter', 'rcmMailfilter', 'link');
})
