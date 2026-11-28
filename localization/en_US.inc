<?php

$labels = [];
$labels['rules'] = 'Mail filter rules';
$labels['problemline'] = 'Line $line: $message';
$labels['discard'] = 'Discard changes';

$messages = [];
$messages['savefailed'] = 'Could not save mail filter rules.';
$messages['readfailed'] = 'Could not read your mail filter rules. Editing is disabled.';
$messages['toolarge'] = 'Mail filter rules are too large.';
$messages['invaliduser'] = 'Mail filter rules are not available for this account.';
$messages['invalidrules'] = 'Not saved. Line $line: $message';
$messages['rejected'] = 'Not saved: maildrop rejected the rules. $message';
$messages['foldercreated'] = 'Folder created.';
$messages['foldercreatefailed'] = 'The folder could not be created. If mail has already been delivered to it, maildrop may have made a file of that name in your Maildir, which needs removing first.';
$messages['folderinvalid'] = 'That is not a valid folder name.';
$messages['discarded'] = 'Changes discarded. Use Undo to get them back.';
$messages['discardconfirm'] = 'Discard your changes and go back to the saved rules?';
$messages['finishediting'] = 'Not saved: finish editing first (press Done or Cancel).';
$messages['fixerrors'] = 'Not saved: fix the errors marked in red first. maildrop would reject these rules.';
