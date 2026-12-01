FROM node:22-alpine AS build
WORKDIR /app

COPY . .
RUN npm ci
RUN npm run build:payments-api
RUN npm prune --omit=dev

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
ENV PORT=8081
WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/payments-api/package.json ./apps/payments-api/package.json
COPY --from=build /app/apps/payments-api/dist ./apps/payments-api/dist
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist

EXPOSE 8081
CMD ["node", "apps/payments-api/dist/server.js"]
