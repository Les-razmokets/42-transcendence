//meme limite que le back

export const NOM_MAX_LEN = 50;
const DATE_MIN = '1900-01-01';
const REGEX_EMAIL = /^[^\s@.]+(\.[^\s@.]+)*@([\p{L}\p{N}]([\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,}$/u;

//check mail
export function isEmail(email: string) {
    return REGEX_EMAIL.test(email.trim());
}

//check date
export function isValideDate(date: string) {
    return date >= DATE_MIN;
}


//check majeur
export function estMajeur(date: string) {
    const limite = new Date();
    limite.setFullYear(limite.getFullYear() - 18);
    return date <= limite.toISOString().slice(0, 10);
}
