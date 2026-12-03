import type { Language } from '../types';
import { TH_COPY } from './th';
import type { UiCopy } from './types';

export type { UiCopy };

export const DEFAULT_LOCALE_DICT = TH_COPY;

export async function loadLocaleDict(lang: Language): Promise<UiCopy> {
  if (lang === 'th') return TH_COPY;
  const mod = await import('./en');
  return mod.EN_COPY;
}
