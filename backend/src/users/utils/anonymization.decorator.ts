export const ANONYMIZE_METADATA_KEY = Symbol('ANONYMIZE_FIELDS');

type AnonymizePlaceholder<T = any, IdType = string> =
  | T
  | ((userId: IdType) => T);

type AnonymizeMap = Record<string, AnonymizePlaceholder>;

export function Anonymize<T = any>(
  placeholder: AnonymizePlaceholder<T>,
): PropertyDecorator {
  return (target: object, propertyKey: string | symbol) => {
    const existingFields: AnonymizeMap = Reflect.getOwnMetadata(ANONYMIZE_METADATA_KEY, target) ?? {}
    Reflect.defineMetadata(
      ANONYMIZE_METADATA_KEY,
      {
        ...existingFields,
        [propertyKey]: placeholder,
      },
      target,
    );
  };
}