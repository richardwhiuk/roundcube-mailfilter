<?php

$labels = [];
$labels['rules'] = 'Mail filter rules';
$labels['problemline'] = 'Line $line: $message';
$labels['discard'] = 'Discard changes';
$labels['createrule'] = 'Create rule';
$labels['createruletitle'] = 'Create a mail filter rule for messages like this one';
$labels['addrule'] = 'Add rule';
$labels['move'] = 'Move';
$labels['runrules'] = 'Run rules';
$labels['runrulestitle'] = 'Check the messages in this folder against your mail filter rules';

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
$messages['changed'] = 'Not saved: your rules were changed somewhere else (for example, a rule was added from a message) after you opened them. Your edits are shown: Save again to replace those changes, or Discard to see the rules as they are now.';
$messages['changedsince'] = 'Your rules were changed somewhere else after this opened. They have been reloaded: press Add rule again.';
$messages['ruleadded'] = 'Rule added.';
$messages['messagefailed'] = 'Could not read this message.';
$messages['notutf8'] = 'Your rules contain text that is not UTF-8, so they can only be edited in Settings.';
$messages['noresponse'] = 'The server did not respond. Please try again.';
$messages['ruleplaced'] = 'The rule from the message has been added, but not saved yet. Check it, then press Save.';
$messages['searchfailed'] = 'Could not look for other messages like this one.';
$messages['movefailed'] = 'The messages could not be moved.';
$messages['moved'] = 'Messages moved: $count.';
