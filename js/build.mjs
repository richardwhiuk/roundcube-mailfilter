// Builds editor.min.js (npm run build). The bundle includes CodeMirror and
// related packages, all MIT-licensed; their licence goes at the top.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const licence = readFileSync(new URL('./LICENSE-codemirror.txt', import.meta.url), 'utf8').trim();
const preactLicence = readFileSync(new URL('../node_modules/preact/LICENSE', import.meta.url), 'utf8').trim();
const sortableLicence = readFileSync(new URL('../node_modules/sortablejs/LICENSE', import.meta.url), 'utf8').trim();
const comment = (text) => text.split('\n').map((l) => (' * ' + l).trimEnd()).join('\n');

await build({
	entryPoints: [new URL('./editor.js', import.meta.url).pathname],
	outfile: new URL('../editor.min.js', import.meta.url).pathname,
	bundle: true,
	minify: true,
	format: 'iife',
	target: 'es2020',
	legalComments: 'none',
	jsx: 'automatic',
	jsxImportSource: 'preact',
	banner: {
		js: '/*! Roundcube mailfilter plugin editor. Built from js/ in the plugin source (GPL-3.0-or-later).\n'
			+ ' * Includes CodeMirror 6, Lezer, style-mod, w3c-keyname, crelt and find-cluster-break\n'
			+ ' * (https://codemirror.net), under the following licence:\n *\n'
			+ comment(licence) + '\n *\n * Includes Preact (https://preactjs.com), under the following licence:\n *\n'
			+ comment(preactLicence) + '\n *\n * Includes SortableJS (https://sortablejs.github.io/Sortable/), under the following licence:\n *\n'
			+ comment(sortableLicence) + '\n */',
	},
});
