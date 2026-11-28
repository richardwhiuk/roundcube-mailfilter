// Building a rule from a message, and adding it to the rules: the logic of
// the "Create rule" dialog, kept apart from the view for testing.

import { readVisual, insertItem, printVisual } from '../visual/model.js';

/** The domain of an email address, lower-cased ('' if there is none). */
export function domainOf(address) {
	const at = (address || '').lastIndexOf('@');
	return at < 0 ? '' : address.slice(at + 1).trim().toLowerCase();
}

/**
 * The folder to suggest, as typed in the folder field: the message's own
 * folder ('' is the inbox, null unknown) unless that is the inbox, where
 * new mail lands anyway.
 */
export function suggestedFolder(folder) {
	return folder ? folder : null;
}

/**
 * The rules with a new rule (condition, and one action) added, as text.
 * Everything else is kept exactly as it was. Throws if the visual editor
 * can't read the rules (the error says why).
 */
export function addRule(text, condition, action) {
	const r = readVisual(text);
	if (!r.ok) throw new Error(r.reason);
	insertItem(r.doc, null, r.doc.items.length, {
		kind: 'rule',
		condition,
		children: [{ kind: 'action', action }],
	});
	return printVisual(r.doc);
}
