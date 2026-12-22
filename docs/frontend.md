# Frontend — architecture et conventions

Ce document décrit **comment le frontend est organisé et pourquoi** : l'arborescence de `frontend/src`, le design system, les règles d'import, les conventions de code et de test. Rédigé avec l'aide d'une IA (Claude).

> [!NOTE]
> Pour **installer et lancer** le projet (nvm, `npm ci`, commandes), voir [`frontend/README.md`](../frontend/README.md).
> Pour **Docker**, voir [`docs/frontend-docker.md`](frontend-docker.md). Ce document-ci ne répète pas ces sujets.

## Sommaire

1. [Vue d'ensemble](#1-vue-densemble)
2. [Stack technique](#2-stack-technique)
3. [Arborescence](#3-arborescence)
4. [Les couches et le sens des imports](#4-les-couches-et-le-sens-des-imports)
5. [Le design system](#5-le-design-system)
6. [Anatomie d'un composant](#6-anatomie-dun-composant)
7. [Tests](#7-tests)
8. [Storybook](#8-storybook)
9. [Conventions de code](#9-conventions-de-code)
10. [Ajouter un composant pas à pas](#10-ajouter-un-composant-pas-à-pas)
11. [État actuel et reste à faire](#11-état-actuel-et-reste-à-faire)

---

## 1. Vue d'ensemble

Le frontend est une **application React monopage (SPA)** servie par Vite. Le navigateur charge une seule page HTML (`index.html`) et React construit toute l'interface en JavaScript. Le frontend ne contient aucune donnée métier : il **affiche** et **appelle l'API** du backend NestJS.

```mermaid
flowchart LR
    U([Navigateur]) -->|charge l'app| F[Frontend<br/>React + Vite<br/>:5173]
    U -->|HTTP / JSON| B[Backend<br/>NestJS<br/>:3000]
    U -->|WebSocket| B
    B --> DB[(PostgreSQL)]
```

Point important : c'est **le navigateur** qui appelle le backend, pas le conteneur frontend. Le conteneur ne fait que servir les fichiers de l'application.

---

## 2. Stack technique

| Outil | Rôle | Où on le voit |
|---|---|---|
| **React 19** + **TypeScript** | L'interface et son typage | Tous les `.tsx` |
| **Vite 8** | Serveur de dev (hot-reload) et build | `vite.config.ts` |
| **CSS Modules** | Styles isolés par composant | Fichiers `*.module.css` |
| **React Router** | Pages et URL | À venir dans `features/` |
| **i18next** + **react-i18next** + **i18next-browser-languagedetector** | Traductions FR / EN / DE, détection de la langue | `lib/i18n.ts`, `locales/*.json` |
| **Three.js** + **React Three Fiber** + **Drei** | Table de poker en 3D | `src/three/` |
| **GSAP** | Animations de caméra | `src/three/` |
| **qrcode.react** | QR code de réservation | Primitive `QrCode` |
| **@fontsource** | Polices Monoton et Space Grotesk, hébergées localement | Import dans le point d'entrée |
| **Vitest** + **Testing Library** | Tests unitaires de composants | Fichiers `*.test.tsx` |
| **Storybook 10** | Catalogue visuel des composants, avec contrôle d'accessibilité | Fichiers `*.stories.tsx` |
| **Oxlint** | Linter | `.oxlintrc.json` |
| **Prettier** | Formatage | `.prettierrc` |

---

## 3. Arborescence

```text
frontend/
├── .storybook/
│   ├── main.ts              # où trouver les stories, addons
│   └── preview.tsx          # charge polices + tokens.css dans chaque story
├── public/                  # fichiers servis tels quels, sans passer par Vite
│   ├── images/
│   └── models/              # modèles 3D .glb
├── src/
│   ├── main.tsx             # point d'entrée : monte <App /> dans #root
│   ├── App.tsx              # composant racine (routes à venir)
│   ├── design-system/       # 🎨 l'interface réutilisable, sans métier
│   │   ├── tokens/
│   │   │   └── tokens.css   # couleurs, espacements, typo… (source : Figma)
│   │   ├── icones/          # composant <Icone> + tracés SVG
│   │   ├── primitives/      # briques de base : Bouton, Filtre, Onglet…
│   │   └── composites/      # assemblages de primitives : CarteTable, EnTete…
│   ├── features/            # 🧭 les écrans, un dossier par domaine
│   │   ├── auth/            # connexion, inscription
│   │   ├── account/         # profil, réglages, mes réservations
│   │   ├── lobby/           # choix du casino et de la table
│   │   └── table/           # table 3D, choix de la place, buy-in, paiement
│   ├── lib/                 # 🔧 outils techniques partagés, sans JSX
│   └── three/               # 🎲 scène 3D (Three.js / R3F)
├── index.html
├── vite.config.ts           # Vite + config des deux projets de test
├── tsconfig*.json
├── vitest.setup.ts          # setup des tests unitaires
├── .oxlintrc.json
├── .prettierrc
└── .nvmrc                   # Node 24
```

### Rôle de chaque dossier de `src/`

| Dossier | Contient | Connaît le métier ? | Exemple |
|---|---|---|---|
| `design-system/` | Composants visuels génériques | ❌ Non | `<Bouton variante="accent">` |
| `features/` | Écrans, logique et appels d'un domaine | ✅ Oui | Le formulaire de connexion |
| `lib/` | Fonctions techniques partagées, **sans JSX** | ❌ Non | Client API, `formaterPrix()` |
| `three/` | Tout le code 3D | Un peu (la table) | Scène, caméra, chargement `.glb` |

### Que mettre dans `lib/` ?

`lib/` contient le code **utilisé par plusieurs features** qui n'est **pas un composant**. Contenu prévu :

- **Client API** : un wrapper autour de `fetch` qui connaît l'URL du backend, ajoute le token et convertit les erreurs HTTP.
- **Client WebSocket** : connexion temps réel (lobby, table, réservations).
- **i18n** : initialisation d'i18next (`lib/i18n.ts`). Voir § 9.1.
- **Formateurs** : prix, dates, durées.
- **Validateurs** : e-mail, mot de passe.

```mermaid
flowchart TD
    Q1{Contient du JSX<br/>ou un composant ?}
    Q1 -->|Oui| Q2{Connaît le métier ?<br/>réservation, casino…}
    Q2 -->|Non| DS[design-system/]
    Q2 -->|Oui| FE[features/&lt;domaine&gt;/]
    Q1 -->|Non| Q3{Utilisé par<br/>plusieurs features ?}
    Q3 -->|Oui| LIB[lib/]
    Q3 -->|Non| FE2[reste dans la feature]
```

> [!TIP]
> Ne mets pas une fonction dans `lib/` « au cas où ». Elle naît dans la feature qui en a besoin, et elle ne monte dans `lib/` que le jour où une **deuxième** feature en a besoin.

---

## 4. Les couches et le sens des imports

Les dossiers forment des **couches**. Une couche peut importer celles du dessous, **jamais celles du dessus**.

```mermaid
flowchart TD
    APP["App.tsx / routes"] --> FEAT["features/*"]
    FEAT --> COMP["design-system/composites"]
    FEAT --> THREE["three/"]
    FEAT --> LIB["lib/"]
    COMP --> PRIM["design-system/primitives"]
    PRIM --> ICO["design-system/icones"]
    PRIM --> TOK["design-system/tokens"]
    COMP --> TOK
    THREE --> TOK

    classDef ds fill:#284074,color:#fceea6,stroke:#fceea6
    classDef feat fill:#a81f22,color:#fceea6,stroke:#fceea6
    class COMP,PRIM,ICO,TOK ds
    class FEAT,APP feat
```

**Règles :**

- ✅ Une feature importe des composites, des primitives et `lib/`.
- ✅ Un composite importe des primitives.
- ❌ Une primitive n'importe **jamais** un composite ni une feature.
- ❌ Le design system n'importe **jamais** `features/` ni `lib/` : il doit rester utilisable sans le métier.
- ❌ Une feature n'importe pas une autre feature. Si deux features partagent quelque chose, ce quelque chose monte dans `lib/` ou dans le design system.

**Pourquoi ?** Si `Bouton` importait du code de `table`, toucher à la réservation pourrait casser tous les boutons de l'app. Les dépendances à sens unique empêchent ces effets de bord.

---

## 5. Le design system

### 5.1 Les tokens

Les tokens sont des **variables CSS** déclarées dans [`src/design-system/tokens/tokens.css`](../frontend/src/design-system/tokens/tokens.css). Ils viennent des variables du fichier Figma **« Floor »**, thème « Bandes rétro ».

> [!IMPORTANT]
> Les couleurs, la typographie et les espacements viennent de Figma. Le design est maintenant figé : `tokens.css` est la référence. Les jetons de mise en page (`--conteneur-*`) ont été ajoutés directement dans le code pour le responsive.

Les tokens sont rangés en **deux niveaux** :

```mermaid
flowchart LR
    subgraph P["Primitives — la palette brute"]
        b5["--bleu-500<br/>#284074"]
        c5["--creme-500<br/>#fceea6"]
        r7["--rouge-700<br/>#a81f22"]
    end
    subgraph S["Sémantiques — le rôle"]
        fp["--fond-page"]
        tp["--texte-principal"]
        ap["--action-principal"]
        ad["--accent-defaut"]
    end
    subgraph C["Composants"]
        btn[".principal { background: var(--action-principal) }"]
    end
    b5 --> fp
    c5 --> tp
    c5 --> ap
    r7 --> ad
    ap --> btn
```

> [!WARNING]
> **Règle d'or : dans un composant, on n'utilise QUE des tokens sémantiques.**
> ❌ `color: var(--creme-500);` · ❌ `color: #fceea6;` · ✅ `color: var(--texte-principal);`
>
> Si demain le crème change de teinte, ou si on ajoute un thème, seules les correspondances sémantique → primitive changent. Aucun composant n'est à retoucher.

**Familles de tokens disponibles :**

| Famille | Préfixe | Exemples |
|---|---|---|
| Fonds | `--fond-` | `page`, `surface`, `profond`, `inverse`, `voile` |
| Textes | `--texte-` | `principal`, `secondaire`, `inverse`, `accent`, `erreur` |
| Bordures | `--bordure-` | `forte`, `defaut`, `subtile`, `erreur` |
| Actions | `--action-principal-*`, `--accent-*` | `defaut`, `survol`, `presse` |
| Contrôles | `--controle-`, `--etat-` | `piste`, `focus` |
| Table 3D | `--table-`, `--chaise-` | `tapis`, `libre`, `occupee`, `selection` |
| Espacements | `--espace-` | `4`, `8`, `12`, `16`, `20`, `24`, `32`, `40` |
| Rayons | `--rayon-` | `m`, `l`, `pastille` |
| Ombres et lueurs | `--ombre-`, `--lueur-`, `--anneau-focus` | `carte`, `neon` |
| Tailles | `--hauteur-`, `--icone-` | `bouton`, `filtre`, `champ`, `s`, `m`, `l` |
| Conteneurs | `--conteneur-` | `xs`, `s`, `m`, `l`, `xl` |
| Animations | `--duree-`, `--courbe-` | `survol`, `fenetre`, `sortie` |

> [!NOTE]
> Les conteneurs (`--conteneur-*`) et les tailles d'écran sont décrits en [5.5](#55-conventions-css-et-responsive).

### 5.2 La typographie

La typo n'est pas faite avec des tokens isolés mais avec des **classes globales**, une par style Figma, définies dans `tokens.css`.

| Police | Usage | Classes |
|---|---|---|
| **Monoton** | Logo et grands chiffres, **≥ 36 px uniquement** | `typo-logo-xl`, `typo-logo-l`, `typo-logo-m`, `typo-affiche-titre` |
| **Space Grotesk** | Toute l'interface | `typo-titre-1/2/3`, `typo-texte-base`, `typo-texte-fort`, `typo-texte-petit`, `typo-libelle`, `typo-libelle-fort`, `typo-legende`, `typo-legende-forte`, `typo-surtitre` |

Deux façons de l'appliquer :

```tsx
<h1 className="typo-titre-1">Mes réservations</h1>

// avec une classe du module en plus
<p className={`${styles.montant} typo-affiche-titre`}>{prix}</p>
```

> [!NOTE]
> On met toujours les classes `typo-*` dans le JSX, jamais avec `composes` dans un `.module.css` : `composes` marche avec Vite, mais l'éditeur le souligne comme une erreur.

### 5.3 Les icônes

Les icônes sont des **tracés SVG** stockés dans `icones/icones.data.ts` et affichés par le composant `<Icone>`.

```tsx
<Icone nom="chevron-bas" taille={16} />               // décorative : aria-hidden
<Icone nom="fermer" taille={24} libelle="Fermer" />    // porteuse de sens : role="img"
```

- `nom` est typé (`NomIcone`) : TypeScript refuse un nom qui n'existe pas.
- Tailles autorisées : `16`, `20`, `24`, qui correspondent à `--icone-s/m/l`.
- Sans `libelle`, l'icône est **cachée aux lecteurs d'écran**. C'est le bon choix quand un texte voisin dit déjà la même chose.
- Pour ajouter une icône : ajoute une entrée `nom: "tracé SVG"` dans `icones.data.ts`, dessinée sur une grille de 24 × 24 et en trait (`stroke`).

### 5.4 Primitives et composites

```mermaid
flowchart LR
    subgraph Primitives
        Bouton
        BoutonIcone
        Filtre
        Onglet
        Icone
    end
    subgraph Composites
        MenuDeroulant
        EnTete
    end
    Filtre --> MenuDeroulant
    Bouton --> EnTete
    BoutonIcone --> EnTete
    Icone --> Filtre
    Icone --> BoutonIcone
```

*Les liens entre composites et primitives sont un exemple de composition attendue : les composites ne sont pas encore codés.*

- Une **primitive** est la plus petite brique utile. Elle ne contient pas d'autre composant du design system, sauf `Icone`.
- Un **composite** assemble plusieurs primitives. Il reste générique : `CarteTable` affiche une table qu'on lui passe en props, il ne va pas la chercher lui-même dans l'API.

### 5.5 Conventions CSS et responsive

Le projet n'utilise pas de framework CSS (Tailwind, Bootstrap…). Le design system suit à la place un **cadre fixe, sur le modèle de Bootstrap et de Material** : des noms de variables réguliers, une échelle de tailles d'écran et une échelle de conteneurs. Personne ne choisit une valeur « au cas par cas ».

#### Correspondances avec Bootstrap et Material

| Chez nous | Équivalent Bootstrap / Material |
|---|---|
| Palette `--bleu-500/700/900`, `--creme-*`, `--rouge-*` | Palette tonale de Material (`primary-500`…) |
| Rôles `--fond-*`, `--texte-*`, `--action-*` | *Color roles* de Material (`surface`, `on-surface`, `primary`) |
| Classes `typo-titre-1`, `typo-texte-base`… | Classes typographiques de Bootstrap (`.h1`, `.fs-5`) et *type scale* de Material |
| Échelle `--espace-4` à `--espace-40` | Utilitaires d'espacement de Bootstrap (`p-1` à `p-5`) |
| Tailles d'écran `--xs`, `--s`, `--m` (`@custom-media`) | *Breakpoints* `sm`, `md`, `lg` de Bootstrap et leurs mixins |
| Classes `.conteneur` + `.conteneur-xs` à `.conteneur-xl` | `.container-sm` à `.container-xl` de Bootstrap |

#### Nommage

- **Variables CSS** : `--famille-variante`, en français (`--fond-surface`, `--rayon-l`, `--conteneur-m`). Les tailles vont toujours dans l'ordre `xs`, `s`, `m`, `l`, `xl`.
- **Classes globales** : un préfixe par famille (`typo-*`, `conteneur-*`). Elles sont déclarées dans `tokens.css`, et nulle part ailleurs.
- **Classes des modules CSS** : camelCase en français, et elles décrivent le rôle, pas l'apparence (`.panneau`, `.montant`, pas `.boiteBleue`).
- **Props des composants** : `taille` règle la dimension, toujours avec `'xs' | 's' | 'm' | 'l' | 'xl'` (valeurs prises dans `tokens.css`) ; `variante` règle le style (couleur, épaisseur), jamais la taille. Exemple : `<Avatar taille="l" />`, `<Bouton variante="secondaire" />`. On n'ajoute une taille à un composant que si l'interface en a besoin, comme Bootstrap (`btn-sm` existe, `card-sm` non).

#### Tailles d'écran

Comme le reste de l'app est pensé « desktop d'abord », les media queries utilisent `max-width` : on écrit le style ordinateur par défaut, puis on l'adapte quand l'écran est plus petit.

| Taille | Largeur | Appareil | Media query |
|---|---|---|---|
| `xs` | < 640 px | téléphone | `@media (--xs)` |
| `s` | < 768 px | grand téléphone, petite tablette | `@media (--s)` |
| `m` | < 1024 px | tablette | `@media (--m)` |
| `l` | ≥ 1024 px | ordinateur | styles par défaut, pas de media query |

Une media query **ne peut pas lire une variable CSS** (`@media (max-width: var(--…))` est ignoré). Les tailles sont donc nommées avec **`@custom-media`**, la syntaxe prévue par la norme CSS (*Media Queries Level 5*). Leurs valeurs ne sont écrites qu'à un seul endroit, [`tokens/ecrans.css`](../frontend/src/design-system/tokens/ecrans.css) :

```css
@custom-media --xs (max-width: 639px);
@custom-media --s (max-width: 767px);
@custom-media --m (max-width: 1023px);
```

Les navigateurs ne comprennent pas encore `@custom-media` : c'est **Lightning CSS** (déjà fourni avec Vite) qui le traduit au build, grâce à cette ligne de `vite.config.ts` :

```ts
css: { transformer: 'lightningcss', lightningcss: { drafts: { customMedia: true } } },
```

> **Noms renommés dans les modules.** Lightning CSS rend uniques tous les noms inventés d'un `.module.css` : classes, `@keyframes`, `view-transition-class`. Un `@keyframes` utilisé dans le même module marche. En revanche, un nom visé depuis un fichier global ne marche plus : `view-transition-class: zoom-table` deviendrait `_1ZEqVW_zoom-table`, et les règles `::view-transition-*(.zoom-table)` de `index.css` ne le trouveraient plus. C'est pour ça que `.zoom-table` est une classe globale déclarée dans `index.css`, posée dans le JSX (`CarteTable`, `TablePage`). Le test `responsive.test.ts` refuse un `view-transition-class` dans un module. Ne pas mettre `cssModules: { customIdents: false }` : les `animation` ne seraient plus renommées, alors que les `@keyframes` le seraient toujours, et l'apparition du buy-in casserait.

Chaque fichier CSS qui utilise une taille d'écran **importe `ecrans.css` en première ligne**. L'import n'ajoute rien au CSS final, il déclare seulement les noms :

```css
@import '@/design-system/tokens/ecrans.css';

.panneau { flex-direction: row; }

/* tablette et plus petit */
@media (--m) {
    .panneau { gap: var(--espace-24); }
}

/* téléphone */
@media (--xs) {
    .panneau { flex-direction: column; }
}
```

> [!WARNING]
> Un nom inconnu ou un import oublié **casse le build** (`Custom media query --m is not defined`). C'est voulu : on ne peut pas écrire une autre taille d'écran par erreur. N'écris jamais de valeur en pixels dans un `@media`.

C'est l'équivalent des mixins de Bootstrap (`@include media-breakpoint-down(md)`), sans Sass.

#### Conteneurs

Un conteneur centre le contenu et limite sa largeur. On choisit la largeur dans l'échelle au lieu d'écrire un `max-width` en pixels.

| Jeton | Largeur | Pour |
|---|---|---|
| `--conteneur-xs` | 440 px | un formulaire seul (connexion) |
| `--conteneur-s` | 560 px | une page étroite (confirmation, réglages) |
| `--conteneur-m` | 720 px | une page de contenu (compte, listes admin) |
| `--conteneur-l` | 920 px | un panneau large (buy-in) |
| `--conteneur-xl` | 1200 px | une mise en page complète (compte avec menu) |

Il y a deux façons de s'en servir :

```tsx
// dans le JSX, avec les classes globales (comme les typo-*)
<main className={`${styles.page} conteneur conteneur-m`}>…</main>
```

```css
/* ou seulement le jeton dans un .module.css */
.panneau { max-width: var(--conteneur-l); }
```

`.conteneur` ne met **pas** de marge intérieure, contrairement à Bootstrap : chaque page garde la sienne (`--marge-page`).

#### Tailles des composants

Aucune largeur ni hauteur n'est écrite en pixels dans un composant du design system. Comme pour les couleurs, il y a **deux niveaux** :

1. **Des échelles en `xs`/`s`/`m`/`l`**, comme la palette. On ne les utilise pas directement dans un composant.
2. **Des tailles de composant** qui pointent vers une échelle, comme les rôles de couleur. Ce sont les seules qu'on écrit dans un `.module.css`.

| Échelle | Valeurs | Pour |
|---|---|---|
| `--controle-s/m/l/xl` | 36 / 44 / 48 / 52 px | hauteur des éléments cliquables (44 px = zone tactile minimale) |
| `--puce-xs/s/m/l` | 12 / 20 / 24 / 28 px | petits ronds dans un contrôle (radio, interrupteur, slider) |
| `--icone-s/m/l` | 16 / 20 / 24 px | icônes |
| `--trait-s` | 4 px | barres épaisses (onglet actif, bandes, piste du slider) |

| Taille de composant | Pointe vers |
|---|---|
| `--hauteur-filtre`, `--hauteur-bouton-icone`, `--hauteur-bouton`, `--hauteur-ligne`, `--hauteur-champ` | `--controle-s`, `-m`, `-l`, `-l`, `-xl` |
| `--hauteur-interrupteur`, `--largeur-interrupteur`, `--taille-pouce-interrupteur` | `--puce-l`, `--controle-l`, `--puce-s` |
| `--taille-curseur`, `--taille-radio`, `--taille-point-radio` | `--puce-l`, `--puce-m`, `--puce-xs` |
| `--avatar-m`, `--avatar-l` | `--controle-m`, 64 px |
| `--largeur-menu`, `--hauteur-menu-max`, `--largeur-navigation`, `--largeur-marque` | 264, 288, 296 et 56 px |

```css
/* ❌ */ .interrupteur { width: 48px; }
/* ✅ */ .interrupteur { width: var(--largeur-interrupteur); }
```

Seules les épaisseurs de 1 ou 2 px (bordures, traits fins) restent écrites telles quelles.

#### Jetons responsives

Une variable CSS ne peut pas être lue *dans* un `@media`, mais elle peut y être **redéfinie**. C'est ce que fait la fin de `tokens.css` : sur téléphone (`xs`), `--marge-page`, `--espace-panneau` et les grands titres (`typo-titre-1`, `typo-affiche-titre`, `typo-logo-xl`) prennent des valeurs plus petites. Un composant qui utilise ces jetons s'adapte donc tout seul, sans media query dans son propre fichier.

```css
.panneau { padding: var(--espace-panneau); } /* 32 px sur ordinateur, 24 px sur téléphone */
```

#### Écrans de navigation sur téléphone

Sur téléphone, certaines pages s'ouvrent comme un **écran à part** : l'en-tête remplace le logo par une flèche retour et le titre de la page (maquettes « 8 · Informations personnelles – Mobile » et « 10 · Paramètres – Mobile »). Une page le déclare avec le `handle` de sa route, dans `Routes.tsx` :

```tsx
{
  path: 'parametres',
  element: <ParametresPage />,
  handle: { titre: 'compte.parametres.titre', details: 'entete.monCompte', retour: '/account' },
},
```

`Layout` lit ce `handle` avec `useMatches()` et affiche, sous `--s`, l'`EnTeteTable` (retour, titre, sous-titre) à la place de l'`EnTeteLobby`. Sur ordinateur, rien ne change. Les valeurs sont des clés de traduction, et `retour` est l'URL où mène la flèche.

Dans le compte, `CompteLayout` cache alors le menu et le `<h1>` de la page (le titre est dans l'en-tête ; le `<h1>` reste lisible par les lecteurs d'écran). Sur l'accueil du compte, le menu se « défait » (`display: contents`) : le profil passe en haut de la page et les liens en bas, sous les réservations (maquette « 7 · Compte – Mobile »).

#### Le test qui garde le cadre

[`responsive.test.ts`](../frontend/src/design-system/tokens/responsive.test.ts) parcourt tous les fichiers CSS et échoue si :
- une media query n'utilise pas un des noms `(--xs)`, `(--s)`, `(--m)` ;
- un fichier qui a une media query n'importe pas `ecrans.css` ;
- une largeur de contenu (`max-width` de plus de 400 px) est écrite en pixels au lieu d'utiliser un `--conteneur-*` ;
- un composant du design system écrit une taille en `px` ou en `rem` au lieu d'utiliser un jeton.

---

## 6. Anatomie d'un composant

Chaque composant du design system vit dans son propre dossier, avec **5 fichiers** :

```text
primitives/Filtre/
├── Filtre.tsx           # le composant
├── Filtre.module.css    # son style, uniquement avec des tokens
├── Filtre.stories.tsx   # ses variantes dans Storybook
├── Filtre.test.tsx      # ses tests
└── index.ts             # export public : export { Filtre } from './Filtre';
```

### Le modèle à suivre

```tsx
import type { ButtonHTMLAttributes } from 'react';
import styles from './Bouton.module.css';

// 1. Les props = tous les attributs natifs du <button> + nos props à nous
type BoutonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variante?: 'principal' | 'secondaire' | 'accent';
};

export function Bouton(props: BoutonProps) {
  // 2. On sort nos props ; tout le reste part dans "reste"
  const { variante = 'principal', className, ...reste } = props;

  return (
    <button
      {...reste} // 3. onClick, disabled, aria-*… sont transmis tels quels
      // 4. Nos classes d'abord, puis celle de l'appelant
      className={`${styles.bouton} ${styles[variante]} typo-texte-fort ${className ?? ''}`}
    />
  );
}
```

**Les quatre réflexes :**

1. **Étendre les attributs natifs** (`ButtonHTMLAttributes`, `InputHTMLAttributes`…). Le composant accepte alors tout ce qu'accepte la balise HTML, sans qu'on ait à tout redéclarer.
2. **Des valeurs par défaut dans la déstructuration** (`variante = 'principal'`).
3. **`{...reste}`** pour transmettre le reste des props. Sa **position** compte : une prop écrite *après* `{...reste}` gagne toujours sur celle de l'appelant. Pour les attributs d'accessibilité qui ne doivent pas être écrasés (`role`, `aria-selected`…), place-les **après** `{...reste}`.
4. **Fusionner `className`** au lieu de la remplacer, pour qu'une feature puisse ajouter une marge sans casser le style du composant.

### Les props en français

Le projet nomme ses props et ses variantes en français, comme Figma : `variante`, `actif`, `ouvert`, `libelle`, `taille`. Garde cette cohérence.

### Accessibilité

C'est un critère de « fini », pas un bonus :

- **La bonne balise d'abord** : `<button>` pour une action, `<a>` pour une navigation, `<input type="radio">` pour un choix unique. Une `<div onClick>` est inaccessible au clavier.
- **Un nom accessible** : un `BoutonIcone` n'a pas de texte visible, d'où sa prop `libelle` obligatoire, qui devient `aria-label`.
- **Les états ARIA** : `aria-pressed` pour un bouton à bascule, `aria-expanded` et `aria-haspopup` pour un menu, `aria-selected` et `role="tab"` pour un onglet.
- **Le focus** : l'anneau global `:focus-visible` (`--anneau-focus`) est déjà défini dans `tokens.css`. Ne le supprime pas.
- **Le contraste** : `--texte-accent` (rouge) seulement en texte de **24 px ou plus**, ou sur fond crème.

L'addon **a11y** de Storybook signale les problèmes de contraste et d'ARIA dans l'onglet « Accessibility » de chaque story.

---

## 7. Tests

Deux « projets » Vitest sont configurés dans `vite.config.ts` :

```mermaid
flowchart LR
    V[Vitest] --> U["Projet <b>unit</b><br/>jsdom (navigateur simulé)<br/>src/**/*.test.tsx"]
    V --> S["Projet <b>storybook</b><br/>Chromium réel via Playwright<br/>chaque story = un test"]
```

| Commande | Ce qu'elle lance |
|---|---|
| `npm test` | Les tests **unit** uniquement, en mode watch |
| `npx vitest --project storybook` | Le rendu de chaque story dans un vrai Chromium |
| `npx vitest` | Les deux projets |

### Écrire un test

On teste **ce que voit l'utilisateur**, pas l'implémentation :

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Bouton } from './Bouton';

describe('Bouton', () => {
  it('appelle onClick au clic', async () => {
    const auClic = vi.fn();
    render(<Bouton onClick={auClic}>Jouer</Bouton>);

    await userEvent.click(screen.getByRole('button', { name: 'Jouer' }));

    expect(auClic).toHaveBeenCalledTimes(1);
  });
});
```

**Conventions :**

- **Chercher par rôle** (`getByRole('button', { name: … })`) plutôt que par classe ou `data-testid`. Si le test ne trouve pas l'élément par son rôle, un lecteur d'écran non plus : le test vérifie l'accessibilité au passage.
- **`userEvent`** plutôt que `fireEvent` : il simule une vraie interaction (survol, focus, clic).
- **Noms de tests en français**, sous forme de phrase : `it("n'appelle pas onClick quand il est désactivé")`.
- **Checklist minimale** pour une primitive :
  - elle affiche son contenu ;
  - elle réagit à l'interaction ;
  - elle ne réagit pas quand elle est `disabled` ;
  - elle fusionne `className` ;
  - chaque variante ou état produit les bons attributs ARIA.
- Les noms de classes CSS Modules peuvent être transformés. Pour vérifier une classe de module, utilise `className.toMatch(/actif/)` plutôt que `toHaveClass('actif')`.

`vitest.setup.ts` charge les matchers `jest-dom` (`toBeInTheDocument`, `toHaveAttribute`…) et nettoie le DOM après chaque test.

---

## 8. Storybook

```bash
npm run storybook   # http://localhost:6006
```

Storybook affiche chaque composant **isolé**, avec ses variantes. C'est la **documentation vivante** du design system : avant de créer un composant, regarde dans Storybook s'il n'existe pas déjà.

- `.storybook/preview.tsx` charge les **polices** et **`tokens.css`** : les stories ont exactement le rendu de l'app.
- Le titre d'une story suit l'arborescence : `title: 'primitives/Filtre'`.
- Une story par état visuel important : `Actif`, `Inactif`, `Desactive`, `Groupe`…
- Pour une action, utilise `fn()` de `storybook/test` : les clics apparaissent alors dans l'onglet « Actions ».

```tsx
import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { Onglet } from './Onglet';

const meta: Meta<typeof Onglet> = {
  title: 'primitives/Onglet',
  component: Onglet,
  args: { children: 'À venir', onClick: fn() },
};
export default meta;

export const Actif: StoryObj<typeof Onglet> = { args: { actif: true } };
```

---

## 9. Conventions de code

| Sujet | Règle |
|---|---|
| **Langue** | Noms de composants, props, variantes et tests en **français** (`Bouton`, `variante`, `actif`). Mots-clés et API techniques restent en anglais. |
| **Nommage** | Composants et dossiers en `PascalCase` (`BoutonIcone/`). Fonctions et variables en `camelCase`. Classes CSS en `camelCase` (`.boutonIcone`). |
| **Exports** | Exports **nommés** (`export function Bouton`), pas de `export default` dans le design system. |
| **Imports de types** | `import type { … }` (exigé par `verbatimModuleSyntax`). |
| **Styles** | CSS Modules uniquement, et uniquement des **tokens sémantiques**. Pas de valeur en dur, pas de style inline. |
| **Formatage** | Prettier : guillemets simples, virgules finales. |
| **Lint** | `npm run lint` avant chaque commit. |
| **TypeScript** | `noUnusedLocals` et `noUnusedParameters` sont actifs : une variable inutilisée casse le build. |
| **Dépendances** | Voir [`frontend/README.md`](../frontend/README.md#-ajouter-une-dépendance) : on prévient l'équipe, puis `npm ci`, jamais `npm install`. |

### 9.1 Traductions (i18n)

- **Aucun texte affiché en dur.** Tout ce que l'utilisateur lit (JSX, `aria-label`, `placeholder`, `alt`, `title`, messages d'erreur) passe par `t('section.cle')`. Exceptions assumées : le nom du site, les noms des langues dans le sélecteur (chacune écrite dans sa propre langue) et les valeurs métier qui ne se traduisent pas (`Texas Hold'em`, `CHF`).
- **Trois fichiers, mêmes clés** : `locales/fr.json`, `en.json`, `de.json`. Une clé ajoutée dans l'un doit l'être dans les trois, avec les mêmes `{{variables}}` et les mêmes pluriels `_one` / `_other`. `locales/locales.test.ts` fait échouer la CI sinon.
- **Les clés sont en français** et rangées par page (`connexion`, `lobby`, `admin`…). Un texte utilisé sur plusieurs pages va dans la section partagée `commun`.
- **Ton** : tutoiement en français, *du* en allemand.
- **Langue choisie** : détectée au premier chargement (langue du navigateur), sinon anglais. Le choix de l'utilisateur est gardé dans `localStorage` (clé `i18nextLng`). `<html lang>` suit la langue courante.
- **Où changer de langue** : sur la connexion et l'inscription, le petit sélecteur `lib/SelecteurLangue.tsx` (en haut à droite) ; une fois connecté, dans **Mon compte → Paramètres** (une `Option` par langue). La liste des langues est dans `lib/langues.ts`. Le choix est propre à l'appareil : rien n'est enregistré dans le compte côté backend.
- **Langue envoyée au backend** : `request()` (`lib/api.ts`) ajoute `Accept-Language: <langue du site>` à chaque appel, lue à chaque requête (pas celle du navigateur). Le backend s'en sert pour écrire les emails RGPD dans la bonne langue. La liste des langues et la langue par défaut viennent de `@transcendence/shared` (`LANGUAGES`, `DEFAULT_LANGUAGE`).
- **Le design system ne traduit pas** : ses composants reçoivent leur texte en props, c'est la page qui appelle `t()`.
- **Messages du backend** : jamais affichés tels quels. La page choisit un message traduit selon le statut HTTP.
- **Tests** : `vitest.setup.ts` remet le français avant chaque test, les tests existants cherchent donc du texte français. Les tests i18n lisent le texte attendu dans les JSON (`src/test/i18n-outils.ts`).

---

## 10. Ajouter un composant pas à pas

```mermaid
flowchart TD
    A[Repérer le composant dans Figma] --> B{Existe déjà<br/>dans Storybook ?}
    B -->|Oui| Z[Le réutiliser]
    B -->|Non| C{Primitive<br/>ou composite ?}
    C --> D[Créer le dossier<br/>+ les 5 fichiers]
    D --> E[Écrire le .tsx<br/>props natives + nos props]
    E --> F[Écrire le .module.css<br/>tokens sémantiques seulement]
    F --> G[Écrire la story<br/>un état = une story]
    G --> H[Vérifier l'onglet<br/>Accessibility]
    H --> I[Écrire les tests]
    I --> J[npm run lint + npm test]
    J --> K[PR]
```

**Checklist avant la PR :**

- [ ] Les 5 fichiers existent, et `index.ts` exporte le composant.
- [ ] Aucune couleur ni taille en dur dans le CSS, aucun token primitif.
- [ ] Les props étendent les attributs HTML natifs, et `className` est fusionnée.
- [ ] La story couvre chaque variante ou état.
- [ ] L'onglet « Accessibility » de Storybook ne remonte aucune violation.
- [ ] `npm run lint` et `npm test` passent.

---

## 11. État actuel et reste à faire

### Composants

| Composant | Couche | État |
|---|---|---|
| `Icone` | icones | ✅ Fait |
| `Bandes` | primitive | ✅ Fait |
| `Bouton` | primitive | ✅ Fait |
| `BoutonIcone` | primitive | ✅ Fait |
| `BoutonRadio` | primitive | ✅ Fait |
| `Filtre` | primitive | 🚧 En cours (CSS incomplet) |
| `Logo` | primitive | ✅ Fait |
| `Onglet` | primitive | ✅ Fait |
| `Avatar`, `Badge`, `ChampSaisie`, `Interrupteur`, `Notification`, `QrCode`, `Slider` | primitive | ⏳ À faire |
| `CartePaiement`, `CarteReservation`, `CarteTable`, `EnTete`, `Fenetre`, `LigneInfo`, `LigneMenu`, `MenuDeroulant`, `NavigationCompte`, `Option` | composite | ⏳ À faire |

### Points connus à traiter

- **Autocomplétion des tokens dans VS Code** : par défaut, VS Code ne propose les `var(--…)` que s'ils sont déclarés dans le fichier ouvert. Installe une extension comme *CSS Var Complete* pour qu'il indexe `tokens.css`.
