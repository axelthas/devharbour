/** Content Security Policy for artifacts: inline code and data URLs only, no network. */
export const ARTIFACT_CSP =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";

/** Put the CSP meta tag first in the head so that it applies before any artifact code. */
export function withArtifactCsp(html: string): string {
	const meta = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`;
	// Parse the policy before any untrusted markup, even if the artifact has a fake head.
	return `<!doctype html><head>${meta}</head>${html.replace(/^\s*<!doctype html\s*>/i, '')}`;
}
