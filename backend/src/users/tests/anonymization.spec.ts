import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { isEmail, validate } from 'class-validator';
import { UsersCreationDto } from '../dto/users.dto';
import { Anonymize, buildAnonymizedData } from '../utils/anonymization.utils';
import { PSEUDO_MAX_LEN } from '@transcendence/shared';

// Tests "boîte noire" écrits à partir du ticket RGPD, pas du code :
// - @Anonymize(placeholder) marque un champ, placeholder = valeur ou (userId) => valeur
// - buildAnonymizedData(dto, userId) renvoie l'objet `data` d'un prisma.user.update
// - champs anonymisés : firstName, lastName, email, birthDate, phone, pseudo
//   (pour un compte 42, le pseudo est le login 42 : il identifie la personne)
// - email et pseudo uniques par user, aucune donnée réelle ne doit fuiter

const USER_A = '6f1c2b1e-0000-4000-8000-00000000000a';
const USER_B = '6f1c2b1e-0000-4000-8000-00000000000b';

const PII_FIELDS = [
  'firstName',
  'lastName',
  'email',
  'birthDate',
  'phone',
  'pseudo',
];

const realUser = () =>
  plainToInstance(UsersCreationDto, {
    firstName: 'Alice',
    lastName: 'Martin',
    pseudo: 'alice',
    email: 'alice.martin@gmail.com',
    password: 'Sup3r$ecretPassw0rd',
    birthDate: '1990-05-17',
    phone: '+41791234567',
  });

describe('buildAnonymizedData sur UsersCreationDto', () => {
  it('anonymise exactement les 6 champs personnels', () => {
    const data = buildAnonymizedData(UsersCreationDto, USER_A);
    expect(Object.keys(data).sort()).toEqual([...PII_FIELDS].sort());
  });

  it("ne touche pas au mot de passe ni à l'id", () => {
    const data = buildAnonymizedData(UsersCreationDto, USER_A);
    expect(data).not.toHaveProperty('password');
    expect(data).not.toHaveProperty('passwordHash');
    expect(data).not.toHaveProperty('id');
  });

  it('ne renvoie aucune valeur réelle quand on lui passe une instance remplie', () => {
    const user = realUser();
    const data = buildAnonymizedData(user, USER_A);
    const values = Object.values(data).map((v) =>
      v instanceof Date ? v.toISOString() : String(v),
    );
    const serialized = JSON.stringify(values).toLowerCase();

    expect(serialized).not.toContain('alice');
    expect(serialized).not.toContain('martin');
    expect(serialized).not.toContain('gmail');
    expect(serialized).not.toContain('1990-05-17');
    expect(serialized).not.toContain('791234567');
  });

  it('donne le même résultat avec la classe ou avec une instance remplie', () => {
    const fromClass = buildAnonymizedData(UsersCreationDto, USER_A);
    const fromInstance = buildAnonymizedData(realUser(), USER_A);
    expect(fromInstance).toEqual(fromClass);
  });

  it("ne modifie pas l'instance passée en entrée", () => {
    const user = realUser();
    const before = { ...user };
    buildAnonymizedData(user, USER_A);
    expect({ ...user }).toEqual(before);
  });

  describe('email', () => {
    it('est une adresse email valide', () => {
      const { email } = buildAnonymizedData(UsersCreationDto, USER_A);
      expect(typeof email).toBe('string');
      expect(isEmail(email as string)).toBe(true);
    });

    it('tient dans la limite de 254 caractères', () => {
      const { email } = buildAnonymizedData(UsersCreationDto, USER_A);
      expect((email as string).length).toBeLessThanOrEqual(254);
    });

    it('est différent pour deux users (colonne @unique)', () => {
      const a = buildAnonymizedData(UsersCreationDto, USER_A).email;
      const b = buildAnonymizedData(UsersCreationDto, USER_B).email;
      expect(a).not.toEqual(b);
    });

    it('est stable pour un même user (supprimer deux fois ne crée pas de conflit)', () => {
      const first = buildAnonymizedData(UsersCreationDto, USER_A).email;
      const second = buildAnonymizedData(UsersCreationDto, USER_A).email;
      expect(second).toEqual(first);
    });

    it("n'utilise pas un domaine qui peut recevoir de vrais mails", () => {
      const { email } = buildAnonymizedData(UsersCreationDto, USER_A);
      const domain = (email as string).split('@')[1];
      expect(domain).toMatch(
        /\.(invalid|local|test|example)$|^example\.(com|org|net)$/,
      );
    });
  });

  describe('pseudo', () => {
    it('est différent pour deux users (colonne @unique)', () => {
      const a = buildAnonymizedData(UsersCreationDto, USER_A).pseudo;
      const b = buildAnonymizedData(UsersCreationDto, USER_B).pseudo;
      expect(typeof a).toBe('string');
      expect(a).not.toEqual(b);
    });

    it('est stable pour un même user', () => {
      const first = buildAnonymizedData(UsersCreationDto, USER_A).pseudo;
      const second = buildAnonymizedData(UsersCreationDto, USER_A).pseudo;
      expect(second).toEqual(first);
    });

    it("ne contient rien du pseudo d'origine", () => {
      const { pseudo } = buildAnonymizedData(realUser(), USER_A);
      expect(String(pseudo)).not.toContain('alice');
    });

    it("ne peut pas être pris par une inscription (plus long que la limite d'un pseudo)", () => {
      const { pseudo } = buildAnonymizedData(UsersCreationDto, USER_A);
      expect(String(pseudo).length).toBeGreaterThan(PSEUDO_MAX_LEN);
    });
  });

  describe('autres champs', () => {
    it('firstName et lastName restent des chaînes non vides (colonnes NOT NULL)', () => {
      const { firstName, lastName } = buildAnonymizedData(
        UsersCreationDto,
        USER_A,
      );
      for (const v of [firstName, lastName]) {
        expect(typeof v).toBe('string');
        expect((v as string).trim().length).toBeGreaterThan(0);
        expect((v as string).length).toBeLessThanOrEqual(50);
      }
    });

    it('birthDate est une Date valide (colonne DateTime NOT NULL)', () => {
      const { birthDate } = buildAnonymizedData(UsersCreationDto, USER_A);
      expect(birthDate).toBeInstanceOf(Date);
      expect(Number.isNaN((birthDate as Date).getTime())).toBe(false);
    });

    it('birthDate renvoyée ne peut pas être modifiée pour les appels suivants', () => {
      const first = buildAnonymizedData(UsersCreationDto, USER_A)
        .birthDate as Date;
      const original = first.getTime();
      first.setFullYear(2000);
      const second = buildAnonymizedData(UsersCreationDto, USER_B)
        .birthDate as Date;
      expect(second.getTime()).toBe(original);
    });

    it('phone est null (on ne garde aucun numéro)', () => {
      const { phone } = buildAnonymizedData(UsersCreationDto, USER_A);
      expect(phone).toBeNull();
    });
  });

  it('refuse un userId vide (sinon tous les emails anonymisés seraient identiques)', () => {
    expect(() => buildAnonymizedData(UsersCreationDto, '')).toThrow();
  });
});

describe('@Anonymize sur une classe de test', () => {
  it('ne renvoie que les champs décorés', () => {
    class Sample {
      @Anonymize('X') a!: string;
      b!: string;
    }
    expect(buildAnonymizedData(Sample, USER_A)).toEqual({ a: 'X' });
  });

  it('renvoie une valeur fixe telle quelle', () => {
    const date = new Date('2000-01-01T00:00:00.000Z');
    class Sample {
      @Anonymize('fixed') s!: string;
      @Anonymize(null) n!: string | null;
      @Anonymize(date) d!: Date;
    }
    const data = buildAnonymizedData(Sample, USER_A);
    expect(data.s).toBe('fixed');
    expect(data.n).toBeNull();
    expect(data.d).toEqual(date);
  });

  it('appelle le placeholder fonction avec le userId, à chaque appel', () => {
    const fn = jest.fn((id: string) => `v-${id}`);
    class Sample {
      @Anonymize(fn) f!: string;
    }
    expect(buildAnonymizedData(Sample, USER_A)).toEqual({ f: `v-${USER_A}` });
    expect(buildAnonymizedData(Sample, USER_B)).toEqual({ f: `v-${USER_B}` });
    expect(fn).toHaveBeenCalledWith(USER_A);
    expect(fn).toHaveBeenCalledWith(USER_B);
  });

  it("lance une erreur si aucun champ n'est décoré", () => {
    class Empty {
      a!: string;
    }
    expect(() => buildAnonymizedData(Empty, USER_A)).toThrow();
  });

  it('deux classes décorées ne partagent pas leurs champs', () => {
    class One {
      @Anonymize('1') a!: string;
    }
    class Two {
      @Anonymize('2') b!: string;
    }
    expect(buildAnonymizedData(One, USER_A)).toEqual({ a: '1' });
    expect(buildAnonymizedData(Two, USER_A)).toEqual({ b: '2' });
  });

  it('une sous-classe garde les champs du parent et ajoute les siens', () => {
    class Parent {
      @Anonymize('p') p!: string;
    }
    class Child extends Parent {
      @Anonymize('c') c!: string;
    }
    expect(buildAnonymizedData(Child, USER_A)).toEqual({ p: 'p', c: 'c' });
  });

  it("une sous-classe n'ajoute pas ses champs au parent", () => {
    class Parent {
      @Anonymize('p') p!: string;
    }
    class Child extends Parent {
      @Anonymize('c') c!: string;
    }
    void Child;
    expect(buildAnonymizedData(Parent, USER_A)).toEqual({ p: 'p' });
  });
});

describe('@Anonymize ne change pas la validation du DTO', () => {
  it('un user valide passe toujours la validation', async () => {
    expect(await validate(realUser())).toHaveLength(0);
  });

  it('un user invalide est toujours rejeté', async () => {
    const bad = plainToInstance(UsersCreationDto, {
      firstName: '',
      lastName: 'Martin',
      pseudo: 'alice',
      email: 'not-an-email',
      password: 'weak',
      birthDate: '2020-01-01',
    });
    const fields = (await validate(bad)).map((e) => e.property);
    expect(fields).toEqual(
      expect.arrayContaining(['firstName', 'email', 'password', 'birthDate']),
    );
  });
});
