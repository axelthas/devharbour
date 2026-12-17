/** Shared Tailwind classes for the Artifacts screens, in the Nord palette used by the shell. */

/** A secondary action button. */
export const btn =
	'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-[#d8dee9] bg-white px-3 text-sm font-medium transition hover:bg-[#e5e9f0] active:scale-[.98] disabled:pointer-events-none disabled:opacity-50 dark:border-[#4c566a] dark:bg-[#3b4252] dark:hover:bg-[#434c5e]';

/** The one primary action in a toolbar or dialog. */
export const primary =
	'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-[#5e81ac] px-3 text-sm font-medium text-white shadow-sm transition hover:bg-[#4c6f99] active:scale-[.98] disabled:pointer-events-none disabled:opacity-50';

/** A square icon-only toolbar button. Pair it with aria-label and title. */
export const iconBtn =
	'inline-grid size-8 shrink-0 place-items-center rounded-md transition hover:bg-[#d8dee9] active:scale-95 aria-pressed:bg-[#d8dee9] disabled:opacity-50 dark:hover:bg-[#434c5e] dark:aria-pressed:bg-[#434c5e]';

/** A compact text field or select. */
export const input =
	'h-8 w-full min-w-0 rounded-md border border-[#d8dee9] bg-white px-2.5 text-sm outline-none focus:border-[#5e81ac] focus:ring-2 focus:ring-[#5e81ac]/25 dark:border-[#4c566a] dark:bg-[#2e3440]';

/** A segmented control container. */
export const segments = 'inline-flex shrink-0 rounded-md bg-[#e5e9f0] p-0.5 dark:bg-[#3b4252]';

/** One segment. Mark the selected one with aria-current="page" or aria-pressed="true". */
export const segment =
	'rounded px-2.5 py-1 text-xs font-medium opacity-70 transition hover:opacity-100 aria-[current=page]:bg-white aria-[current=page]:opacity-100 aria-[current=page]:shadow-sm aria-pressed:bg-white aria-pressed:opacity-100 aria-pressed:shadow-sm dark:aria-[current=page]:bg-[#4c566a] dark:aria-pressed:bg-[#4c566a]';

/** A small field label above an input. */
export const label = 'grid gap-1 text-xs font-medium';
