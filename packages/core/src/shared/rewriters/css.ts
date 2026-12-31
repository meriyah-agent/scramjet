import {
	URLMeta,
	fallbackEncoding,
	isFragmentOnly,
	rewriteUrl,
	unrewriteUrl,
} from "@rewriters/url";
import { ScramjetContext } from "@/shared";
import { editCss } from "@/shared/editCss";
import {
	rewriteAttributeSelectors,
	unrewriteAttributeSelectors,
} from "@/shared/selectors";

// https://drafts.csswg.org/css-values-4/#local-urls - a URL whose first
// character is `#` is a reference to an element in the document that uses the
// style (an SVG gradient, clip path, mask, filter or marker). It is never
// resolved against a base, so a rewritten one is an external resource that
// never renders. Both directions leave it as it is.

export function rewriteCss(
	css: string,
	context: ScramjetContext,
	meta: URLMeta
) {
	return editCss(css, {
		url(url, isImport) {
			if (isFragmentOnly(url)) return url;
			// a stylesheet it imports falls back to this one's encoding
			const encoding = isImport ? fallbackEncoding(null, meta) : undefined;

			return rewriteUrl(url, context, meta, { encoding });
		},
		selector: (selector) =>
			rewriteAttributeSelectors(selector, true) ?? selector,
	});
}

export function unrewriteCss(css: string, context: ScramjetContext) {
	return editCss(css, {
		url: (url) => (isFragmentOnly(url) ? url : unrewriteUrl(url, context)),
		selector: unrewriteAttributeSelectors,
	});
}
