<?php
// Checks lib/MaildropSyntax.php against tests/corpus.json (expected results
// from maildrop itself; see tests/oracle/). Run with PHP 7.3+:
//
//   php tests/run-php-tests.php [extra-filter-file ...]
//
// Extra files are reported as accepted or rejected, for trying the checker
// on a real .mailfilter.

require __DIR__ . '/../lib/MaildropSyntax.php';

$corpus = json_decode(file_get_contents(__DIR__ . '/corpus.json'), true);
$fail = 0;

foreach ($corpus as $c) {
	$r = MaildropSyntax::check($c['text']);
	$problems = [];

	if ($r['maildrop'] !== $c['maildrop']) {
		$problems[] = 'maildrop messages: expected ' . json_encode($c['maildrop']) . ', got ' . json_encode($r['maildrop']);
	}
	$regexErrors = array_filter($r['errors'], function ($e) {
		return strpos($e['message'], 'Invalid pattern') === 0;
	});
	$wantRegex = !empty($c['regexError']);
	if ((bool) $regexErrors !== $wantRegex) {
		$problems[] = 'regex error: expected ' . ($wantRegex ? 'one' : 'none') . ', got ' . json_encode(array_values($regexErrors));
	}
	if ($r['ok'] !== ($c['ok'] && !$wantRegex)) {
		$problems[] = 'ok: expected ' . json_encode($c['ok'] && !$wantRegex);
	}
	if (!empty($c['hint'])) {
		$hint = isset($r['errors'][0]['hint']) ? $r['errors'][0]['hint'] : '';
		if (strpos((string) $hint, $c['hint']) === false) {
			$problems[] = "hint containing \"{$c['hint']}\", got " . json_encode($hint);
		}
	}
	$warnings = array_column($r['warnings'], 'message');
	if (!empty($c['warn'])) {
		$found = false;
		foreach ($warnings as $w) {
			$found = $found || strpos($w, $c['warn']) !== false;
		}
		if (!$found) {
			$problems[] = "warning containing \"{$c['warn']}\", got " . json_encode($warnings);
		}
	} elseif ($warnings) {
		$problems[] = 'unexpected warnings ' . json_encode($warnings);
	}

	if ($problems) {
		$fail++;
		echo "not ok - {$c['name']}\n";
		foreach ($problems as $p) {
			echo "    $p\n";
		}
	}
}

echo ($fail ? "$fail of " : 'all ') . count($corpus) . " cases " . ($fail ? 'failed' : 'passed') . "\n";

foreach (array_slice($argv, 1) as $file) {
	$r = MaildropSyntax::check(file_get_contents($file));
	echo "$file: " . ($r['ok'] ? 'OK' : 'REJECTED') . "\n";
	foreach (array_merge($r['errors'], $r['warnings']) as $d) {
		echo "  line {$d['line']}: {$d['message']}" . (!empty($d['hint']) ? " ({$d['hint']})" : '') . "\n";
	}
}

exit($fail ? 1 : 0);
