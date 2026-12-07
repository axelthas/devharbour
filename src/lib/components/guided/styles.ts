/** Shared Tailwind classes of the guided bootstrap dialogs (Nord, light and dark). */
const button =
	'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50';

export const ui = {
	primary: `${button} bg-[#88c0d0] text-[#2e3440] hover:bg-[#81a1c1]`,
	secondary: `${button} border border-[#d8dee9] bg-[#e5e9f0] text-[#5e81ac] hover:bg-[#d8dee9] dark:border-[#4c566a] dark:bg-[#434c5e] dark:text-[#88c0d0] dark:hover:bg-[#4c566a]`,
	ghost: `${button} text-[#4c566a] hover:bg-[#e5e9f0] dark:text-[#d8dee9] dark:hover:bg-[#434c5e]`,
	danger: `${button} border border-[#bf616a]/40 bg-[#bf616a]/15 text-[#bf616a] hover:bg-[#bf616a]/25`,
	text: 'text-[#2e3440] dark:text-[#eceff4]',
	dim: 'text-[#4c566a] dark:text-[#d8dee9]/60',
	box: 'rounded-lg border border-[#d8dee9] bg-white dark:border-[#4c566a] dark:bg-[#3b4252]',
	boxHead:
		'flex items-center gap-2 border-b border-[#d8dee9] px-3 py-2 text-[11px] font-semibold tracking-wide text-[#4c566a] uppercase dark:border-[#4c566a] dark:text-[#d8dee9]/70',
	label: 'mb-1 block text-xs font-semibold text-[#4c566a] dark:text-[#d8dee9]/80',
	control:
		'flex w-full items-center gap-2 rounded-lg border border-[#d8dee9] bg-white px-3 py-2 text-xs text-[#2e3440] focus-within:border-[#88c0d0] dark:border-[#4c566a] dark:bg-[#2e3440] dark:text-[#eceff4] dark:focus-within:border-[#88c0d0]',
	/** A text input inside a control. Resets the border, padding and size of the forms plugin. */
	input:
		'min-w-0 flex-1 border-0 bg-transparent p-0 text-xs text-[#2e3440] placeholder:text-[#4c566a]/60 focus:ring-0 focus:outline-none dark:text-[#eceff4] dark:placeholder:text-[#d8dee9]/40',
	checkbox:
		'h-3.5 w-3.5 shrink-0 rounded border-[#9aa5b8] bg-white text-[#5e81ac] checked:border-transparent checked:bg-current dark:bg-[#2e3440] dark:checked:bg-current focus:ring-1 focus:ring-[#88c0d0] focus:ring-offset-0 dark:border-[#616e88] dark:text-[#81a1c1]',
	code: 'rounded bg-[#e5e9f0] px-1 font-mono text-[11px] dark:bg-[#434c5e]',
	chip: 'rounded px-1.5 py-0.5 text-[10px] font-semibold'
} as const;

/** Tints for status chips and banners. */
export const tone = {
	info: 'border-[#88c0d0]/40 bg-[#88c0d0]/10 text-[#5e81ac] dark:text-[#88c0d0]',
	warn: 'border-[#ebcb8b]/50 bg-[#ebcb8b]/15 text-[#a07e2c] dark:text-[#ebcb8b]',
	bad: 'border-[#bf616a]/40 bg-[#bf616a]/10 text-[#bf616a]',
	ok: 'border-[#a3be8c]/40 bg-[#a3be8c]/15 text-[#4f7a35] dark:text-[#a3be8c]'
} as const;

export type Tone = keyof typeof tone;
