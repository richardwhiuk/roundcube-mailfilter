// Builds editor.min.js and message.min.js (npm run build). The bundles
// include CodeMirror, Preact and SortableJS, all MIT-licensed; their
// licences go at the top.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const licence = readFileSync(new URL('./LICENSE-codemirror.txt', import.meta.url), 'utf8').trim();
const preactLicence = readFileSync(new URL('../node_modules/preact/LICENSE', import.meta.url), 'utf8').trim();
const sortableLicence = readFileSync(new URL('../node_modules/sortablejs/LICENSE', import.meta.url), 'utf8').trim();
const comment = (text) => text.split('\n').map((l) => (' * ' + l).trimEnd()).join('\n');

const common = {
	bundle: true,
	minify: true,
	format: 'iife',
	target: 'es2020',
	legalComments: 'none',
	jsx: 'automatic',
	jsxImportSource: 'preact',
};

// The rules editor (settings).
await build({
	...common,
	entryPoints: [new URL('./editor.js', import.meta.url).pathname],
	outfile: new URL('../editor.min.js', import.meta.url).pathname,
	banner: {
		js: '/*! Roundcube mailfilter plugin editor. Built from js/ in the plugin source (MIT licence).\n'
			+ ' * Includes CodeMirror 6, Lezer, style-mod, w3c-keyname, crelt and find-cluster-break\n'
			+ ' * (https://codemirror.net), under the following licence:\n *\n'
			+ comment(licence) + '\n *\n * Includes Preact (https://preactjs.com), under the following licence:\n *\n'
			+ comment(preactLicence) + '\n *\n * Includes SortableJS (https://sortablejs.github.io/Sortable/), under the following licence:\n *\n'
			+ comment(sortableLicence) + '\n */',
	},
});

// The "Create rule" dialog (mail view): no CodeMirror or SortableJS.
await build({
	...common,
	entryPoints: [new URL('./message/index.js', import.meta.url).pathname],
	outfile: new URL('../message.min.js', import.meta.url).pathname,
	banner: {
		js: '/*! Roundcube mailfilter plugin "Create rule" dialog. Built from js/ in the plugin source (MIT licence).\n'
			+ ' * Includes Preact (https://preactjs.com), under the following licence:\n *\n'
			+ comment(preactLicence) + '\n */',
	},
});
