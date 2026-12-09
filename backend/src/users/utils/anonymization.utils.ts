import { empty } from '@prisma/client/runtime/client';
import 'reflect-metadata';

export type AnonymizePrimitive = string | Date | null;
export type AnonymizePlaceholder =
  | AnonymizePrimitive
  | ((userId: string) => AnonymizePrimitive);

export type AnonymizeMap = Record<string, AnonymizePlaceholder>;

export const ANONYMIZE_MAP_KEY = Symbol('anonymize:map');

export function Anonymize(placeholder: AnonymizePlaceholder): PropertyDecorator {
  return (target, propertyKey) => {
    const key = String(propertyKey);
    const ctor = target.constructor;

    const existingMap =
      (Reflect.getMetadata(ANONYMIZE_MAP_KEY, ctor) as AnonymizeMap | undefined) ??
      {};

    Reflect.defineMetadata(
      ANONYMIZE_MAP_KEY,
      { ...existingMap, [key]: placeholder },
      ctor
    );
  };
}

export function buildAnonymizedData<T extends object>(
  dto: T,
  userId: string,
): Record<string, AnonymizePrimitive> {
  if (!userId)
    throw new Error('Anonymization needs a userId.');
  const ctor =
    typeof dto === 'function' ? dto : Object.getPrototypeOf(dto)?.constructor;

  const map = ctor
    ? ((Reflect.getMetadata(ANONYMIZE_MAP_KEY, ctor) as
        | AnonymizeMap
        | undefined) ?? {})
    : {};

  const data: Record<string, AnonymizePrimitive> = {};

  for (const [field, placeholder] of Object.entries(map)) {
    data[field] =
      typeof placeholder === 'function' ? placeholder(userId) : placeholder;
  }

  if (Object.keys(data).length === 0) {
    throw new Error(
      `No @Anonymize fields found on ${ctor?.name ?? 'target'}. Aborting anonymization.`
    );
  }

  return data;
}