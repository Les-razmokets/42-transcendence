export const LANGUAGES = ['fr', 'en', 'de'] as const;

export const DEFAULT_LANGUAGE = 'en';

export type Language = (typeof LANGUAGES)[number];