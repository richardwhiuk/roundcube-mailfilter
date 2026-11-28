// IMAP's modified UTF-7 (RFC 3501, section 5.1.3), which Dovecot also uses
// for folder names on disk: "Café" is "Caf&AOk-", and "&" is "&-".
// .mailfilter files must use the on-disk names; people see the decoded ones.

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+,';

/** Encodes text as modified UTF-7. */
export function encodeMUTF7(text) {
	let out = '';
	let pending = []; // UTF-16 code units waiting to be base64-encoded
	const flush = () => {
		if (!pending.length) return;
		const bytes = [];
		for (const u of pending) bytes.push(u >> 8, u & 0xff);
		let bits = 0;
		let acc = 0;
		out += '&';
		for (const b of bytes) {
			acc = (acc << 8) | b;
			bits += 8;
			while (bits >= 6) {
				bits -= 6;
				out += B64[(acc >> bits) & 0x3f];
			}
		}
		if (bits > 0) out += B64[(acc << (6 - bits)) & 0x3f];
		out += '-';
		pending = [];
	};
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c >= 0x20 && c <= 0x7e) {
			flush();
			out += c === 0x26 ? '&-' : text[i];
		} else {
			pending.push(c);
		}
	}
	flush();
	return out;
}

/** Decodes modified UTF-7. Text that isn't valid is returned unchanged. */
export function decodeMUTF7(text) {
	if (!text.includes('&')) return text;
	let out = '';
	for (let i = 0; i < text.length; i++) {
		if (text[i] !== '&') {
			out += text[i];
			continue;
		}
		const end = text.indexOf('-', i + 1);
		if (end < 0) return text;
		if (end === i + 1) {
			out += '&';
			i = end;
			continue;
		}
		let bits = 0;
		let acc = 0;
		const bytes = [];
		for (const ch of text.slice(i + 1, end)) {
			const v = B64.indexOf(ch);
			if (v < 0) return text;
			acc = (acc << 6) | v;
			bits += 6;
			if (bits >= 8) {
				bits -= 8;
				bytes.push((acc >> bits) & 0xff);
			}
		}
		for (let k = 0; k + 1 < bytes.length; k += 2) out += String.fromCharCode((bytes[k] << 8) | bytes[k + 1]);
		i = end;
	}
	return out;
}
