<?php

/**
 * The versions of ~/.mailfilter that bin/mailfilter-rules keeps: reading
 * its "list" output and checking version names.
 *
 * Kept free of Roundcube classes so tests/run-php-tests.php can check it.
 */
class RulesHistory
{
	/** A backup's name: ".mailfilter." and when it was saved, in UTC. */
	const NAME = '/^\.mailfilter\.(\d{8}T\d{6}Z)$/D';

	/** Is $name a backup's name (and nothing else)? */
	public static function is_backup($name)
	{
		return is_string($name) && preg_match(self::NAME, $name) === 1;
	}

	/** Is $name the current file's name (".mailfilter") or a backup's? */
	public static function is_version($name)
	{
		return $name === '.mailfilter' || self::is_backup($name);
	}

	/**
	 * When a version was saved, from its timestamp (YYYYMMDDTHHMMSSZ).
	 *
	 * @return int|null Unix time
	 */
	public static function time($stamp)
	{
		if (!preg_match('/^\d{8}T\d{6}Z$/D', (string) $stamp)) {
			return null;
		}
		$date = DateTime::createFromFormat('!Ymd\THis\Z', $stamp, new DateTimeZone('UTC'));
		// createFromFormat rolls over impossible dates (20261340...): refuse them.
		if (!$date || $date->format('Ymd\THis\Z') !== $stamp) {
			return null;
		}
		return $date->getTimestamp();
	}

	/**
	 * Reads the helper's "list" output. Lines that don't look right are
	 * left out.
	 *
	 * @return array [['name' => string, 'current' => bool, 'time' => int, 'size' => int], ...]
	 *               the current file first (if there is one), then the backups, newest first
	 */
	public static function parse($stdout)
	{
		$versions = [];
		foreach (explode("\n", (string) $stdout) as $line) {
			if (!preg_match('/^(\.mailfilter(?:\.\d{8}T\d{6}Z)?) (\d{8}T\d{6}Z) (\d+)$/D', $line, $m)) {
				continue;
			}
			$current = $m[1] === '.mailfilter';
			// A backup's name says when it was saved.
			if (!$current && $m[1] !== '.mailfilter.' . $m[2]) {
				continue;
			}
			$time = self::time($m[2]);
			if ($time === null) {
				continue;
			}
			$versions[] = ['name' => $m[1], 'current' => $current, 'time' => $time, 'size' => (int) $m[3]];
		}
		usort($versions, function ($a, $b) {
			return [$b['current'], $b['time']] <=> [$a['current'], $a['time']];
		});
		return $versions;
	}
}
