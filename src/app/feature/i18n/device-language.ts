/**
 * The language to start in when the visitor has not picked one: Ukrainian on a Ukrainian device, English on any other,
 * and Ukrainian when the device does not say.
 */
export function deviceLanguage(): 'ua' | 'en' {
	const locale =
		typeof navigator === 'undefined' ? '' : navigator.languages?.[0] || navigator.language || '';
	return !locale || /^uk\b/i.test(locale) ? 'ua' : 'en';
}
