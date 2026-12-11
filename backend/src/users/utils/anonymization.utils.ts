// Polyfill for the Reflect metadata API (Reflect.defineMetadata / getMetadata).
// TypeScript decorators use it to attach data to a class without changing the class itself.
import 'reflect-metadata';

// What a field can be replaced with. Date for birthDate, null to empty an optional column (phone).
export type AnonymizePrimitive = string | Date | null;
// A placeholder is either a fixed value, or a function that builds the value from the user id.
// The function form is needed when the value must be unique (email has a unique constraint),
// or must be a fresh object on each call (a Date shared between users could be mutated by one of them).
export type AnonymizePlaceholder =
  | AnonymizePrimitive
  | ((userId: string) => AnonymizePrimitive);

// One entry per decorated field: { firstName: 'Deleted', email: (id) => ..., ... }.
export type AnonymizeMap = Record<string, AnonymizePlaceholder>;

// Key under which the map is stored. A Symbol cannot collide with metadata
// written by other libraries (class-validator, class-transformer...).
export const ANONYMIZE_MAP_KEY = Symbol('anonymize:map');

// Usage, on a DTO field: @Anonymize('Deleted') firstName: string;
// It only RECORDS the placeholder; nothing is anonymized here.
// Fields without the decorator (pseudo, password...) are never touched by buildAnonymizedData.
export function Anonymize(placeholder: AnonymizePlaceholder): PropertyDecorator {
  // A property decorator runs once, when the class is defined (at import time), not per instance.
  // target = the class PROTOTYPE, propertyKey = the field name.
  return (target, propertyKey) => {
    // propertyKey can be a symbol; Prisma field names are strings.
    const key = String(propertyKey);
    // Store on the class itself (prototype.constructor), so it can be read back
    // from the class (UsersCreationDto) or from any instance of it.
    const ctor = target.constructor;

    // Each decorated field runs this once: read what the previous fields stored...
    const existingMap =
      (Reflect.getMetadata(ANONYMIZE_MAP_KEY, ctor) as AnonymizeMap | undefined) ??
      {};

    // ...and write back a NEW object with this field added (no mutation of the old map,
    // which could be shared with a parent class through metadata inheritance).
    Reflect.defineMetadata(
      ANONYMIZE_MAP_KEY,
      { ...existingMap, [key]: placeholder },
      ctor
    );
  };
}

// Turns the map stored by @Anonymize into a Prisma `data` object for user.update:
// buildAnonymizedData(UsersCreationDto, id) -> { firstName: 'Deleted', email: 'deleted-<id>@example.invalid', ... }
// Accepts the class itself or an instance of it.
export function buildAnonymizedData<T extends object>(
  dto: T,
  userId: string,
): Record<string, AnonymizePrimitive> {
  // Without an id, function placeholders would all produce the same email -> unique constraint error,
  // or worse, a value that does not point to the right user. Fail early.
  if (!userId)
    throw new Error('Anonymization needs a userId.');
  // A class is a function in JS: use it directly. An instance: go up to its class via its prototype.
  // `?.` handles Object.create(null), which has no prototype.
  const ctor =
    typeof dto === 'function' ? dto : Object.getPrototypeOf(dto)?.constructor;

  // Read the map written by the decorators. getMetadata also looks up the parent classes,
  // so a DTO that extends UsersCreationDto inherits its anonymized fields.
  const map = ctor
    ? ((Reflect.getMetadata(ANONYMIZE_MAP_KEY, ctor) as
        | AnonymizeMap
        | undefined) ?? {})
    : {};

  const data: Record<string, AnonymizePrimitive> = {};

  // Resolve each placeholder: call the function forms with the user id, copy the fixed values.
  for (const [field, placeholder] of Object.entries(map)) {
    data[field] =
      typeof placeholder === 'function' ? placeholder(userId) : placeholder;
  }

  // An empty object would make the "anonymization" a silent no-op: the user would be marked
  // deleted while keeping all their personal data. Wrong class passed, or decorators removed
  // by mistake: throw so the transaction rolls back instead.
  if (Object.keys(data).length === 0) {
    throw new Error(
      `No @Anonymize fields found on ${ctor?.name ?? 'target'}. Aborting anonymization.`
    );
  }

  return data;
}
