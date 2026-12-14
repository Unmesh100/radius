.PHONY: help install dev build build-mac-unsigned lint test test-oss docs clean

help:
	@echo "Radius Browser Make targets:"
	@echo "  make install            Install workspace dependencies (pnpm)"
	@echo "  make dev                Launch Radius Browser in dev mode (zero .env)"
	@echo "  make build              Build Radius app bundle (zero .env)"
	@echo "  make build-mac-unsigned Build an unsigned local macOS .dmg"
	@echo "  make lint               Run ESLint and native source lint"
	@echo "  make test               Run Radius unit test suites"
	@echo "  make test-oss           Run OSS default-off & observability checks"
	@echo "  make docs               Start local Mintlify docs preview"
	@echo "  make clean              Remove build outputs"

install:
	pnpm install

dev:
	pnpm dev

build:
	cd radius && pnpm generate:agent-harness-manifests && pnpm build:radius-cli && pnpm exec electron-vite build

build-mac-unsigned:
	cd radius && pnpm build:mac:unsigned

lint:
	cd radius && pnpm lint:eslint && pnpm lint:native

test:
	cd radius && pnpm test

test-oss:
	cd radius && pnpm test:oss && pnpm test:observability

docs:
	pnpm docs:dev

clean:
	rm -rf radius/out radius/dist .turbo
