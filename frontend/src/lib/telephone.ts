export function telephoneValide(texte: string): boolean {
  if (!/^\+?[\d ]+$/.test(texte)) {
    return false;
  }
  const digits = texte.replace(/\s+/g, '').replace(/^\+/, '');
  return digits.length >= 9 && digits.length <= 15;
}
