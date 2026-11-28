// Entry point of message.min.js: the "Create rule" and "Run rules" dialogs
// shown in the mail view. mail.js does the Roundcube side (buttons,
// dialogs, requests).

import { mount } from './dialog.jsx';
import { mountRun } from './run.jsx';
import { setFolders, setFolderCreator } from '../visual/folders.js';

window.MailfilterMessage = {
	/**
	 * Shows the dialog's content in el. host: {
	 *   save(text, hash) -> Promise (rejects with an Error; .conflict if the
	 *     rules changed since they were read),
	 *   reload() -> Promise of fresh data,
	 *   createFolder(name) -> Promise (resolves once setFolders has run),
	 *   openRules({ rule, text?, offset?, hash? }): go to the rules page and
	 *     add the rule there (rule: its text; text: the whole file with it
	 *     added, valid if the file's hash is still hash),
	 *   candidates(mbox, uid, search) -> Promise of { total, messages },
	 *   move(mbox, uids, folder) -> Promise,
	 *   setStep('move'): the rule is saved; the main button now moves,
	 *   setCanSubmit(bool), done({ moved, current }) }
	 */
	open(el, host) {
		setFolderCreator(host.createFolder);
		return mount(el, host);
	},
	setFolders,
};

// The "Run rules" dialog (see run.jsx).
window.MailfilterRun = {
	/**
	 * Shows the dialog's content in el. host: {
	 *   scan() -> Promise of { uids, folder, folders, rules },
	 *   headers(uids, fields) -> Promise of { messages },
	 *   move(uids, folder) -> Promise, createFolder(name) -> Promise,
	 *   refresh(), setSubmit({ enabled, text }),
	 *   selection (selected UIDs), mboxName, rulesUrl }
	 */
	open(el, host) {
		setFolderCreator(host.createFolder);
		return mountRun(el, host);
	},
};
