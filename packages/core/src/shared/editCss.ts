/**
 * {@link editCss} finds what the proxy has to change in a stylesheet. How CSS is
 * read is known here only; what the text becomes is up to the caller.
 */

import {
	Number_parseInt,
	Number_toString,
	RegExp_exec,
	String,
	String_charCodeAt,
	String_fromCodePoint,
	String_indexOf,
	String_replace,
	String_startsWith,
	String_substring,
	String_toLowerCase,
	String_trim,
} from "@/shared/snapshot";

// A token of one character has that character's code as its type.
const EOF = 0;
const OTHER = -1;
const FUNCTION = -2;
const AT_KEYWORD = -3;
const STRING = -4;
/** An unquoted `url()`. A quoted one is a `FUNCTION` and a `STRING`. */
const URL_TOKEN = -5;

const BACKSLASH = 0x5c;
const LEFT_PAREN = 0x28;
const RIGHT_PAREN = 0x29;
const SEMICOLON = 0x3b;
const LEFT_BRACKET = 0x5b;
const RIGHT_BRACKET = 0x5d;
const LEFT_BRACE = 0x7b;
const RIGHT_BRACE = 0x7d;

// Past the end of the text a character code is NaN, which is none of these.
const isNewline = (c: number) => c === 0x0a || c === 0x0d || c === 0x0c;
const isWhitespace = (c: number) => c === 0x20 || c === 0x09 || isNewline(c);
const isQuote = (c: number) => c === 0x22 || c === 0x27;
const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
const isHex = (c: number) =>
	isDigit(c) || ((c | 0x20) >= 0x61 && (c | 0x20) <= 0x66);
/** NUL is read as U+FFFD, so it is one. */
const isNameCharacter = (c: number) =>
	((c | 0x20) >= 0x61 && (c | 0x20) <= 0x7a) ||
	isDigit(c) ||
	c === 0x2d ||
	c === 0x5f ||
	c >= 0x80 ||
	c === 0;

/** Past the character at `i`: a CRLF is one. */
function pastCharacter(css: string, i: number): number {
	return String_charCodeAt(css, i) === 0x0d &&
		String_charCodeAt(css, i + 1) === 0x0a
		? i + 2
		: i + 1;
}

function pastWhitespace(css: string, i: number): number {
	while (isWhitespace(String_charCodeAt(css, i))) i++;

	return i;
}

/** Past the escape whose backslash is at `i`. */
function pastEscape(css: string, i: number): number {
	i++;
	if (!isHex(String_charCodeAt(css, i))) return pastCharacter(css, i);
	const most = i + 6;
	while (i < most && isHex(String_charCodeAt(css, i))) i++;

	return isWhitespace(String_charCodeAt(css, i)) ? pastCharacter(css, i) : i;
}

/** Past the character or escape at `i`. */
function pastOne(css: string, i: number): number {
	return String_charCodeAt(css, i) === BACKSLASH ? pastEscape(css, i) : i + 1;
}

/** Whether an unquoted URL goes on at `i`. */
function isUrlCharacter(css: string, i: number): boolean {
	const c = String_charCodeAt(css, i);
	if (c === BACKSLASH) return !isNewline(String_charCodeAt(css, i + 1));

	return (
		(c > 0x20 || c === 0) &&
		!isQuote(c) &&
		c !== 0x28 /* ( */ &&
		c !== 0x29 /* ) */
	);
}

/** What an escape stands for, given without its backslash. */
function decodeEscape(escaped: string): string {
	const first = String_charCodeAt(escaped, 0);
	// an escaped newline continues a string, and stands for nothing
	if (isNewline(first)) return "";
	if (!isHex(first)) return escaped;
	const point = Number_parseInt(escaped, 16);
	const isCharacter =
		point !== 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff);

	return isCharacter ? String_fromCodePoint(point) : "\ufffd";
}

function decodeEscapes(raw: string): string {
	let out = "";
	let last = 0;
	for (;;) {
		const backslash = String_indexOf(raw, "\\", last);
		if (backslash === -1) return out + String_substring(raw, last);
		out += String_substring(raw, last, backslash);
		last = pastEscape(raw, backslash);
		out += decodeEscape(String_substring(raw, backslash + 1, last));
	}
}

/**
 * What this needs of https://drafts.csswg.org/css-syntax-3/#tokenization: a
 * cursor over the text that knows what a string, a comment, an escape and a
 * `url()` are. {@link CssTokenizer.next} moves it to the next token and returns
 * that token's type.
 *
 * Every token that can't hold a URL or lead to one is `OTHER`, a bad string and
 * a bad URL among them: the browser drops what they are in. Whitespace and
 * comments are skipped.
 */
class CssTokenizer {
	/** Where the token is. */
	start = 0;
	private end = 0;
	/** What a string or a URL holds, without its quotes or its `url(` and `)`. */
	valueStart = 0;
	valueEnd = 0;
	/** The name of a function or an at-rule, in lowercase. */
	name = "";

	constructor(private readonly css: string) {}

	/** The token's value, with its escapes decoded. */
	value(): string {
		return decodeEscapes(
			String_substring(this.css, this.valueStart, this.valueEnd)
		);
	}

	next(): number {
		const css = this.css;
		let i = this.end;
		let c = String_charCodeAt(css, i);
		for (;;) {
			if (isWhitespace(c)) i++;
			else if (
				c === 0x2f /* / */ &&
				String_charCodeAt(css, i + 1) === 0x2a /* * */
			) {
				const close = String_indexOf(css, "*/", i + 2);
				i = close === -1 ? css.length : close + 2;
			} else break;
			c = String_charCodeAt(css, i);
		}
		this.start = i;
		if (i >= css.length) {
			this.end = i;

			return EOF;
		}

		if (isQuote(c)) return this.consumeString(i + 1, c);

		const isAt = c === 0x40; /* @ */
		const nameStart = isAt || c === 0x23 /* # */ ? i + 1 : i;
		this.end = this.consumeName(nameStart);
		if (this.end === nameStart) {
			this.end = i + 1;

			return c;
		}
		// `1url(` is a number with a unit, and `#url(` a hash: read as a URL, it would
		// take half of a string after it along
		const isFunction =
			nameStart === i &&
			!isDigit(c) &&
			String_charCodeAt(css, this.end) === 0x28; /* ( */
		if (!isAt && !isFunction) return OTHER;

		this.name = String_toLowerCase(
			decodeEscapes(String_substring(css, nameStart, this.end))
		);
		if (isAt) return AT_KEYWORD;
		this.end++;

		return this.name === "url" ? this.consumeUrl() : FUNCTION;
	}

	private consumeName(i: number): number {
		const css = this.css;
		while (i < css.length) {
			const c = String_charCodeAt(css, i);
			if (isNameCharacter(c)) i++;
			else if (c === BACKSLASH && !isNewline(String_charCodeAt(css, i + 1))) {
				i = pastEscape(css, i);
			} else break;
		}

		return i;
	}

	private consumeString(i: number, quote: number): number {
		this.valueStart = i;
		for (;;) {
			const c = String_charCodeAt(this.css, i);
			// one that the end of the text cuts short is a string all the same
			if (c === quote || i >= this.css.length) break;
			if (isNewline(c)) {
				this.end = i;

				return OTHER;
			}
			i = pastOne(this.css, i);
		}
		this.valueEnd = i;
		this.end = i + 1;

		return STRING;
	}

	/** From past the `url(`. */
	private consumeUrl(): number {
		const css = this.css;
		let i = pastWhitespace(css, this.end);
		if (isQuote(String_charCodeAt(css, i))) return FUNCTION;

		this.valueStart = i;
		while (isUrlCharacter(css, i)) i = pastOne(css, i);
		this.valueEnd = i;
		i = pastWhitespace(css, i);
		const isGood =
			i >= css.length || String_charCodeAt(css, i) === 0x29; /* ) */
		// a bad one goes on to its `)` all the same
		while (i < css.length && String_charCodeAt(css, i) !== 0x29 /* ) */) {
			i = pastOne(css, i);
		}
		this.end = i + 1;

		return isGood ? URL_TOKEN : OTHER;
	}
}

/** `url` with what would end the string or the `url()` that it goes into escaped. */
function escapeUrl(url: string, quote: number): string {
	let special = /[\s"'()\\]/g;
	if (quote === 0x22 /* " */) special = /["\\\n\r\f]/g;
	else if (quote === 0x27 /* ' */) special = /['\\\n\r\f]/g;

	return String_replace(url, special, (c: string) =>
		// a backslash before a newline would take it out of the string
		c < " " ? `\\${Number_toString(String_charCodeAt(c, 0), 16)} ` : `\\${c}`
	);
}

/**
 * What each kind of text becomes. None is optional: a missing one would be
 * looked up on `Object.prototype`, where a page can put its own.
 */
type CssEdits = {
	/** A URL, or a `#` reference to an element. */
	url(url: string, isImport: boolean): string;
	/** What comes before a rule's `{`, if it has an attribute selector in it. */
	selector(selector: string): string;
};

/**
 * Whether `css` may have something to edit: a URL is in one of the first three,
 * which an escape can spell too, and an attribute selector has a `[`. Most of
 * what goes through here has none, and this costs far less than tokenizing it.
 */
const mayNeedEdits = /url\(|image-set\(|@import|[\\[]/i;

export function cssMayNeedEdits(css: string): boolean {
	return RegExp_exec(mayNeedEdits, css) !== null;
}

/** `css` with `edits` made, and the rest of it exactly as it was. */
export function editCss(css: string, edits: CssEdits): string {
	css = String(css);
	if (!cssMayNeedEdits(css)) return css;

	const token = new CssTokenizer(css);
	let out = "";
	let last = 0;
	const replace = (start: number, end: number, text: string) => {
		out += String_substring(css, last, start) + text;
		last = end;
	};
	const editUrl = (isImport: boolean) => {
		const value = token.value();
		if (value === "") return;
		const url = String_trim(value);
		const edited = edits.url(url, isImport);
		if (edited === url) return;
		const { valueStart, valueEnd } = token;
		const quote = String_charCodeAt(css, valueStart - 1);
		replace(valueStart, valueEnd, escapeUrl(edited, quote));
	};

	// how many parentheses are open, and which of them is an image-set()'s, where
	// a string is a URL. 0 is none, and an image-set() in another isn't valid
	let depth = 0;
	let imageSetDepth = 0;
	// where the statement starts, or -1 before its first token
	let statement = -1;
	let maySelect = false;
	let bracket = 0;
	for (let type = token.next(); type !== EOF; type = token.next()) {
		if (statement === -1) {
			statement = token.start;
			// other at-rules have no selector to match, and `[content]` in a
			// `@supports` or a custom property may be the name of a grid line
			maySelect =
				type === AT_KEYWORD
					? token.name === "scope"
					: !String_startsWith(css, "--", statement);
		}
		switch (type) {
			case AT_KEYWORD: {
				const { name } = token;
				if (name === "import") {
					type = token.next();
					if (type === FUNCTION && token.name === "url") type = token.next();
					if (type === STRING || type === URL_TOKEN) editUrl(true);
				} else if (name === "namespace") {
					// after a prefix, maybe, comes a URL that is a name and never loaded
					type = token.next();
					if (type === OTHER) type = token.next();
					if (type === FUNCTION && token.name === "url") type = token.next();
				}
				break;
			}
			case FUNCTION:
				depth++;
				if (token.name === "image-set" || token.name === "-webkit-image-set") {
					imageSetDepth = depth;
				} else if (token.name === "url") {
					// only the string right after it: if a newline breaks that off, the
					// quote that was to close it opens another
					type = token.next();
					if (type === STRING) editUrl(false);
				}
				break;
			case LEFT_PAREN:
				depth++;
				break;
			case RIGHT_PAREN:
				if (depth === imageSetDepth) imageSetDepth = 0;
				if (depth > 0) depth--;
				break;
			case STRING:
				if (depth > 0 && depth === imageSetDepth) editUrl(false);
				break;
			case URL_TOKEN:
				editUrl(false);
		}

		if (type === LEFT_BRACKET || type === RIGHT_BRACKET) bracket = type;
		else if (
			type === LEFT_BRACE ||
			type === RIGHT_BRACE ||
			type === SEMICOLON
		) {
			// `a[href` with no `]` takes the block along, and what had a URL to
			// edit in it is no selector
			if (
				type === LEFT_BRACE &&
				maySelect &&
				bracket === RIGHT_BRACKET &&
				statement >= last
			) {
				const selector = String_substring(css, statement, token.start);
				const edited = edits.selector(selector);
				if (edited !== selector) replace(statement, token.start, edited);
			}
			statement = -1;
			bracket = 0;
		}
	}

	return out + String_substring(css, last);
}
