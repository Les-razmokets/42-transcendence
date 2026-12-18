# Project name
NAME = transcendence

# Directories
BACKDIR = backend

# Commands
COMPOSE = docker compose
DB_URL = postgresql://$$(grep '^POSTGRES_USER=' .env | cut -d'=' -f2-):$$($(COMPOSE) exec -T vault-agent-db cat /tmpfs/db_password)@127.0.0.1:5432/$$(grep '^POSTGRES_DB=' .env | cut -d'=' -f2-)
PRISMA = export DATABASE_URL="$(DB_URL)" && cd $(BACKDIR) && npx prisma
TESTBACK = docker compose run --build --rm backend npm test && docker compose run --rm backend npm run test:e2e
TESTFRONT = docker compose run --build --rm frontend npm test -- --run
SEED = $(COMPOSE) exec -T db sh -c 'psql -U "$$POSTGRES_USER" -d "$$POSTGRES_DB" -v ON_ERROR_STOP=1' < backend/prisma/seed/seed_dev.sql
BACKUP = tmp=$$(mktemp backups/en_cours.XXXXXX) && $(COMPOSE) exec -T db sh -c 'pg_dump -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"' > "$$tmp" && mv "$$tmp" ./backups/mydatabase_$$(date -u +%Y%m%d_%H%M%S).bak
ROOTLESS := $(findstring rootless,$(shell docker info -f '{{.SecurityOptions}}' 2>/dev/null))
VAULT_SECRETS = $(COMPOSE) exec vault-init sh /vault/script/vault-secrets.sh
CHECK_SECRETS = $(COMPOSE) exec -T backend sh -c 'tr "\0" "\n" < /proc/1/environ | grep -q run_make_vault_secrets' && echo "$(YELLOW)⚠️  Stripe and 42 keys are placeholders: run 'make vault-secrets'$(RESET)" || true

ifneq ($(ROOTLESS),)
export HOST_UID := 0
export HOST_GID := 0
else
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)
endif


# Colors
GREEN = \033[0;32m
CYAN = \033[0;36m
YELLOW = \033[0;33m
RED = \033[0;31m
RESET = \033[0m

define spin
	@printf "$(CYAN)$(1)$(RESET)  "; \
	log=$$(mktemp); \
	( $(2) ) > $$log 2>&1 & pid=$$!; \
	while kill -0 $$pid 2>/dev/null; do \
		for f in ⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏; do \
			printf "\b$$f"; sleep 0.08; \
			kill -0 $$pid 2>/dev/null || break; \
		done; \
	done; \
	wait $$pid; rc=$$?; \
	if [ $$rc -eq 0 ]; then \
		printf "\b$(GREEN)✓$(RESET)\n"; rm -f $$log; \
	else \
		printf "\b$(RED)✗$(RESET)\n"; cat $$log; rm -f $$log; exit $$rc; \
	fi
endef

# Rules
all: up
	@echo "$(GREEN)🎉 $(NAME) ready! 🎉$(RESET)"
	@$(CHECK_SECRETS)

$(BACKDIR)/node_modules: $(BACKDIR)/package-lock.json
	$(call spin,📦 Installing backend dependencies...,npm ci --prefix $(BACKDIR))

# Verifie que la version de Node correspond a backend/.nvmrc
check-node:
	@required=$$(cat $(BACKDIR)/.nvmrc); \
	current=$$(node -p "process.versions.node.split('.')[0]"); \
	if [ "$$current" != "$$required" ]; then \
		echo "$(RED)✗ Node $$required requis, version actuelle : $$(node -v)$(RESET)"; \
		echo "$(YELLOW)→ cd $(BACKDIR) && nvm install && nvm use$(RESET)"; \
		exit 1; \
	fi

# Genere le client Prisma (src/generated/prisma, non versionne)
generate:
	$(call spin,⚙️  Generating Prisma client...,$(PRISMA) generate)

up:
	@mkdir -p backups && chmod 700 backups
	$(call spin,🐳 Starting containers...,$(COMPOSE) up -d --build --wait)

down:
	$(call spin,🛑 Stopping containers...,$(COMPOSE) down)

ps:
	@$(COMPOSE) ps

logs:
	@$(COMPOSE) logs -f

# Applique les migrations existantes (non interactif)
deploy:
	$(call spin,🗄️  Applying migrations...,$(PRISMA) migrate deploy)

vault-secrets:
	@$(VAULT_SECRETS)
	$(call spin,🐳 Restarting container backend & stripe..., $(COMPOSE) stop backend stripe-cli vault-agent-backend vault-agent-stripe-cli \
	 && $(COMPOSE) up -d --wait )
	@$(CHECK_SECRETS)

testback:
	@$(TESTBACK)

testfront:
	@$(TESTFRONT)

test: testback testfront

backup:
	@mkdir -p backups && chmod 700 backups
	@$(BACKUP) || { echo "$(RED)✗ Backup failed (see error above)$(RESET)"; exit 1; }

restore:
	@./scripts/db/restore.sh "$(file)"

seed:
	@$(SEED)

# Cree une nouvelle migration : make migrate name=add_casino
migrate:
	@$(PRISMA) migrate dev $(if $(name),--name $(name))

studio:
	@$(PRISMA) studio

clean: down

# ⚠️ Supprime aussi le volume : toutes les donnees de la base sont perdues
fclean:
	$(call spin,🧨 Removing containers and volumes...,$(COMPOSE) down -v --remove-orphans)
	@echo "$(CYAN)✓ Database volume removed$(RESET)"

re: fclean all

help:
	@echo "$(CYAN)═══════════════════════════════════════════════════════$(RESET)"
	@echo "$(GREEN)  Transcendence Makefile - Available targets$(RESET)"
	@echo "$(CYAN)═══════════════════════════════════════════════════════$(RESET)"
	@echo "  $(YELLOW)all$(RESET)             - Check Node, install deps, generate client, start containers, apply migrations"
	@echo "  $(YELLOW)up$(RESET)              - Start containers (waits for healthy)"
	@echo "  $(YELLOW)down$(RESET)            - Stop containers"
	@echo "  $(YELLOW)backup$(RESET)          - Save the current states of db"
	@echo "  $(YELLOW)restore$(RESET)         - Restore the latest database backup (file=<dump> to choose one)"
	@echo "  $(YELLOW)seed$(RESET)            - Test with fake data"
	@echo "  $(YELLOW)ps$(RESET)              - Show containers status"
	@echo "  $(YELLOW)logs$(RESET)            - Follow containers logs"
	@echo "  $(YELLOW)deploy$(RESET)          - Apply existing migrations"
	@echo "  $(YELLOW)migrate$(RESET)         - Create a migration (name=<migration_name>)"
	@echo "  $(YELLOW)studio$(RESET)          - Open Prisma Studio"
	@echo "  $(YELLOW)vault-secrets$(RESET)   - create secrets for vault"
	@echo "  $(YELLOW)testback$(RESET)        - Run test backend"
	@echo "  $(YELLOW)testfront$(RESET)       - Run test frontend"
	@echo "  $(YELLOW)test$(RESET)            - Run test front & back"
	@echo "  $(YELLOW)clean$(RESET)           - Same as down"
	@echo "  $(YELLOW)fclean$(RESET)          - Stop containers and DELETE database volume"
	@echo "  $(YELLOW)re$(RESET)              - fclean + all"
	@echo "  $(YELLOW)help$(RESET)            - Show this help message"
	@echo "$(CYAN)═══════════════════════════════════════════════════════$(RESET)"

.PHONY: all up down ps logs deploy migrate studio clean fclean re help testback testfront test seed backup restore vault-secrets
