declare const __M3_DEFAULT_BUNDLER__: string | undefined;

/** Build-time default bundler URL (empty in the store build; set for local M3 E2E builds). */
export const M3_DEFAULT_BUNDLER: string = typeof __M3_DEFAULT_BUNDLER__ === 'string' ? __M3_DEFAULT_BUNDLER__ : '';
