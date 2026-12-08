import 'reflect-metadata';

export const ANONYMIZE_KEY = Symbol('anonymize:placeholder');

export function Anonymize(placeholder: string): PropertyDecorator {
  return (target, propertyKey) => {
    Reflect.defineMetadata(ANONYMIZE_KEY, placeholder, target, propertyKey);
  };
}