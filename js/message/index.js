// Entry point of message.min.js: the "Create rule" dialog shown in the mail
// view. mail.js does the Roundcube side (button, dialog, requests).

import { mount } from './dialog.jsx';
import { setFolders, setFolderCreator } from '../visual/folders.js';

window.MailfilterMessage = {
	/**
	 * Shows the dialog's content in el. host: {
	 *   save(text, hash) -> Promise (rejects with an Error; .conflict if the
	 *     rules changed since they were read),
	 *   reload() -> Promise of fresh data,
	 *   createFolder(name) -> Promise (resolves once setFolders has run),
	 *   setCanSubmit(bool), done(), rulesUrl }
	 */
	open(el, host) {
		setFolderCreator(host.createFolder);
		return mount(el, host);
	},
	setFolders,
};
