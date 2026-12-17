FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci --ignore-scripts --no-audit --no-fund

COPY apps/server apps/server
COPY packages/shared packages/shared
RUN npm run build --workspace @projeto-chat/server

FROM node:22-alpine AS runtime
ENV NODE_ENV=production PORT=3001 DATA_DIR=/data UPLOAD_DIR=/data/uploads
WORKDIR /app

COPY --from=build /app/package.json ./package.json
COPY --from=build /app/apps/server/package.json ./apps/server/package.json
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/desktop/package.json ./apps/desktop/package.json
COPY --from=build /app/packages/shared ./packages/shared
COPY --from=build /app/node_modules ./node_modules

RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
EXPOSE 3001
CMD ["npm", "run", "start", "--workspace", "@projeto-chat/server"]
