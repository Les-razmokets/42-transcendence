import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import {
  DEFAULT_LANGUAGE,
  type Language,
  LANGUAGES,
} from '@transcendence/shared';

const isLanguage = (value: string): value is Language =>
  (LANGUAGES as readonly string[]).includes(value);

export const requestLanguageFactory = (
  _data: unknown,
  ctx: ExecutionContext,
): Language => {
  const req = ctx.switchToHttp().getRequest<{
    headers: Record<string, string | string[] | undefined>;
  }>();
  const header = req.headers['accept-language'];
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (!raw) return DEFAULT_LANGUAGE;

  const lang = raw
    .split(',')
    .map((part) => part.split(';')[0].split('-')[0].trim().toLowerCase())
    .find(isLanguage);

  return lang ?? DEFAULT_LANGUAGE;
};

export const RequestLanguage = createParamDecorator(requestLanguageFactory);
