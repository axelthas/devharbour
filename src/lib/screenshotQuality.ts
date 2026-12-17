/** Capture presets shared by the operator viewer and screenshot endpoints. */
export const SCREENSHOT_QUALITIES = ['compact', 'balanced', 'native'] as const;
export type ScreenshotQuality = (typeof SCREENSHOT_QUALITIES)[number];

/** Accept only supported preset names. */
export function isScreenshotQuality(value: unknown): value is ScreenshotQuality {
	return SCREENSHOT_QUALITIES.some((quality) => value === quality);
}
