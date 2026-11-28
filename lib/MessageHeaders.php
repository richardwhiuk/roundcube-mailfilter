<?php

/**
 * Splits a message's raw header block into fields, as maildrop sees them:
 * folded lines joined, values left encoded (maildrop matches the raw text,
 * so "=?UTF-8?B?...?=" stays as it is).
 *
 * Kept free of Roundcube classes so tests/run-php-tests.php can check it.
 */
class MessageHeaders
{
	/**
	 * @return array lower-case field name => list of values, in order
	 */
	public static function parse($raw)
	{
		// Stop at the end of the headers if a body follows.
		$parts = preg_split('/\r?\n\r?\n/', (string) $raw, 2);
		// Unfold: a line starting with a space or tab continues the one
		// before it.
		$text = preg_replace('/\r?\n(?=[ \t])/', '', $parts[0]);

		$out = [];
		foreach (preg_split('/\r?\n/', $text) as $line) {
			// A field name is printable ASCII other than space and colon.
			if (!preg_match('/^([!-9;-~]+)[ \t]*:[ \t]*(.*)$/', $line, $m)) {
				continue;
			}
			$out[strtolower($m[1])][] = rtrim($m[2]);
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
