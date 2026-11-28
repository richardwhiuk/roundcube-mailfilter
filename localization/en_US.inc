<?php

$labels = [];
$labels['rules'] = 'Mail filter rules';
$labels['problemline'] = 'Line $line: $message';

$messages = [];
$messages['savefailed'] = 'Could not save mail filter rules.';
$messages['readfailed'] = 'Could not read your mail filter rules. Editing is disabled.';
$messages['toolarge'] = 'Mail filter rules are too large.';
$messages['invaliduser'] = 'Mail filter rules are not available for this account.';
$messages['invalidrules'] = 'Not saved. Line $line: $message';
$messages['rejected'] = 'Not saved: maildrop rejected the rules. $message';
$messages['finishediting'] = 'Not saved: finish editing first (press Done or Cancel).';
$messages['fixerrors'] = 'Not saved: fix the errors marked in red first. maildrop would reject these rules.';
