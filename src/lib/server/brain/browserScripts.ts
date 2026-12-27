/**
 * Scripts that run inside pages of a granted DevHarbour browser. They are plain JavaScript
 * strings, so no bundler or TypeScript helper can change the code that reaches the page.
 */

/** Element ID of the drawn pointer; the page reader skips it. */
export const POINTER_ID = '__devharbour_brain_pointer';

/**
 * List the visible controls and headings of one document, in document order, with their role,
 * accessible name and state. Returns `{ items, nodes }`; `nodes[i]` is the element of `items[i]`.
 */
export const COLLECT_SOURCE = String.raw`(limit) => {
	const SELECTOR = [
		'a[href]', 'button', 'input:not([type=hidden])', 'select', 'textarea', 'summary',
		'[role=button]', '[role=link]', '[role=tab]', '[role=menuitem]', '[role=menuitemcheckbox]',
		'[role=menuitemradio]', '[role=checkbox]', '[role=radio]', '[role=switch]', '[role=option]',
		'[role=combobox]', '[role=textbox]', '[role=searchbox]', '[role=slider]', '[contenteditable]',
		'[tabindex]:not([tabindex="-1"])', 'h1', 'h2', 'h3', '[role=heading]', '[role=dialog]',
		'[role=alertdialog]', '[role=alert]'
	].join(',');
	const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 80);
	const roleOf = (el) => {
		const role = el.getAttribute('role');
		if (role) return role;
		const tag = el.tagName.toLowerCase();
		if (tag === 'a') return 'link';
		if (tag === 'button' || tag === 'summary') return 'button';
		if (/^h[1-6]$/.test(tag)) return 'heading';
		if (tag === 'select') return 'combobox';
		if (tag === 'textarea') return 'textbox';
		if (tag === 'input') {
			const type = String(el.type || 'text').toLowerCase();
			if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
			if (type === 'checkbox' || type === 'radio') return type;
			if (type === 'range') return 'slider';
			return type === 'search' ? 'searchbox' : 'textbox';
		}
		return el.isContentEditable ? 'textbox' : 'generic';
	};
	const attributeName = (el) => {
		for (const attribute of ['aria-label', 'title']) {
			const value = clean(el.getAttribute(attribute));
			if (value) return value;
		}
		const labelledBy = el.getAttribute('aria-labelledby');
		if (labelledBy) {
			const text = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '');
			if (clean(text.join(' '))) return clean(text.join(' '));
		}
		return '';
	};
	const nameOf = (el, role) => {
		const named = attributeName(el);
		// A focusable container would otherwise be named after all of its text.
		if (named || role === 'generic') return named;
		if (el.labels && el.labels.length) {
			const text = clean([...el.labels].map((label) => label.textContent).join(' '));
			if (text) return text;
		}
		if (el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(el.type)) return clean(el.value);
		const inner = clean(el.innerText);
		if (inner) return inner;
		for (const attribute of ['placeholder', 'alt', 'name']) {
			const value = clean(el.getAttribute(attribute));
			if (value) return value;
		}
		const image = el.querySelector('img[alt], svg title');
		return image ? clean(image.getAttribute('alt') || image.textContent) : '';
	};
	const statesOf = (el, hit) => {
		const states = [];
		const aria = (name) => el.getAttribute('aria-' + name);
		if (el.disabled || aria('disabled') === 'true') states.push('disabled');
		if (el.checked || aria('checked') === 'true') states.push('checked');
		if (aria('pressed') === 'true') states.push('pressed');
		if (aria('expanded') === 'true') states.push('expanded');
		if (aria('selected') === 'true') states.push('selected');
		if (aria('current') && aria('current') !== 'false') states.push('current');
		// Another element is on top at the center, for example a dialog backdrop.
		if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) states.push('covered');
		return states;
	};
	const items = [];
	const nodes = [];
	for (const el of document.querySelectorAll(SELECTOR)) {
		if (items.length >= limit) break;
		if (el.closest('#${POINTER_ID}')) continue;
		const rect = el.getBoundingClientRect();
		if (rect.width < 1 || rect.height < 1) continue;
		if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) continue;
		const style = getComputedStyle(el);
		if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
		const role = roleOf(el);
		const name = nameOf(el, role);
		if (!name && (role === 'generic' || role === 'heading')) continue;
		const x = Math.min(Math.max(rect.left + rect.width / 2, 0), innerWidth - 1);
		const y = Math.min(Math.max(rect.top + rect.height / 2, 0), innerHeight - 1);
		const item = { role, name, states: statesOf(el, document.elementFromPoint(x, y)) };
		const textual = ['textbox', 'searchbox', 'combobox'].includes(role);
		if (textual && el.type !== 'password' && typeof el.value === 'string' && el.value)
			item.value = clean(el.value).slice(0, 60);
		if (role === 'heading')
			item.level = Number(el.getAttribute('aria-level')) || Number(el.tagName.slice(1)) || undefined;
		items.push(item);
		nodes.push(el);
	}
	return { items, nodes };
}`;

/**
 * Draw the Brain pointer at viewport pixels `{ x, y }` in the top document, and pulse a ring
 * when `press` is true. The pointer ignores input, so it never blocks the page.
 */
export const POINTER_SOURCE = String.raw`(state) => {
	let pointer = document.getElementById('${POINTER_ID}');
	if (!pointer) {
		pointer = document.createElement('div');
		pointer.id = '${POINTER_ID}';
		pointer.setAttribute('aria-hidden', 'true');
		pointer.style.cssText =
			'position:fixed;left:0;top:0;width:24px;height:24px;z-index:2147483647;pointer-events:none;';
		pointer.innerHTML =
			'<span style="position:absolute;left:-10px;top:-11px;width:26px;height:26px;border-radius:50%;' +
			'border:2px solid #88c0d0;opacity:0"></span>' +
			'<svg width="24" height="24" viewBox="0 0 24 24" style="position:absolute;left:0;top:0">' +
			'<path d="M3 2l15 9.5-6.8 1.4L7.6 20z" fill="#eceff4" stroke="#2e3440" stroke-width="1.6"' +
			' stroke-linejoin="round"/></svg>';
		document.documentElement.appendChild(pointer);
	}
	// The arrow tip is at (3, 2) inside the pointer element.
	pointer.style.transform = 'translate(' + (state.x - 3) + 'px,' + (state.y - 2) + 'px)';
	if (state.press) {
		pointer.firstElementChild.animate(
			[{ transform: 'scale(0.4)', opacity: 0.95 }, { transform: 'scale(1.7)', opacity: 0 }],
			{ duration: 450, easing: 'ease-out' }
		);
	}
}`;
