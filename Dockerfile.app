# Build frontend
FROM node:20-alpine AS build-frontend
WORKDIR /app/client
COPY client/package*.json ./
RUN npm install
COPY client/ ./
RUN npm run build

# Final runtime image
FROM node:20-alpine
# Install Docker CLI so the backend can orchestrate sandbox containers
RUN apk add --no-cache docker-cli

WORKDIR /app/server
COPY server/package*.json ./
RUN npm install --production

WORKDIR /app
COPY server/ ./server/
COPY --from=build-frontend /app/client/dist ./client/dist

EXPOSE 3001
CMD ["node", "server/index.js"]
