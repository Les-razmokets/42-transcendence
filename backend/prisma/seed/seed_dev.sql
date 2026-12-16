-- Données de dev : casinos, tables, sièges, users (l'équipe), memberships,
-- réservations, paiements, notifications.
-- Deux parties : les CAS LIMITES (ids fixes, cités dans les commentaires) puis
-- la DÉMO (2 casinos suisses, 30 joueurs, soirée en cours, 90 jours d'historique
-- sur les 4 casinos ouverts, pour le dashboard stats).
--
-- Connexion : tous les comptes actifs ont le mot de passe  Dev-pass-1234!
--   fred   frederic.ducrot@dev.local        ADMIN du site
--   lucas  lucas.debarnot@dev.local         OWNER Casino Lumière (Lyon)
--   lylah  lylah.andrianarijaona@dev.local  FLOOR Casino Lumière (Lyon)
--   dusan  dusan.fama@dev.local             OWNER Casino du Port (Marseille)
--   leo    leo.granger@dev.local            joueur, réservation CONFIRMED ce soir
--   camille_muller@demo.local               OWNER Grand Casino Genève
--   julien_favre / sarah_rochat @demo.local FLOOR Grand Casino Genève
--   nicolas_bonvin@demo.local               OWNER Casino du Léman (Lausanne)
--   laura_perret@demo.local                 FLOOR Casino du Léman
--   les autres *@demo.local                 joueurs (assis ce soir, réservés, historique)
--   ghost  ghost@dev.local                  supprimé (RGPD) : pas de mot de passe
--
-- Avant une démo : `make re` puis `make seed`, entre 11h et 1h30 (heure de Paris).
-- Les dates sont relatives à now() au moment de l'import ; hors de cette plage,
-- la « soirée en cours » tombe pendant la fermeture (5h-8h) ou sur la veille.
-- UUID fixes : les mêmes ids après chaque `make re`.
-- Rejouable : ON CONFLICT DO NOTHING, ne casse pas si déjà importé.
--
-- Import (après `make re`, les migrations sont appliquées au démarrage du backend) :
-- docker exec -i transcendence-db-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < backend/prisma/seed/seed_dev.sql

BEGIN;

-- ─── Casinos ────────────────────────────────────────────────
INSERT INTO "Casino" (id, name, city, address, "updatedAt", "deletedAt") VALUES
  ('c0000000-0000-4000-8000-000000000001', 'Casino Lumière', 'Lyon',      '1 quai Saint-Antoine', now(), NULL),
  ('c0000000-0000-4000-8000-000000000002', 'Casino du Port', 'Marseille', '12 quai du Port',      now(), NULL),
  -- casino supprimé (soft delete)
  ('c0000000-0000-4000-8000-000000000003', 'Casino Fermé',   'Paris',     '5 rue Close',          now(), now()),
  -- démo
  ('c0000000-0000-4000-8000-000000000004', 'Grand Casino Genève', 'Genève',   'Quai du Mont-Blanc 19', now(), NULL),
  ('c0000000-0000-4000-8000-000000000005', 'Casino du Léman',     'Lausanne', 'Avenue de Rhodanie 8',  now(), NULL)
ON CONFLICT (id) DO NOTHING;

-- ─── Tables ─────────────────────────────────────────────────
INSERT INTO "PokerTable"
  (id, "casinoId", name, variant, "smallBlind", "bigBlind", "maxSeats", status, "moneyOnTable", "updatedAt", "deletedAt")
VALUES
  -- Lyon
  ('a0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'Table 1',      'TEXAS_HOLDEM',  1,   2, 10, 'OPEN',    0,     now(), NULL),
  ('a0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'Table 2',      'TEXAS_HOLDEM',  5,  10,  6, 'OPEN',    1500,  now(), NULL),
  ('a0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'Omaha High',   'OMAHA',         5,  10,  8, 'OPEN',    4200,  now(), NULL),
  ('a0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000001', 'Heads-up',     'TEXAS_HOLDEM', 50, 100,  2, 'PAUSED',  0,     now(), NULL),
  -- Marseille
  ('a0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000002', 'Table Vieux-Port', 'TEXAS_HOLDEM', 2, 2, 9, 'OPEN', 800,   now(), NULL),
  ('a0000000-0000-4000-8000-000000000006', 'c0000000-0000-4000-8000-000000000002', 'Omaha Pot-Limit',  'OMAHA',        10, 20, 6, 'OPEN', 9000, now(), NULL),
  -- table supprimée (soft delete) : GET /tables ne doit pas la renvoyer, GET /tables/:id → 404
  ('a0000000-0000-4000-8000-000000000007', 'c0000000-0000-4000-8000-000000000001', 'Ancienne table', 'TEXAS_HOLDEM', 5, 10, 6, 'OPEN', 0, now(), now()),
  -- Paris (casino supprimé) : table et sièges non supprimés eux-mêmes,
  -- POST /reservations sur un de ces sièges → 404 via le casino
  ('a0000000-0000-4000-8000-000000000008', 'c0000000-0000-4000-8000-000000000003', 'Table Paris',    'TEXAS_HOLDEM', 1, 2, 6, 'OPEN', 0, now(), NULL),
  -- démo : Genève
  ('a0000000-0000-4000-8000-000000000009', 'c0000000-0000-4000-8000-000000000004', 'Table Mont-Blanc', 'TEXAS_HOLDEM',  1,  2, 10, 'OPEN',   2400,  now(), NULL),
  ('a0000000-0000-4000-8000-000000000010', 'c0000000-0000-4000-8000-000000000004', 'Table Jet d''Eau', 'TEXAS_HOLDEM',  2,  5,  9, 'OPEN',   6100,  now(), NULL),
  ('a0000000-0000-4000-8000-000000000011', 'c0000000-0000-4000-8000-000000000004', 'Omaha Genève',     'OMAHA',         5, 10,  8, 'OPEN',   12800, now(), NULL),
  ('a0000000-0000-4000-8000-000000000012', 'c0000000-0000-4000-8000-000000000004', 'High Stakes',      'TEXAS_HOLDEM', 25, 50,  6, 'PAUSED', 0,     now(), NULL),
  -- démo : Lausanne
  ('a0000000-0000-4000-8000-000000000013', 'c0000000-0000-4000-8000-000000000005', 'Table Léman',      'TEXAS_HOLDEM',  1,  2, 10, 'OPEN',   1900,  now(), NULL),
  ('a0000000-0000-4000-8000-000000000014', 'c0000000-0000-4000-8000-000000000005', 'Table Ouchy',      'TEXAS_HOLDEM',  2,  5,  8, 'OPEN',   4700,  now(), NULL),
  ('a0000000-0000-4000-8000-000000000015', 'c0000000-0000-4000-8000-000000000005', 'Omaha Lausanne',   'OMAHA',         5, 10,  6, 'PAUSED', 0,     now(), NULL)
ON CONFLICT (id) DO NOTHING;

-- ─── Sièges ─────────────────────────────────────────────────
-- Un siège par numéro, de 1 à maxSeats, pour chaque table.
-- id déterministe : md5(tableId-numéro) converti en uuid.
-- Les caractères 13 et 17 sont forcés à '4' et '8' pour obtenir un UUID v4
-- valide : sinon @IsUUID() (class-validator) refuse l'id et renvoie 400.
INSERT INTO "Seat" (id, "tableId", "seatNumber", status)
SELECT overlay(overlay(md5(t.id || '-' || n) placing '4' from 13) placing '8' from 17)::uuid::text,
       t.id, n, 'FREE'
FROM "PokerTable" t
CROSS JOIN LATERAL generate_series(1, t."maxSeats") AS n
WHERE t.id LIKE 'a0000000-0000-4000-8000-%'
ON CONFLICT ("tableId", "seatNumber") DO NOTHING;

-- Quelques sièges occupés
UPDATE "Seat" SET status = 'OCCUPIED'
WHERE ("tableId", "seatNumber") IN (
  ('a0000000-0000-4000-8000-000000000002', 1),
  ('a0000000-0000-4000-8000-000000000002', 4),
  ('a0000000-0000-4000-8000-000000000003', 2),
  ('a0000000-0000-4000-8000-000000000004', 1),
  ('a0000000-0000-4000-8000-000000000004', 2)
);

-- Siège supprimé (soft delete) : Table 1 doit renvoyer 9 sièges, pas 10
UPDATE "Seat" SET "deletedAt" = now()
WHERE "tableId" = 'a0000000-0000-4000-8000-000000000001' AND "seatNumber" = 10;

-- ─── Users (l'équipe) ───────────────────────────────────────
-- pseudo en minuscules (règle du schéma).
-- passwordHash : argon2id de « Dev-pass-1234! » avec les réglages d'Argon2Hasher
-- (m=64 Mo, t=3, p=1). Le sel est dans le hash : il se vérifie tel quel.
-- DO UPDATE : relancer le seed remet les users dans cet état.
INSERT INTO "User"
  (id, email, pseudo, "passwordHash", "firstName", "lastName", "birthDate", phone, role, "updatedAt", "deletedAt")
VALUES
  ('b0000000-0000-4000-8000-000000000001', 'frederic.ducrot@dev.local',       'fred',  '$argon2id$v=19$m=65536,p=1,t=3$sxT/MqUuCGPZO9QxnQKkRQ$EW6dx14yqn+6/DK5300XLHU9EO6UsgTlMT7HHtSqyIk', 'Frédéric', 'Ducrot',          '1990-01-01', '0600000001', 'ADMIN', now(), NULL),
  ('b0000000-0000-4000-8000-000000000002', 'leo.granger@dev.local',           'leo',   '$argon2id$v=19$m=65536,p=1,t=3$sxT/MqUuCGPZO9QxnQKkRQ$EW6dx14yqn+6/DK5300XLHU9EO6UsgTlMT7HHtSqyIk', 'Léo',      'Granger',         '1990-01-01', NULL,         'USER',  now(), NULL),
  ('b0000000-0000-4000-8000-000000000003', 'dusan.fama@dev.local',            'dusan', '$argon2id$v=19$m=65536,p=1,t=3$sxT/MqUuCGPZO9QxnQKkRQ$EW6dx14yqn+6/DK5300XLHU9EO6UsgTlMT7HHtSqyIk', 'Dusan',    'Fama',            '1990-01-01', NULL,         'USER',  now(), NULL),
  ('b0000000-0000-4000-8000-000000000004', 'lucas.debarnot@dev.local',        'lucas', '$argon2id$v=19$m=65536,p=1,t=3$sxT/MqUuCGPZO9QxnQKkRQ$EW6dx14yqn+6/DK5300XLHU9EO6UsgTlMT7HHtSqyIk', 'Lucas',    'Debarnot',        '1990-01-01', NULL,         'USER',  now(), NULL),
  ('b0000000-0000-4000-8000-000000000005', 'lylah.andrianarijaona@dev.local', 'lylah', '$argon2id$v=19$m=65536,p=1,t=3$sxT/MqUuCGPZO9QxnQKkRQ$EW6dx14yqn+6/DK5300XLHU9EO6UsgTlMT7HHtSqyIk', 'Lylah',    'Andrianarijaona', '1990-01-01', NULL,         'USER',  now(), NULL),
  -- user supprimé (RGPD, soft delete) : cas limite pour les règles d'accès
  ('b0000000-0000-4000-8000-000000000006', 'ghost@dev.local',                 'ghost', NULL, 'Ghost',    'Deleted',         '1990-01-01', NULL,         'USER',  now(), now())
ON CONFLICT (id) DO UPDATE SET
  email = EXCLUDED.email, pseudo = EXCLUDED.pseudo, "passwordHash" = EXCLUDED."passwordHash",
  "firstName" = EXCLUDED."firstName",
  "lastName" = EXCLUDED."lastName", phone = EXCLUDED.phone, role = EXCLUDED.role,
  "updatedAt" = now(), "deletedAt" = EXCLUDED."deletedAt";

-- ─── Memberships (staff des casinos) ────────────────────────
INSERT INTO "Membership" (id, "userId", "casinoId", role) VALUES
  ('f0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000001', 'OWNER'), -- Lucas, Lyon
  ('f0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000001', 'FLOOR'), -- Lylah, Lyon
  ('f0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000002', 'OWNER')  -- Dusan, Marseille
ON CONFLICT (id) DO NOTHING;

-- ─── Réservations ───────────────────────────────────────────
-- Index partiels : une seule réservation active (PENDING_PAYMENT, CONFIRMED,
-- SEATED) par place ET par joueur, pour une même journée casino
-- (8h → 5h le lendemain, heure de Paris ; une arrivée à 2h compte pour la veille).
--
-- Actives (servent aux tests de conflit 409, avec une arrivée le même soir) :
--   Léo   CONFIRMED       Table 2 #5      → réserver Table 2 #5 ce soir = 409 « place prise »
--                                          → Léo réserve ailleurs ce soir = 409 « joueur déjà réservé »
--                                          → les mêmes réservations un autre jour = 201
--   Lylah PENDING_PAYMENT Omaha High #1
--   Lucas SEATED          Table 2 #4      (siège OCCUPIED : 409 ce soir, 201 un autre jour)
-- Libres pour POST /reservations : Frédéric et Dusan (historique seulement).
--
-- Dates relatives à now() au premier import : `make re` pour les rafraîchir.
-- Lancé entre 3h et 8h (Paris), les arrivées actives peuvent tomber pendant la
-- fermeture ou sur la journée suivante : les 409 ci-dessus ne se reproduisent plus.
INSERT INTO "Reservation"
  (id, "userId", "seatId", status, "arrivalAt", "seatedAt", "leftAt", "cancelledAt", "createdAt", "updatedAt")
SELECT r.id, r.user_id, s.id, r.status::"ReservationStatus",
       r.arrival_at, r.seated_at, r.left_at, r.cancelled_at, r.created_at, now()
FROM (VALUES
  -- actives
  ('e0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002', 5, 'CONFIRMED',
   now() + interval '2 hours', NULL::timestamp, NULL::timestamp, NULL::timestamp, now() - interval '1 hour'),
  ('e0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000005', 'a0000000-0000-4000-8000-000000000003', 1, 'PENDING_PAYMENT',
   now() + interval '1 hour', NULL, NULL, NULL, now() - interval '5 minutes'),
  ('e0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000002', 4, 'SEATED',
   now() - interval '1 hour', now() - interval '50 minutes', NULL, NULL, now() - interval '3 hours'),
  -- historique
  ('e0000000-0000-4000-8000-000000000004', 'b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 3, 'COMPLETED',
   now() - interval '1 day', now() - interval '1 day' + interval '10 minutes', now() - interval '1 day' + interval '4 hours', NULL, now() - interval '2 days'),
  ('e0000000-0000-4000-8000-000000000005', 'b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002', 2, 'CANCELLED',
   now() - interval '2 days', NULL, NULL, now() - interval '3 days', now() - interval '4 days'),
  ('e0000000-0000-4000-8000-000000000006', 'b0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000005', 1, 'NO_SHOW',
   now() - interval '1 day', NULL, NULL, NULL, now() - interval '2 days'),
  ('e0000000-0000-4000-8000-000000000007', 'b0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000006', 2, 'EXPIRED',
   now() - interval '3 days', NULL, NULL, NULL, now() - interval '3 days' - interval '1 hour')
) AS r(id, user_id, table_id, seat_number, status, arrival_at, seated_at, left_at, cancelled_at, created_at)
JOIN "Seat" s ON s."tableId" = r.table_id AND s."seatNumber" = r.seat_number
ON CONFLICT (id) DO NOTHING;

-- ─── Paiements ──────────────────────────────────────────────
-- amount en centimes (convention Stripe). Ids Stripe factices.
INSERT INTO "Payment"
  (id, "reservationId", amount, status, "stripePaymentIntentId", "stripeRefundId", "createdAt", "paidAt", "refundedAt")
VALUES
  ('90000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000001', 20000, 'SUCCEEDED', 'pi_dev_0001', NULL,          now() - interval '1 hour',    now() - interval '1 hour', NULL),
  ('90000000-0000-4000-8000-000000000002', 'e0000000-0000-4000-8000-000000000002', 10000, 'PENDING',   'pi_dev_0002', NULL,          now() - interval '5 minutes', NULL,                      NULL),
  ('90000000-0000-4000-8000-000000000003', 'e0000000-0000-4000-8000-000000000003', 50000, 'SUCCEEDED', 'pi_dev_0003', NULL,          now() - interval '3 hours',   now() - interval '3 hours', NULL),
  ('90000000-0000-4000-8000-000000000004', 'e0000000-0000-4000-8000-000000000004', 20000, 'SUCCEEDED', 'pi_dev_0004', NULL,          now() - interval '2 days',    now() - interval '2 days', NULL),
  -- annulation et no-show : remboursés (règles v1)
  ('90000000-0000-4000-8000-000000000005', 'e0000000-0000-4000-8000-000000000005', 10000, 'REFUNDED',  'pi_dev_0005', 're_dev_0005', now() - interval '4 days',    now() - interval '4 days', now() - interval '3 days'),
  ('90000000-0000-4000-8000-000000000006', 'e0000000-0000-4000-8000-000000000006', 10000, 'REFUNDED',  'pi_dev_0006', 're_dev_0006', now() - interval '2 days',    now() - interval '2 days', now() - interval '1 day'),
  -- expirée : paiement jamais abouti
  ('90000000-0000-4000-8000-000000000007', 'e0000000-0000-4000-8000-000000000007', 10000, 'FAILED',    'pi_dev_0007', NULL,          now() - interval '3 days',    NULL,                      NULL)
ON CONFLICT (id) DO NOTHING;

-- ─── Notifications ──────────────────────────────────────────
-- readAt NULL = non lue.
INSERT INTO "Notification" (id, "userId", "reservationId", type, params, "createdAt", "readAt") VALUES
  ('70000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000002', 'e0000000-0000-4000-8000-000000000001', 'RESERVATION_CONFIRMED',
   '{"tableName": "Table 2", "seatNumber": 5}', now() - interval '1 hour', NULL),
  ('70000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000005', 'RESERVATION_CANCELLED',
   '{"tableName": "Table 2", "seatNumber": 2}', now() - interval '3 days', now() - interval '3 days'),
  ('70000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000003', NULL, 'SEAT_FREED',
   '{"tableName": "Table Vieux-Port", "seatNumber": 1}', now() - interval '1 day', NULL)
ON CONFLICT (id) DO NOTHING;

-- ════════════════════════════════════════════════════════════
-- DÉMO : 30 joueurs, 2 casinos suisses, soirée en cours, historique
-- ════════════════════════════════════════════════════════════
-- Ids déterministes : pg_temp.seed_uuid(clé) = md5 de la clé mis au format
-- UUID v4 (même astuce que les sièges). Rejouable : ON CONFLICT DO NOTHING.
CREATE FUNCTION pg_temp.seed_uuid(key text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT overlay(overlay(md5(key) placing '4' from 13) placing '8' from 17)::uuid::text
$$;

-- Tables de la démo, numérotées pour les formules ci-dessous.
-- tonight = ouvertes, servent à la soirée en cours ; toutes servent à l'historique.
CREATE TEMP TABLE demo_tables (idx int, id text, tonight boolean) ON COMMIT DROP;
INSERT INTO demo_tables VALUES
  (0, 'a0000000-0000-4000-8000-000000000009', true),
  (1, 'a0000000-0000-4000-8000-000000000010', true),
  (2, 'a0000000-0000-4000-8000-000000000011', true),
  (3, 'a0000000-0000-4000-8000-000000000013', true),
  (4, 'a0000000-0000-4000-8000-000000000014', true),
  (5, 'a0000000-0000-4000-8000-000000000012', false),
  (6, 'a0000000-0000-4000-8000-000000000015', false);

-- ─── Joueurs ────────────────────────────────────────────────
-- 30 comptes : plus d'une page (20) dans la liste admin.
-- pseudo = prénom_nom sans accents ; email = pseudo@demo.local.
-- Téléphone suisse (+4179…), absent pour un joueur sur 5.
INSERT INTO "User"
  (id, email, pseudo, "passwordHash", "firstName", "lastName", "birthDate", phone, role, "createdAt", "updatedAt")
SELECT 'b1000000-0000-4000-8000-' || lpad(n::text, 12, '0'),
       p.pseudo || '@demo.local',
       p.pseudo,
       '$argon2id$v=19$m=65536,p=1,t=3$sxT/MqUuCGPZO9QxnQKkRQ$EW6dx14yqn+6/DK5300XLHU9EO6UsgTlMT7HHtSqyIk',
       f.first, l.last,
       date '1962-03-14' + n * 397,
       CASE WHEN n % 5 = 0 THEN NULL ELSE '+4179' || lpad(((n * 7919) % 10000000)::text, 7, '0') END,
       'USER',
       now() - (60 - n) * interval '1 day',
       now()
FROM generate_series(1, 30) AS n
CROSS JOIN LATERAL (SELECT (ARRAY[
  'Camille','Julien','Sarah','Nicolas','Laura','Mathieu','Emma','Antoine','Chloé','Maxime',
  'Léa','Romain','Inès','Kevin','Manon','Yann','Noémie','Sébastien','Clara','Adrien',
  'Élodie','Florian','Marie','Damien','Océane','Hugo','Aurélie','Loïc','Pauline','Cédric'])[n] AS first) f
CROSS JOIN LATERAL (SELECT (ARRAY[
  'Muller','Favre','Rochat','Bonvin','Perret','Meylan','Gerber','Blanc','Moret','Pittet',
  'Chevalley','Jaquet','Roth','Dubois','Monnier','Rey','Berset','Cuendet','Fontana','Rossier',
  'Baumann','Vuille','Gay','Pasche','Steiner','Bovet','Morand','Python','Zufferey','Clerc'])[n] AS last) l
CROSS JOIN LATERAL (SELECT left(translate(lower(f.first || '_' || l.last),
  'éèêëàâäîïôöûüç', 'eeeeaaaiioouuc'), 20) AS pseudo) p
ON CONFLICT (id) DO NOTHING;

-- ─── Staff des casinos de la démo ───────────────────────────
INSERT INTO "Membership" (id, "userId", "casinoId", role) VALUES
  ('f0000000-0000-4000-8000-000000000004', 'b1000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000004', 'OWNER'), -- Camille, Genève
  ('f0000000-0000-4000-8000-000000000005', 'b1000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000004', 'FLOOR'), -- Julien, Genève
  ('f0000000-0000-4000-8000-000000000006', 'b1000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000004', 'FLOOR'), -- Sarah, Genève
  ('f0000000-0000-4000-8000-000000000007', 'b1000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000005', 'OWNER'), -- Nicolas, Lausanne
  ('f0000000-0000-4000-8000-000000000008', 'b1000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000005', 'FLOOR')  -- Laura, Lausanne
ON CONFLICT (id) DO NOTHING;

-- ─── Soirée en cours ────────────────────────────────────────
-- Joueurs 6 à 25 : SEATED, places 1 à 4 des 5 tables ouvertes (siège OCCUPIED).
-- Joueurs 26 à 30 : CONFIRMED, arrivée dans 1 à 3 h, place 6 d'une table ouverte.
-- Une seule réservation active par joueur et par place : les index partiels passent.
-- Buy-in payé : entre 50 et 150 BB, en centimes.
CREATE TEMP TABLE demo_tonight ON COMMIT DROP AS
SELECT n,
       'b1000000-0000-4000-8000-' || lpad(n::text, 12, '0') AS user_id,
       t.id AS table_id,
       CASE WHEN n <= 25 THEN (n - 6) / 5 + 1 ELSE 6 END AS seat_number,
       CASE WHEN n <= 25 THEN 'SEATED' ELSE 'CONFIRMED' END AS status,
       CASE WHEN n <= 25 THEN now() - ((20 + (n * 37) % 150) * interval '1 minute')
            ELSE now() + ((1 + n % 3) * interval '1 hour') END AS arrival_at
FROM generate_series(6, 30) AS n
JOIN demo_tables t ON t.tonight AND t.idx = (n - 6) % 5;

INSERT INTO "Reservation"
  (id, "userId", "seatId", status, "arrivalAt", "seatedAt", "createdAt", "updatedAt")
SELECT pg_temp.seed_uuid('tonight-' || d.n), d.user_id, s.id, d.status::"ReservationStatus",
       d.arrival_at,
       CASE WHEN d.status = 'SEATED' THEN d.arrival_at + interval '5 minutes' END,
       d.arrival_at - interval '1 day', now()
FROM demo_tonight d
JOIN "Seat" s ON s."tableId" = d.table_id AND s."seatNumber" = d.seat_number
ON CONFLICT (id) DO NOTHING;

UPDATE "Seat" s SET status = 'OCCUPIED'
FROM demo_tonight d
WHERE d.status = 'SEATED' AND s."tableId" = d.table_id AND s."seatNumber" = d.seat_number;

INSERT INTO "Payment"
  (id, "reservationId", amount, status, "stripePaymentIntentId", "createdAt", "paidAt")
SELECT pg_temp.seed_uuid('pay-tonight-' || d.n), pg_temp.seed_uuid('tonight-' || d.n),
       (50 + 5 * (d.n % 21)) * t."bigBlind" * 100, 'SUCCEEDED',
       'pi_demo_tonight_' || d.n,
       d.arrival_at - interval '1 day', d.arrival_at - interval '1 day'
FROM demo_tonight d
JOIN "PokerTable" t ON t.id = d.table_id
ON CONFLICT (id) DO NOTHING;

INSERT INTO "Notification" (id, "userId", "reservationId", type, params, "createdAt", "readAt")
SELECT pg_temp.seed_uuid('notif-tonight-' || d.n), d.user_id, pg_temp.seed_uuid('tonight-' || d.n),
       'RESERVATION_CONFIRMED',
       jsonb_build_object('tableName', t.name, 'seatNumber', d.seat_number),
       d.arrival_at - interval '1 day',
       CASE WHEN d.status = 'SEATED' THEN d.arrival_at END -- les joueurs assis l'ont lue
FROM demo_tonight d
JOIN "PokerTable" t ON t.id = d.table_id
ON CONFLICT (id) DO NOTHING;

-- ─── Historique (90 derniers jours) ─────────────────────────
-- Pour les graphiques du dashboard stats (période max 92 jours, défaut 30).
-- 4 casinos : Genève, Lausanne, et Lyon / Marseille pour les comptes de l'équipe.
-- Un soir sur quatre par joueur en semaine, un sur deux le vendredi et le samedi.
-- Arrivée entre 19h et 2h30 (Paris) : une arrivée après minuit compte pour la
-- journée casino de la veille (fermeture à 5h).
-- COMPLETED en majorité ; CANCELLED et NO_SHOW remboursés ; EXPIRED = paiement
-- jamais abouti (FAILED), compté seulement dans byStatus.
-- Statuts terminés : non concernés par les index partiels.
-- « - 8 hours » : compte en journées casino (début 8h), sinon un seed lancé après
-- minuit placerait l'historique d = 1 sur la soirée en cours.
-- Place : 1 à 6, bornée par maxSeats (Heads-up n'en a que 2).
CREATE TEMP TABLE history_tables (idx int, id text) ON COMMIT DROP;
INSERT INTO history_tables VALUES
  -- Genève
  ( 0, 'a0000000-0000-4000-8000-000000000009'),
  ( 1, 'a0000000-0000-4000-8000-000000000010'),
  ( 2, 'a0000000-0000-4000-8000-000000000011'),
  ( 3, 'a0000000-0000-4000-8000-000000000012'),
  -- Lausanne
  ( 4, 'a0000000-0000-4000-8000-000000000013'),
  ( 5, 'a0000000-0000-4000-8000-000000000014'),
  ( 6, 'a0000000-0000-4000-8000-000000000015'),
  -- Lyon
  ( 7, 'a0000000-0000-4000-8000-000000000001'),
  ( 8, 'a0000000-0000-4000-8000-000000000002'),
  ( 9, 'a0000000-0000-4000-8000-000000000003'),
  (10, 'a0000000-0000-4000-8000-000000000004'),
  -- Marseille
  (11, 'a0000000-0000-4000-8000-000000000005'),
  (12, 'a0000000-0000-4000-8000-000000000006');

CREATE TEMP TABLE demo_history ON COMMIT DROP AS
SELECT n, d,
       'b1000000-0000-4000-8000-' || lpad(n::text, 12, '0') AS user_id,
       t.id AS table_id,
       n % least(pt."maxSeats", 6) + 1 AS seat_number,
       CASE WHEN (n * d) % 11 = 0 THEN 'NO_SHOW'
            WHEN (n * d) % 7 = 0 THEN 'CANCELLED'
            WHEN (n * d) % 13 = 0 THEN 'EXPIRED'
            ELSE 'COMPLETED' END AS status,
       ((day.local + interval '19 hours' + ((n * 5 + d) % 16) * interval '30 minutes')
         AT TIME ZONE 'Europe/Paris') AS arrival_at
FROM generate_series(1, 30) AS n
CROSS JOIN generate_series(1, 90) AS d
CROSS JOIN LATERAL (SELECT date_trunc('day', now() AT TIME ZONE 'Europe/Paris' - interval '8 hours')
                           - d * interval '1 day' AS local) day
JOIN history_tables t ON t.idx = (n * 3 + d) % 13
JOIN "PokerTable" pt ON pt.id = t.id
WHERE (n + d) % 4 = 0
   OR (extract(isodow FROM day.local) IN (5, 6) AND (n + d) % 4 = 2);

INSERT INTO "Reservation"
  (id, "userId", "seatId", status, "arrivalAt", "seatedAt", "leftAt", "cancelledAt", "createdAt", "updatedAt")
SELECT pg_temp.seed_uuid('history-' || h.n || '-' || h.d), h.user_id, s.id, h.status::"ReservationStatus",
       h.arrival_at,
       CASE WHEN h.status = 'COMPLETED' THEN h.arrival_at + interval '10 minutes' END,
       CASE WHEN h.status = 'COMPLETED' THEN h.arrival_at + (2 + h.n % 4) * interval '1 hour' END,
       CASE WHEN h.status = 'CANCELLED' THEN h.arrival_at - interval '20 hours' END,
       h.arrival_at - interval '2 days', now()
FROM demo_history h
JOIN "Seat" s ON s."tableId" = h.table_id AND s."seatNumber" = h.seat_number
ON CONFLICT (id) DO NOTHING;

INSERT INTO "Payment"
  (id, "reservationId", amount, status, "stripePaymentIntentId", "stripeRefundId", "createdAt", "paidAt", "refundedAt")
SELECT pg_temp.seed_uuid('pay-history-' || h.n || '-' || h.d), pg_temp.seed_uuid('history-' || h.n || '-' || h.d),
       (50 + 5 * ((h.n + h.d) % 21)) * t."bigBlind" * 100,
       CASE h.status WHEN 'COMPLETED' THEN 'SUCCEEDED'
                     WHEN 'EXPIRED'   THEN 'FAILED'
                     ELSE 'REFUNDED' END::"PaymentStatus",
       'pi_demo_h_' || h.n || '_' || h.d,
       CASE WHEN h.status IN ('CANCELLED', 'NO_SHOW') THEN 're_demo_h_' || h.n || '_' || h.d END,
       h.arrival_at - interval '2 days',
       CASE WHEN h.status <> 'EXPIRED' THEN h.arrival_at - interval '2 days' END,
       CASE WHEN h.status = 'CANCELLED' THEN h.arrival_at - interval '20 hours'
            WHEN h.status = 'NO_SHOW' THEN h.arrival_at + interval '30 minutes' END
FROM demo_history h
JOIN "PokerTable" t ON t.id = h.table_id
ON CONFLICT (id) DO NOTHING;

INSERT INTO "Notification" (id, "userId", "reservationId", type, params, "createdAt", "readAt")
SELECT pg_temp.seed_uuid('notif-history-' || h.n || '-' || h.d), h.user_id,
       pg_temp.seed_uuid('history-' || h.n || '-' || h.d), 'RESERVATION_CANCELLED',
       jsonb_build_object('tableName', t.name, 'seatNumber', h.seat_number),
       h.arrival_at - interval '20 hours',
       CASE WHEN h.d > 3 THEN h.arrival_at END -- les plus récentes restent non lues
FROM demo_history h
JOIN "PokerTable" t ON t.id = h.table_id
WHERE h.status = 'CANCELLED'
ON CONFLICT (id) DO NOTHING;

COMMIT;
