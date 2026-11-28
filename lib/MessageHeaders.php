<?php

/**
 * Splits a message's raw header block into fields, the way maildrop reads
 * them: folded lines joined (each line break becomes a space, as in
 * maildrop's rfc2045_decodemsgtoutf8), values not yet decoded.
 *
 * Kept free of Roundcube classes so tests/run-php-tests.php can check it.
 */
class MessageHeaders
{
	/**
	 * maildrop shows these headers' values as address lists (see
	 * RFC822HDR_IS_ADDR in maildrop's rfc822hdr.h); others are decoded
	 * as text.
	 */
	const ADDRESS_HEADERS = ['from', 'to', 'cc', 'bcc', 'in-reply-to', 'resent-from', 'resent-to', 'resent-cc', 'resent-bcc'];

	/** The headers hasaddr() looks in (see rfc822hasaddr in maildrop's recipenode.C). */
	const HASADDR_HEADERS = ['to', 'cc', 'resent-to', 'resent-cc'];

	/**
	 * @return array [[name as written, value], ...] in order
	 */
	public static function lines($raw)
	{
		// Stop at the end of the headers if a body follows.
		$parts = preg_split('/\r?\n\r?\n/', (string) $raw, 2);
		// Unfold: a line starting with a space or tab continues the one
		// before it.
		$text = preg_replace('/\r?\n(?=[ \t])/', ' ', $parts[0]);

		$out = [];
		foreach (preg_split('/\r?\n/', $text) as $line) {
			// A field name is printable ASCII other than space and colon.
			if (!preg_match('/^([!-9;-~]+)[ \t]*:[ \t]*(.*)$/', $line, $m)) {
				continue;
			}
			$out[] = [$m[1], rtrim($m[2])];
		}
		return $out;
	}

	/**
	 * @return array lower-case field name => list of values, in order
	 */
	public static function parse($raw)
	{
		$out = [];
		foreach (self::lines($raw) as $line) {
			$out[strtolower($line[0])][] = $line[1];
		}
		return $out;
	}

	/** The first value of a field, or ''. */
	public static function first($fields, $name)
	{
		return isset($fields[$name][0]) ? $fields[$name][0] : '';
	}

	/** All values of a field, joined with ", " (for address lists). */
	public static function joined($fields, $name)
	{
		return isset($fields[$name]) ? implode(', ', $fields[$name]) : '';
	}
}
