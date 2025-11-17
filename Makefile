.PHONY: build run run-detached

build:
	@docker build --pull -t final-proj-socket-microservice .

run:
	@docker run -p 4000:4000 final-proj-socket-microservice

run-detached:
	@docker run -d -p 4000:4000 final-proj-socket-microservice