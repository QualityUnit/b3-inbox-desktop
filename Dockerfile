FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY src/team/ src/team/
COPY src/peer/ src/peer/
RUN ./node_modules/.bin/esbuild src/peer/start.ts --bundle --platform=node --target=node24 --outfile=node.cjs

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/node.cjs .
USER node
ENV B3_PEER_CONFIG=/config/peer.json
ENTRYPOINT ["node","/app/node.cjs"]
CMD ["serve"]
