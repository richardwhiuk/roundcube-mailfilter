// The mail folders that exist, as reported by Roundcube (IMAP), in the
// form .mailfilter uses: Maildir++ names like "Shopping.Beer 52", with ''
// for the inbox. While unknown (null), nothing is reported as missing.
//
// maildrop doesn't create folders: delivering to a Maildir folder that
// doesn't exist creates a plain file of that name instead, which IMAP
// clients don't show. So rules pointing at missing folders get warnings.

let known = null;
let creator = null;
const listeners = new Set();

/** Sets the existing folders (Maildir++ names), or null if unknown. */
export function setFolders(names) {
	known = names ? new Set(['', ...names]) : null;
	for (const fn of listeners) fn();
}

export function foldersKnown() {
	return known !== null;
}

/** Whether a folder exists (always true while the list is unknown). */
export function folderExists(name) {
	return known === null || known.has(name);
}

/** The existing folders, sorted (inbox first). */
export function folderNames() {
	return known ? [...known].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b))) : [];
}

/** Calls fn whenever the list changes; returns a function to stop. */
export function onFoldersChange(fn) {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

/** Sets how to create a folder: fn(name) returns a Promise. */
export function setFolderCreator(fn) {
	creator = fn;
}

export function canCreateFolders() {
	return !!creator;
}

/** Creates a folder (Maildir++ name). Resolves once the list is updated. */
export function createFolder(name) {
	if (!creator) return Promise.reject(new Error('Folders cannot be created here.'));
	return creator(name);
}
