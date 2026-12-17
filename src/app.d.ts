// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		interface PageState {
			/** Open Brimi session in the mobile tab. */
			brimiSession?: string;
		}
		// interface Platform {}
	}
}

export {};
