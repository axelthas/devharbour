/** Validate a Git commit message without passing arbitrary options to Git. */
export function artifactCommitMessage(value: unknown, fallback: string) {
	if (value === undefined) return fallback;
	if (
		typeof value !== 'string' ||
		!value.trim() ||
		value.length > 4096 ||
		Array.from(value).some((char) => {
			const code = char.charCodeAt(0);
			return (code < 32 && code !== 9 && code !== 10) || code === 127;
		})
	) {
		throw new Error(
			'Provide a commit message of 1 to 4096 characters. A subject and optional body are supported.'
		);
	}
	return value.trim();
}
