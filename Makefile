.DEFAULT_GOAL := help
BUN ?= bun

.PHONY: help env-local setup db dev migrate demo test verify
DEMO_EMAIL ?= demo@example.com
DEMO_PASSWORD ?= demo

help:
	@echo "make setup   Install dependencies"
	@echo "make db      Start the development Postgres (compose.yaml)"
	@echo "make migrate Apply database migrations"
	@echo "make dev     Start Postgres, migrate, then run web and worker"
	@echo "make demo    (Re)create the demo account $(DEMO_EMAIL) / $(DEMO_PASSWORD) with made-up applications"
	@echo "make test    Run unit and integration tests (needs the database)"
	@echo "make verify  Type check, lint, format check and tests: run before every commit"

env-local:
	@test -s .env || cp .env.example .env

setup: env-local
	$(BUN) install --frozen-lockfile

db: env-local
	docker compose up -d --wait postgres

migrate: env-local
	$(BUN) --env-file=.env scripts/migrate.ts

# Deletes and recreates the account each time; refuses with NODE_ENV=production (pass --force by hand).
demo: migrate
	$(BUN) --env-file=.env scripts/seed-demo.ts --email "$(DEMO_EMAIL)" --password "$(DEMO_PASSWORD)"

dev: setup db migrate
	$(BUN) --env-file=.env run dev

test:
	$(BUN) run test

verify:
	$(BUN) run verify
