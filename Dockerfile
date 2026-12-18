FROM oven/bun:1

WORKDIR /app

# Install dependencies first so this layer is cached.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .

# The Prisma config reads DATABASE_URL, but generate does not connect to the database.
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" bun run generate

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

# Apply migrations, load the data (idempotent, a repeat changes nothing), then start the server.
CMD ["sh", "-c", "bun run migrate:deploy && (bun run seed || echo 'seed failed, starting anyway') && bun run start"]
