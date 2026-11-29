<?php
// Checks lib/MaildropSyntax.php against tests/corpus.json (expected results
// from maildrop itself; see tests/oracle/). Run with PHP 7.3+:
//
//   php tests/run-php-tests.php [extra-filter-file ...]
//
// Extra files are reported as accepted or rejected, for trying the checker
// on a real .mailfilter.

require __DIR__ . '/../lib/MaildropSyntax.php';
require __DIR__ . '/../lib/MessageHeaders.php';
require __DIR__ . '/../lib/RulesHistory.php';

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

// lib/MessageHeaders.php: splitting raw headers as maildrop sees them.
$headerCases = [
	['folded lines are joined with a space, as maildrop does', "From: A\r\n <a@x.com>\r\nTo: b@y.com\r\n", ['from' => ['A  <a@x.com>'], 'to' => ['b@y.com']]],
	['names are lower-cased, repeats kept in order', "Received: one\nRECEIVED: two\n", ['received' => ['one', 'two']]],
	['encoded words are left as they are', "Subject: =?UTF-8?B?Q2Fmw6k=?=\n", ['subject' => ['=?UTF-8?B?Q2Fmw6k=?=']]],
	['the body is ignored', "From: a@x.com\n\nTo: not-a-header\n", ['from' => ['a@x.com']]],
	['lines that are not fields are skipped', "From a@x.com Mon Jan 1\nX-Y : z \nnot a field\n", ['x-y' => ['z']]],
	['empty values are kept', "Cc:\n", ['cc' => ['']]],
];
$headerFail = 0;
foreach ($headerCases as list($name, $raw, $want)) {
	$got = MessageHeaders::parse($raw);
	if ($got !== $want) {
		$headerFail++;
		echo "not ok - headers: $name\n    expected " . json_encode($want) . "\n    got      " . json_encode($got) . "\n";
	}
}
$lines = MessageHeaders::lines("Subject: Hi\nX-Thing:  a\n\tb\nsubject: again\n");
if ($lines !== [['Subject', 'Hi'], ['X-Thing', "a \tb"], ['subject', 'again']]) {
	$headerFail++;
	echo "not ok - headers: lines() keeps order and names as written\n    got " . json_encode($lines) . "\n";
}
$fields = MessageHeaders::parse("To: a@x.com\nTo: b@y.com\n");
if (MessageHeaders::joined($fields, 'to') !== 'a@x.com, b@y.com' || MessageHeaders::first($fields, 'to') !== 'a@x.com'
	|| MessageHeaders::first($fields, 'cc') !== '' || MessageHeaders::joined($fields, 'cc') !== '') {
	$headerFail++;
	echo "not ok - headers: first() and joined()\n";
}
echo ($headerFail ? "$headerFail of " : 'all ') . (count($headerCases) + 2) . " header cases " . ($headerFail ? 'failed' : 'passed') . "\n";
$fail += $headerFail;

// The rules history (lib/RulesHistory.php): reading the helper's "list".
$historyFail = 0;
$historyChecks = [
	'backup names' => RulesHistory::is_backup('.mailfilter.20261129T143005Z')
		&& !RulesHistory::is_backup('.mailfilter')
		&& !RulesHistory::is_backup('.mailfilter.bak')
		&& !RulesHistory::is_backup('../.mailfilter.20261129T143005Z')
		&& !RulesHistory::is_backup(".mailfilter.20261129T143005Z\n")
		&& !RulesHistory::is_backup(['.mailfilter.20261129T143005Z']),
	'version names' => RulesHistory::is_version('.mailfilter')
		&& RulesHistory::is_version('.mailfilter.20261129T143005Z')
		&& !RulesHistory::is_version(".mailfilter\n")
		&& !RulesHistory::is_version('.mailfilter.bak')
		&& !RulesHistory::is_version(null),
	'timestamps' => RulesHistory::time('20261129T143005Z') === gmmktime(14, 30, 5, 11, 29, 2026)
		&& RulesHistory::time('20261340T000000Z') === null
		&& RulesHistory::time('2026-11-29') === null,
	'list' => RulesHistory::parse(
		".mailfilter.20261128T091500Z 20261128T091500Z 10\n"
		. ".mailfilter 20261129T143005Z 11\n"
		. ".mailfilter.20261129T091500Z 20261129T091500Z 12\n"
		. ".mailfilter.20261127T091500Z 20261126T091500Z 1\n" // name and time disagree
		. ".mailfilter.bak 20261129T091500Z 1\n"
		. "rubbish\n"
	) === [
		['name' => '.mailfilter', 'current' => true, 'time' => gmmktime(14, 30, 5, 11, 29, 2026), 'size' => 11],
		['name' => '.mailfilter.20261129T091500Z', 'current' => false, 'time' => gmmktime(9, 15, 0, 11, 29, 2026), 'size' => 12],
		['name' => '.mailfilter.20261128T091500Z', 'current' => false, 'time' => gmmktime(9, 15, 0, 11, 28, 2026), 'size' => 10],
	],
	'empty list' => RulesHistory::parse('') === [],
];
foreach ($historyChecks as $name => $ok) {
	if (!$ok) {
		$historyFail++;
		echo "not ok - history: $name\n";
	}
}
echo ($historyFail ? "$historyFail of " : 'all ') . count($historyChecks) . " history cases " . ($historyFail ? 'failed' : 'passed') . "\n";
$fail += $historyFail;

foreach (array_slice($argv, 1) as $file) {
	$r = MaildropSyntax::check(file_get_contents($file));
	echo "$file: " . ($r['ok'] ? 'OK' : 'REJECTED') . "\n";
	foreach (array_merge($r['errors'], $r['warnings']) as $d) {
		echo "  line {$d['line']}: {$d['message']}" . (!empty($d['hint']) ? " ({$d['hint']})" : '') . "\n";
	}
}

exit($fail ? 1 : 0);
