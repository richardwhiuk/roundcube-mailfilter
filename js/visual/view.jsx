// The visual view of a .mailfilter file (read-only for now): collapsible
// sections made from top-level comments, rules as cards with their nested
// rules, and a filter box.

import { render } from 'preact';
import { useState, useMemo, useEffect, useRef } from 'preact/hooks';
import { sections as makeSections, printVisualWithPositions } from './model.js';
import { testParts, joinWord, actionParts, searchText, commentText } from './labels.js';

// Keys that survive re-reading the text (item ids don't): the heading text,
// numbered if several sections share it.
function sectionKeys(sections) {
	const seen = new Map();
	return sections.map((s) => {
		const text = s.heading.map((c) => c.text).join('\n') || '(top)';
		const n = (seen.get(text) ?? 0) + 1;
		seen.set(text, n);
		return n === 1 ? text : `${text}#${n}`;
	});
}
const ruleCount = (items) => items.filter((i) => i.kind === 'rule').length;

function Chevron({ open }) {
	return <span class={'mf-chevron' + (open ? ' mf-open' : '')} aria-hidden="true">▸</span>;
}

function ShowCode({ id, ctx, label }) {
	return (
		<button type="button" class="mf-show-code" title="Show in the code editor"
			aria-label={label} onClick={() => ctx.showCode(ctx.positions.get(id))}>
			{'</>'}
		</button>
	);
}

function Condition({ condition }) {
	const out = [];
	condition.tests.forEach((t, n) => {
		if (n) out.push(<span class="mf-join"> {joinWord(condition)} </span>);
		testParts(t).forEach((p, k) => {
			if (k) out.push(' ');
			out.push(<span class={'mf-' + p.role}>{p.text}</span>);
		});
	});
	return <span class="mf-condition">{out}</span>;
}

function Action({ action, otherwise }) {
	const p = actionParts(action);
	return (
		<span class={'mf-action-chip mf-action-' + p.kind}>
			{otherwise && <span class="mf-otherwise">otherwise </span>}
			<span class="mf-verb">{p.kind === 'discard' ? p.verb : '→ '}</span>
			{p.kind === 'forward' && <span class="mf-verb">forward to </span>}
			{p.target && <span class="mf-target">{p.target}</span>}
		</span>
	);
}

function Item({ item, ctx, otherwise }) {
	if (item.kind === 'comment') {
		return <li class="mf-comment-row">{commentText(item.text)}</li>;
	}
	if (item.kind === 'action') {
		return (
			<li class="mf-action-row">
				<span class="mf-spacer" />{' '}
				<Action action={item.action} otherwise={otherwise} />
			</li>
		);
	}
	const { children } = item;
	const inline = children.length === 1 && children[0].kind === 'action';
	const open = !ctx.collapsedRules.has(item.id);
	return (
		<li class="mf-rule">
			<div class="mf-rule-row">
				<div class="mf-rule-line">
					{!inline && children.length > 0
						? (
							<button type="button" class="mf-toggle" aria-expanded={open ? 'true' : 'false'}
								aria-label={open ? 'Collapse rule' : 'Expand rule'} onClick={() => ctx.toggleRule(item.id)}>
								<Chevron open={open} />
							</button>
						)
						: <span class="mf-spacer" />}
					<span class="mf-if">If</span>{' '}
					<Condition condition={item.condition} />
					{!inline && !open && <span class="mf-hidden-count">{children.length} inside</span>}
					<ShowCode id={item.id} ctx={ctx} label="Show this rule in the code editor" />
				</div>
				{inline && ' '}
				{inline && (
					<div class="mf-rule-then">
						<Action action={children[0].action} />
					</div>
				)}
			</div>
			{!inline && open && children.length > 0 && (
				<ul class="mf-items mf-children">
					{children.map((c, n) => (
						<Item key={c.id} item={c} ctx={ctx}
							otherwise={c.kind === 'action' && children.slice(0, n).some((x) => x.kind === 'rule')} />
					))}
				</ul>
			)}
		</li>
	);
}

function Section({ section, open, onToggle, ctx }) {
	const { heading, items } = section;
	const n = ruleCount(items);
	return (
		<section class="mf-section">
			{heading.length > 0 && (
				<h3 class="mf-section-heading">
					<button type="button" class="mf-section-toggle" aria-expanded={open ? 'true' : 'false'} onClick={onToggle}>
						<Chevron open={open} />
						<span class="mf-section-title">
							{heading.map((c) => <span class="mf-section-line">{commentText(c.text)}</span>)}
						</span>
						<span class="mf-count">{n === 0 ? 'empty' : n === 1 ? '1 rule' : `${n} rules`}</span>
					</button>
					<ShowCode id={heading[0].id} ctx={ctx} label="Show this section in the code editor" />
				</h3>
			)}
			{(open || heading.length === 0) && items.length > 0 && (
				<ul class="mf-items">
					{items.map((item) => <Item key={item.id} item={item} ctx={ctx} />)}
				</ul>
			)}
		</section>
	);
}

function Unsupported({ result, showCode }) {
	return (
		<div class="mf-unsupported" role="status">
			<p>{result.reason}</p>
			<p>The visual editor can't show these rules, so use the Code tab to edit them.</p>
			<button type="button" class="btn btn-secondary button" onClick={() => showCode(result.offset)}>
				Show line {result.line} in the code editor
			</button>
		</div>
	);
}

function VisualView({ result, showCode }) {
	const [query, setQuery] = useState('');
	const [filter, setFilter] = useState('');
	const [openSections, setOpenSections] = useState(() => new Set());
	const [collapsedRules, setCollapsedRules] = useState(() => new Set());
	const timer = useRef(null);

	// Debounce the filter box: filtering ~800 rules on every key is wasteful.
	useEffect(() => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setFilter(query.trim().toLowerCase()), 150);
		return () => clearTimeout(timer.current);
	}, [query]);

	const doc = result.ok ? result.doc : null;
	const positions = useMemo(() => (doc ? printVisualWithPositions(doc).positions : new Map()), [doc]);
	const allSections = useMemo(() => (doc ? makeSections(doc) : []), [doc]);
	const keys = useMemo(() => sectionKeys(allSections), [allSections]);
	const index = useMemo(() => new Map(
		allSections.flatMap((s) => s.items.map((i) => [i.id, searchText(i).toLowerCase()])),
	), [allSections]);

	if (!result.ok) return <Unsupported result={result} showCode={showCode} />;

	const ctx = {
		positions,
		showCode,
		collapsedRules,
		toggleRule(id) {
			const next = new Set(collapsedRules);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			setCollapsedRules(next);
		},
	};

	// With a filter, show matching items, in sections that are all open.
	let shown = allSections.map((s, n) => ({ section: s, key: keys[n] }));
	if (filter) {
		shown = shown.map(({ section, key }) => {
			const headingMatch = section.heading.some((c) => c.text.toLowerCase().includes(filter));
			const items = headingMatch ? section.items : section.items.filter((i) => index.get(i.id).includes(filter));
			return { section: { ...section, items }, key, match: headingMatch || items.length > 0 };
		}).filter((x) => x.match);
	}

	const total = allSections.reduce((n, s) => n + ruleCount(s.items), 0);
	const matching = shown.reduce((n, x) => n + ruleCount(x.section.items), 0);
	const allOpen = () => setOpenSections(new Set(keys));
	const allClosed = () => setOpenSections(new Set());

	return (
		<div class="mf-visual">
			<div class="mf-toolbar">
				<input type="search" class="form-control mf-filter" placeholder="Filter rules…"
					aria-label="Filter rules" value={query} onInput={(e) => setQuery(e.currentTarget.value)} />
				<button type="button" class="btn btn-secondary button mf-expand-all" onClick={allOpen}>Expand all</button>
				<button type="button" class="btn btn-secondary button mf-collapse-all" onClick={allClosed}>Collapse all</button>
				<span class="mf-summary" aria-live="polite">
					{filter ? `${matching} of ${total} rules match` : `${total} rules in ${allSections.filter((s) => s.heading.length).length} sections`}
				</span>
			</div>
			<div class="mf-sections">
				{shown.map(({ section, key }) => (
					<Section key={key} section={section} ctx={ctx}
						open={!!filter || openSections.has(key)}
						onToggle={() => {
							const next = new Set(openSections);
							if (next.has(key)) next.delete(key);
							else next.add(key);
							setOpenSections(next);
						}} />
				))}
				{filter && shown.length === 0 && <p class="mf-empty">No rules match “{query.trim()}”.</p>}
				{!filter && total === 0 && allSections.length === 0 && <p class="mf-empty">There are no rules yet.</p>}
			</div>
		</div>
	);
}

/**
 * Renders the visual view into el. showCode(offset) is called to show a
 * position in the code editor. Returns { update(result) } to re-render
 * with a new readVisual() result.
 */
export function mountVisual(el, { showCode }) {
	return {
		update(result) {
			render(<VisualView result={result} showCode={showCode} />, el);
		},
	};
}
