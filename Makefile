.PHONY: setup test coverage mutation mutation-coverage soak retention

setup:
	npm run setup

test:
	npm test

coverage:
	npm run test:coverage

mutation:
	npm run test:mutation

mutation-coverage:
	npm run test:mutation:coverage

soak:
	npm run test:soak

retention:
	npm run test:retention
