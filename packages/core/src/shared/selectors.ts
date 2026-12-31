/**
 * Attribute selectors over the page-visible DOM, for `querySelector` and its
 * kin and for the selectors in a stylesheet.
 *
 * A page cannot see `scramjet-attr-*`. Attribute selectors for rewritten
 * attributes instead match the author's value in the mirror, while ordinary
 * attributes keep native matching. This works inside selector lists and
 * functional pseudo-classes because each attribute selector is replaced in
 * place. A stylesheet's selectors can be read back, so the replacement has an
 * inverse, {@link unrewriteAttributeSelectors}.
 *
 * https://drafts.csswg.org/selectors/#attribute-selectors
 */

import {
	MIRROR_PREFIX,
	isInternalAttribute,
	mayBeMirrored,
	mirrorAttributeName,
} from "@/shared/attributeNames";
import {
	Number_parseInt,
	RegExp_exec,
	String_charCodeAt,
	String_fromCodePoint,
	String_indexOf,
	String_startsWith,
	String_substring,
	String_toLowerCase,
} from "@/shared/snapshot";

/** A simple selector that matches no element, valid anywhere `[attr]` is. */
const NEVER = ":not(*)";

function isHex(c: number): boolean {
	return (
		(c >= 0x30 && c <= 0x39) ||
		(c >= 0x41 && c <= 0x46) ||
		(c >= 0x61 && c <= 0x66)
	);
}

function isWhitespace(c: number): boolean {
	return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
}

/**
 * The index just past the `]` closing the attribute selector opened at
 * `start`, skipping strings and escapes, or -1 when it is never closed.
 */
function closingBracket(selector: string, start: number): number {
	let quote = 0;
	for (let i = start + 1; i < selector.length; i++) {
		const c = String_charCodeAt(selector, i);
		if (c === 0x5c) {
			i++;
			continue;
		}
		if (quote) {
			if (c === quote) quote = 0;
			continue;
		}
		if (c === 0x22 || c === 0x27) quote = c;
		else if (c === 0x5d) return i + 1;
	}

	return -1;
}

/**
 * The attribute name an attribute selector's body tests for, with its CSS
 * escapes decoded and its namespace prefix dropped.
 */
function attributeName(body: string): {
	name: string;
	start: number;
	end: number;
	namespaced: boolean;
} {
	let i = 0;
	while (i < body.length && isWhitespace(String_charCodeAt(body, i))) i++;
	let start = i;

	const ident = (): string => {
		let out = "";
		while (i < body.length) {
			const c = String_charCodeAt(body, i);
			if (c === 0x5c) {
				i++;
				let hex = "";
				while (
					hex.length < 6 &&
					i < body.length &&
					isHex(String_charCodeAt(body, i))
				) {
					hex += body[i++];
				}
				if (hex.length > 0) {
					if (i < body.length && isWhitespace(String_charCodeAt(body, i))) {
						i++;
					}
					const point = Number_parseInt(hex, 16);
					out += String_fromCodePoint(
						point === 0 || point > 0x10ffff ? 0xfffd : point
					);
				} else if (i < body.length) {
					out += body[i++];
				}
				continue;
			}
			// the end of a name: whitespace, a namespace separator, a matcher,
			// or the case-sensitivity flag after one
			if (
				isWhitespace(c) ||
				c === 0x7c || // |
				c === 0x3d || // =
				c === 0x7e || // ~
				c === 0x5e || // ^
				c === 0x24 || // $
				c === 0x2a // *
			) {
				break;
			}
			out += body[i++];
		}

		return out;
	};

	// `*|name`, `ns|name` and `|name` - the part before a lone `|` (one that
	// is not the start of `|=`) is a namespace prefix
	let name = String_charCodeAt(body, i) === 0x2a ? (i++, "*") : ident();
	let namespaced = false;
	if (
		String_charCodeAt(body, i) === 0x7c &&
		String_charCodeAt(body, i + 1) !== 0x3d
	) {
		namespaced = true;
		i++;
		start = i;
		name = ident();
	}

	return { name, start, end: i, namespaced };
}

/** What {@link matchPageValue} puts before the attribute selector it is given. */
const BEFORE_ORIGINAL = ":not(:where(:not(";

/** Whether an attribute selector's body ends in an `i` or `s` flag. */
const hasFlag = /["'\s]\s*[is]\s*$/i;

/**
 * What matches `original`, an attribute selector whose brackets hold `body`,
 * against the value the page sees, or null when `original` does.
 */
function matchPageValue(
	original: string,
	body: string,
	inSheet: boolean
): string | null {
	const attribute = attributeName(body);
	if (isInternalAttribute(attribute.name)) return NEVER;
	const name = String_toLowerCase(attribute.name);
	// `[xlink\:href]` doesn't find a namespaced attribute, and its mirror,
	// which has no namespace, would be found
	if (
		attribute.namespaced ||
		String_indexOf(name, ":") !== -1 ||
		!mayBeMirrored(name)
	) {
		return null;
	}

	const mirrorName = mirrorAttributeName(name);
	const test = String_substring(body, attribute.end);
	// HTML has the value of `target` match in any case, under its own name only
	// https://html.spec.whatwg.org/multipage/semantics-other.html#case-sensitivity-of-selectors
	const flag =
		name === "target" &&
		String_indexOf(test, "=") !== -1 &&
		!RegExp_exec(hasFlag, test)
			? " i"
			: "";
	const mirror =
		"[" +
		String_substring(body, 0, attribute.start) +
		mirrorName +
		test +
		flag +
		"]";

	// If a mirror exists, the live attribute is hidden by that mirror's value.
	const live = `${original}:not([${mirrorName}])`;
	if (!inSheet) return `:is(${live},${mirror})`;

	// The same as "not neither", which takes longer to match. But `:is()`
	// forgives an invalid selector in it, which has to take its rule along, and
	// the `:where()` leaves one attribute to count towards specificity, as the
	// author wrote.
	return `${BEFORE_ORIGINAL}${live})):not(${mirror}))`;
}

/**
 * `selector` with internal attributes hidden and mirrored attributes matched
 * against their page-visible value. Null means the native selector is enough.
 * One that goes into a stylesheet has to say so.
 */
export function rewriteAttributeSelectors(
	selector: string,
	inSheet = false
): string | null {
	let out = "";
	let last = 0;
	let quote = 0;

	for (let i = 0; i < selector.length; i++) {
		const c = String_charCodeAt(selector, i);
		if (c === 0x5c) {
			i++;
			continue;
		}
		if (quote) {
			if (c === quote) quote = 0;
			continue;
		}
		if (c === 0x22 || c === 0x27) {
			quote = c;
			continue;
		}
		if (c === 0x2f && String_charCodeAt(selector, i + 1) === 0x2a) {
			const close = String_indexOf(selector, "*/", i + 2);
			if (close === -1) break;
			i = close + 1;
			continue;
		}
		if (c !== 0x5b) continue;

		const end = closingBracket(selector, i);
		// unterminated: the parser closes it at the end of the input
		const stop = end === -1 ? selector.length : end;
		const body = String_substring(
			selector,
			i + 1,
			end === -1 ? stop : stop - 1
		);
		const replacement = matchPageValue(`[${body}]`, body, inSheet);
		if (replacement !== null) {
			out += String_substring(selector, last, i) + replacement;
			last = stop;
		}
		i = stop - 1;
	}

	return last === 0 ? null : out + String_substring(selector, last);
}

/**
 * A sheet's `selector` as it was before {@link rewriteAttributeSelectors}. CSSOM
 * serializes the original and its copy for the mirror alike, so what the
 * original is replaced with now is what its replacement was serialized to.
 */
export function unrewriteAttributeSelectors(selector: string): string {
	if (String_indexOf(selector, MIRROR_PREFIX) === -1) return selector;

	let out = "";
	let last = 0;
	let start = String_indexOf(selector, BEFORE_ORIGINAL);
	while (start !== -1) {
		const from = start + BEFORE_ORIGINAL.length;
		const end = closingBracket(selector, from);
		const original = String_substring(selector, from, end);
		const replacement = matchPageValue(
			original,
			String_substring(original, 1, original.length - 1),
			true
		);
		let next = from;
		if (
			replacement !== null &&
			String_startsWith(selector, replacement, start)
		) {
			out += String_substring(selector, last, start) + original;
			last = next = start + replacement.length;
		}
		start = String_indexOf(selector, BEFORE_ORIGINAL, next);
	}

	return out + String_substring(selector, last);
}
