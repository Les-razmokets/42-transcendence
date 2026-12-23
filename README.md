*This project has been created as part of the 42 curriculum by fducrot, lgranger, dufama, lylrandr, ludebarn.*

# Floor

## Description

Floor is a web application for casinos and poker players. The name comes from the "floor", the person who manages a poker room.

The casino staff manages its tables, seats and reservations. Players see the open tables, choose a seat, pay their buy-in online and get a QR code. When they arrive at the casino, the staff checks them in and they can sit down and play.

Key features:

- live view of the tables and free seats
- seat reservation with online payment (Stripe test mode)
- 3D view of the table to choose a seat
- casino area for the staff: tables, reservations, members, settings
- statistics dashboard for each casino, with filters, CSV export and live refresh
- site administration: casinos and users
- roles for players, floor staff, casino owners and site admins
- export and deletion of personal data
- interface in French, English and German

No real money is used in this project.

## Instructions

### Prerequisites

- Docker with Docker Compose
- Make
- A Stripe account in test mode
- A 42 API application for the 42 login
- Node.js 24, only to work on the code outside Docker

### Setup

1. Clone the repository and go into the folder.

2. Create the `.env` file:

```bash
cp .env.example .env
```

3. Fill in the values. The `.env` file only contains configuration, the secrets are in Vault:

| Variables | Use |
| --- | --- |
| `POSTGRES_USER`, `POSTGRES_DB` | Database user and name, the default values work |
| `FORTY_TWO_UID` | Public ID of the 42 API application |
| `VITE_STRIPE_PUBLISHABLE_KEY` | Stripe publishable key (`pk_test_…`), see [docs/payments.md](docs/payments.md) |
| `COMPOSE_PROFILES` | Leave it commented for now: you enable it at step 6, once the real keys are in Vault |
| `GRAFANA_ADMIN_USER` | Grafana login |
| `SMTP_*`, `MAIL_FROM` | Emails, the default values work locally |

4. Start the project:

```bash
make
```

The first start generates the passwords and the session secrets in Vault. The Stripe and 42 keys are placeholders: the site works, but not the payments and the 42 login.

5. Store the real Stripe and 42 keys in Vault:

```bash
make vault-secrets
```

It asks for `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `FORTY_TWO_SECRET`. See [docs/vault.md](docs/vault.md).

6. Receive the Stripe webhooks locally. Do this only after step 5: `stripe-cli` crashes in a loop on the placeholder keys.

Uncomment `COMPOSE_PROFILES=stripe` in `.env`, then start the project again:

```bash
make
```

Then follow [the webhook step of docs/vault.md](docs/vault.md#obtenir-le-stripe_webhook_secret) to get the `STRIPE_WEBHOOK_SECRET`, unless your team already has it and you entered it at step 5.

7. Optional, add test data:

```bash
make seed
```

The accounts created by the seed are listed at the top of `backend/prisma/seed/seed_dev.sql`.

### Addresses

| Service | URL |
| --- | --- |
| Application | https://localhost:8443 |
| Service status | https://localhost:8443/status |
| Grafana | https://localhost:8443/grafana/ |
| Mailpit (local emails) | http://localhost:8025 |

The HTTPS certificate is self-signed, so the browser shows a warning the first time.

The Grafana password is generated in Vault. To read it:

```bash
docker compose exec vault-agent-grafana cat /tmpfs/admin_password
```

### Useful commands

| Command | Effect |
| --- | --- |
| `make down` | Stop the containers |
| `make logs` | Show the logs |
| `make vault-secrets` | Store the external secrets (Stripe and 42) in Vault |
| `make backup` | Save the database |
| `make restore` | Restore the latest backup, or another one with `file=backups/<name>.bak` |
| `make re` | Restart from zero. This deletes the database. |

## Team Information

| Member | Login | Role | Responsibilities |
| --- | --- | --- | --- |
| Frédéric Ducrot | fducrot | Tech Lead, Developer | Database, tables, reservations, payments, admin routes |
| Dusan Fama | dufama | Project Manager, Developer | Design system, player pages, 3D table, account page |
| Lylah Randrianarijaona | lylrandr | Product Owner, Developer | Casino staff pages, admin pages, WebSocket on the frontend |
| Léo Granger | lgranger | Developer | Authentication, roles, WebSocket on the backend, GDPR, translations |
| Lucas Debarnot | ludebarn | Developer | Docker, nginx, CI, monitoring, backups, Vault |

## Project Management

We split the work by area: two people on the frontend, two on the backend and one on DevOps. We chose the modules together at the start of the project.

- **Tasks**: each task has a number (TSK-XX), one branch and one pull request. Notion and GitHub are synchronized.
- **Code review**: a pull request needs a review before it can be merged into `main`.
- **CI**: GitHub Actions runs the lint, the build and the tests on each pull request.
- **Documentation**: technical notes are in the `docs/` folder.
- **Meetings**: A total of 5 meetings, 5 in all, spread out over 3 months, held both in person and online
- **Communication**: WhatsApp, Discord and Notion.

## Technical Stack

| Part | Technologies |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, React Router, CSS Modules, three.js, i18next, Storybook |
| Backend | NestJS 12, TypeScript, Prisma 7, Socket.IO, Passport, argon2 |
| Shared | Zod schemas used by both sides |
| Database | PostgreSQL 18 |
| Payment | Stripe |
| Infrastructure | Docker Compose, nginx, ModSecurity with OWASP CRS, Prometheus, Grafana, Mailpit |
| Tests | Jest, Supertest, Vitest, Testing Library |

### Why these choices

- **React**: we needed many reusable components, and it works well with three.js through React Three Fiber.
- **NestJS**: it gives a clear structure with modules, and has tools for guards, validation and WebSockets.
- **PostgreSQL**: our data is relational. We also need transactions and row locks so that two players cannot book the same seat.
- **Prisma**: the schema is easy to read, and the types are generated from it.
- **Zod in a shared package**: the frontend and the backend use the same types for the API responses.
- **One backend, no microservices**: simpler to develop and deploy for a team of five.

## Database Schema

```mermaid
erDiagram
    User ||--o{ Membership : has
    Casino ||--o{ Membership : has
    User ||--o{ OAuthAccount : "logs in with"
    Casino ||--o{ PokerTable : owns
    PokerTable ||--|{ Seat : has
    User ||--o{ Reservation : makes
    Seat ||--o{ Reservation : "is booked by"
    Reservation ||--o| Payment : "is paid by"
```

| Table | Content | Key fields |
| --- | --- | --- |
| `User` | Accounts | `id` (uuid), `email` (string, unique), `pseudo` (string, unique), `passwordHash` (string, optional), `role` (USER, ADMIN), `deletedAt` (date) |
| `OAuthAccount` | Link with a 42 account | `userId`, `provider` (enum), `providerAccountId` (string) |
| `Casino` | Organizations | `id` (uuid), `name` (string, unique), `city` (string), `address` (string, unique) |
| `Membership` | Staff of a casino | `userId`, `casinoId`, `role` (OWNER, FLOOR) |
| `PokerTable` | Tables of a casino | `casinoId`, `variant` (enum), `smallBlind` (int), `bigBlind` (int), `maxSeats` (int), `status` (OPEN, PAUSED) |
| `Seat` | Seats of a table | `tableId`, `seatNumber` (int), `status` (FREE, OCCUPIED) |
| `Reservation` | Bookings | `userId`, `seatId`, `arrivalAt` (date), `status` (enum) |
| `Payment` | Buy-in payments | `reservationId` (unique), `amount` (int), `status` (enum), `stripePaymentIntentId` (string, unique) |

Amounts are stored in cents. The schema also has a `Notification` table, which is not used yet.

The full schema is in [docs/db-schema.md](docs/db-schema.md).

## Features List

| Feature | Description | Members |
| --- | --- | --- |
| Sign up and login | Email and password, hashed with argon2 | Léo, Dusan |
| 42 login | Login and sign up with a 42 account | Léo, Lylah |
| Lobby | List of the casinos and their tables | Dusan |
| Table page | 3D table, choice of the seat and the buy-in | Dusan |
| Reservations | Booking, cancellation, check-in, departure, no-show | Frédéric, Dusan, Lylah |
| Payment | Buy-in with Stripe, automatic refunds, payment history | Frédéric, Dusan |
| QR code | Shown to the staff on arrival | Dusan |
| Live updates | Tables and seats change without reloading the page, for players and staff | Léo, Lylah |
| Table management | Create, edit, pause and delete tables | Frédéric, Lylah |
| Casino staff | Add and remove members, change their role | Léo, Lylah |
| Casino settings | Edit the casino information | Lylah |
| User administration | List, search, edit and delete users, change their role | Frédéric, Lylah |
| Casino administration | Create and delete casinos | Frédéric, Lylah |
| Account page | Reservations with QR code and cancellation, profile, language | Dusan |
| Personal data | Export, edit and delete the account, confirmation emails | Léo, Dusan |
| Languages | French, English, German | Léo, Dusan |
| Casino statistics | Totals, income per day and per table charts, date and table filters, CSV export, live refresh | Frédéric, Lylah |
| Status page | Shows if the services are working | Lucas |
| Backups | Automatic backup every 24 hours and restore command | Lucas |
| Monitoring | Metrics, dashboards and alerts | Lucas |
| Legal pages | Privacy Policy and Terms of Service | Léo |

## Modules

Major = 2 points, Minor = 1 point. 14 points are required.

| Module | Type | Points | Status | Members |
| --- | --- | --- | --- | --- |
| Frontend and backend frameworks | Major | 2 | Done | All |
| Real-time features with WebSockets | Major | 2 | Done | Léo, Lylah |
| Organization system | Major | 2 | Done | Léo, Frédéric, Lylah |
| Monitoring with Prometheus and Grafana | Major | 2 | Done | Lucas |
| Online payment (module of choice) | Major | 2 | Done | Frédéric, Dusan |
| Advanced 3D graphics with three.js | Major | 2 | Done | Dusan |
| ORM | Minor | 1 | Done | Frédéric |
| OAuth 2.0 with 42 | Minor | 1 | Done | Léo, Lylah |
| Health check, status page and backups | Minor | 1 | Done | Lucas |
| Multiple languages | Minor | 1 | Done | Léo, Dusan |
| GDPR compliance | Minor | 1 | Done | Léo, Dusan |
| Custom design system | Minor | 1 | Done | Dusan |
| Advanced permissions | Major | 2 | Done | Frédéric, Léo, Lylah |
| Analytics dashboard | Major | 2 | Done | Frédéric, Lylah |
| Additional browsers | Minor | 1 | To do | TODO |
| WAF and Vault | Major | 2 | Done | Lucas |

Done: 22 points. Total if everything is finished: 25 points. The subject counts at most 19 (14 required + 5 bonus).

TODO: remove the modules that are not finished before the evaluation.

### Why and how

**Frameworks.** The application has many pages and a large API, so we needed a clear structure. We used React and NestJS.

**WebSockets.** A seat can be taken at any moment, so players and staff must see the change directly. We use Socket.IO with one room per table and one room for the staff of each casino. Changes are sent after they are saved in the database.

**Permissions.** A player, a floor, an owner and an admin do not have the same rights. The backend checks the role on each protected route. Site admins have their own page to search, edit and delete users and change their role. An admin cannot change their own role or delete their own account from this page.

**Organizations.** A casino is an organization with its own staff and tables. Site admins create and delete casinos, owners edit them and manage the members. A user can work in several casinos. A casino cannot be deleted while a player is seated or has an active reservation.

**Monitoring.** We wanted to see quickly if something is wrong. Prometheus collects the metrics of the backend, the database and the machine. Grafana shows them in dashboards, and alert rules are configured.

**ORM.** Prisma handles the queries and the migrations.

**OAuth 2.0.** Students can log in with their 42 account. If the email is already used by another account, the login is refused and the accounts are not linked automatically.

**Health check and backups.** Reservations and payments must not be lost. The database is saved every 24 hours. The restore procedure is in [docs/disaster-recovery.md](docs/disaster-recovery.md).

**Languages.** Casinos receive players from different countries. The texts are in JSON files loaded with i18next, and a selector changes the language. Tests check that every text exists in the three languages.

**Design system.** All pages share the same components (buttons, fields, cards, modals, menus…), colour tokens, typography and icons. They are documented in Storybook.

**3D graphics.** The table page shows the poker table in 3D with three.js. The player sees the free and taken seats and chooses one directly in the scene. The model is made in Blender, exported as a glTF file and displayed with React Three Fiber. Each chair has its own material, so its colour follows the state of the seat in real time, and raycasting finds the chair under the pointer. When the player confirms a seat, GSAP moves the camera from the top view to the chair, with quaternion interpolation for the rotation. The light setup comes from the Blender scene. To keep the page fast, the 3D code is loaded only when a table is opened, and a frame is drawn only when something changes.

**GDPR.** We store personal data, so users can export it, edit it or delete their account. Deleted accounts are anonymized because the casino keeps its reservation history. An email confirms each operation.

**Analytics dashboard.** Casino staff need to follow their reservations and income. The backend computes, for a chosen period (up to 92 days, in casino days from 5 a.m. to 5 a.m.) and optionally one table: totals, income and refunds per day, results per table, reservations per status and the no-show rate. The same data per day can be exported as CSV. When a reservation or a payment changes, the staff of the casino gets a `stats:changed` signal and the page reloads its data. The page shows the totals, a bar chart of the income per day and a chart of the results per table, best table first. A switch changes both charts between amounts and number of reservations, to compare the busiest tables and days with the most profitable ones. Hovering a bar shows its details, which screen readers also read. The charts are plain CSS bars built with the design system tokens, without a chart library, and they adapt to the screen size.

**Additional browsers.** TODO: list the tested browsers and the known limits.

**WAF and Vault.** nginx runs ModSecurity with the OWASP Core Rule Set in blocking mode (paranoia level 2), so attacks get a 403 before they reach the application. The choices, exceptions, tests and limits are in [docs/waf.md](docs/waf.md). The secrets are stored encrypted in HashiCorp Vault, not in the `.env` file. Each service that needs secrets has its own Vault Agent, which can only read the secrets of that service and gives them to it in a file kept in memory. Vault is on its own Docker network and only accepts TLS 1.3. The choices, tests and limits are in [docs/vault.md](docs/vault.md).

### Module of choice: online payment with Stripe

**Why we chose it.** Without payment, a player can book a seat and never come. With the buy-in paid in advance, the reservation is more serious for both sides. No module in the subject covers payments.

**Technical challenges.**

- The payment is handled by Stripe and the reservation is in our database. Signed webhooks keep both up to date.
- Stripe can send the same event several times. Our updates can be repeated without refunding twice.
- A payment can arrive after the reservation has expired. In this case it is refunded automatically.
- If Stripe is down during a refund, a scheduled task tries again every 5 minutes.

**Value for the project.** The player pays when booking, and the casino can follow the payments and refunds. Cancelled reservations and no-shows are refunded.

**Why it is a major module.** It affects the database, the backend, the frontend and Docker. It includes the payment, the refunds, the webhook, the scheduled tasks and the payment history. It is covered by unit and end-to-end tests.

More details are in [docs/payments.md](docs/payments.md).

## Individual Contributions

### Frédéric Ducrot

- Database schema and migrations with Prisma
- Poker tables, seats and reservations on the backend
- Stripe payments, refunds and webhook
- Shared package for the API types
- Admin routes for users and casino deletion
- Statistics routes, CSV export and live signal for the casino dashboard
- Demo data (seed) with 90 days of history

Challenge: two players could book the same seat at the same time. We solved it with a row lock in a transaction and unique indexes in the database.

### Léo Granger

- NestJS project setup and users module
- Authentication, sessions and 42 login on the backend
- Roles, casinos and memberships
- WebSocket on the backend
- Request rate limiting
- GDPR routes and confirmation emails
- Translations
- Privacy Policy and Terms of Service pages

Challenge: Translating the emails. We made one set of email texts per language, and the backend picks the set that matches the language chosen in the frontend.

### Dusan Fama

- Design system and Storybook
- Login and sign up pages
- Lobby, table page with the 3D scene, buy-in panel
- Account page: reservations, QR code, profile, language
- Personal data pages: export and account deletion
- Synchronization between GitHub and Notion

Challenge: building a complete design system by hand, without a library such as Tailwind or Bootstrap. I put the colours, typography and spacing in shared CSS tokens, built every component on top of them and documented them in Storybook.

### Lylah Randrianarijaona

- Frontend routing and mock data
- 42 login on the frontend
- Casino pages: tables, reservations, members, settings
- WebSocket on the frontend
- Live updates on the player pages
- Casino administration page: create and delete casinos
- User administration page: search, pagination, edit and delete users
- Casino statistics page: date and table filters, totals, charts, CSV export, live refresh

Challenge: TODO

### Lucas Debarnot

- Docker setup and Makefile
- nginx and HTTPS
- WAF: ModSecurity and OWASP CRS, exceptions and tests
- GitHub Actions
- Prometheus and Grafana
- Status page, backups and restore
- Vault: server, unsealing, secret generation, one AppRole and one Vault Agent for each service, dedicated network and TLS

Challenge: starting the whole project with a single command, while Vault needs its unseal key after every restart and external secrets (Stripe, 42) that cannot be generated. We solved it with a `vault-init` container that unseals Vault automatically, and placeholder keys that `make vault-secrets` replaces later.

## Known Limitations

- Stripe only works in test mode.
- Emails are kept in Mailpit and are not really sent.
- The password cannot be reset or changed.
- The HTTPS certificate is self-signed, so the browser shows a warning.
- The frontend runs with the Vite development server, not a production build.
- The Vault unseal key is kept on the same machine as Vault: anyone with access to Docker can read it.
- `make backup` saves the database, not the Vault data.
- The WAF only checks the traffic that goes through nginx: Prometheus, Mailpit and the Stripe webhook (through `stripe-cli`) do not.
- More limits are listed in [docs/waf.md](docs/waf.md) and [docs/vault.md](docs/vault.md).

## Resources

### Documentation

- [React](https://react.dev)
- [NestJS](https://docs.nestjs.com)
- [Prisma](https://www.prisma.io/docs)
- [PostgreSQL](https://www.postgresql.org/docs/)
- [Socket.IO](https://socket.io/docs/v4/)
- [Stripe](https://docs.stripe.com)
- [three.js](https://threejs.org/docs/)
- [Docker Compose](https://docs.docker.com/compose/)
- [Prometheus](https://prometheus.io/docs/) and [Grafana](https://grafana.com/docs/)
- [nginx](https://nginx.org/en/docs/)
- [ModSecurity](https://github.com/owasp-modsecurity/ModSecurity), [OWASP Core Rule Set](https://coreruleset.org/docs/) and its [Docker image](https://github.com/coreruleset/modsecurity-crs-docker)
- [HashiCorp Vault](https://developer.hashicorp.com/vault/docs)
- [GitHub Actions](https://docs.github.com/en/actions)
- [42 API](https://api.intra.42.fr/apidoc)
- [GDPR text](https://eur-lex.europa.eu/eli/reg/2016/679/oj)

Our own documentation is in the [docs](docs) folder.

### Use of AI

TODO: each member checks and completes this part.

- **Frédéric**: used Claude to plan tasks, explain concepts, review code, and help write tests and documentation. Such as the fix for demoted admins on the WebSocket.
- **Léo**: used Claude to determine clear "done when" and steps in issues, write integration and end to end tests, debugging after hitting a wall.
- **Dusan**: used Claude to learn and understand complex concepts, to help with the creative part through the Figma and Blender MCP servers, to review code, and to write tests and documentation.
- **Lylah**: TODO
- **Lucas**: used Claude to help write documentation, explain specific cases, write the comments of the ModSecurity exceptions, and as an assistant to review pull requests.
