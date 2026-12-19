# Provisional evaluator container base image; pin by digest before real use.
FROM oven/bun:1

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /evaluator
COPY evaluate.ts /evaluator/evaluate.ts

ENTRYPOINT ["bun", "/evaluator/evaluate.ts"]
