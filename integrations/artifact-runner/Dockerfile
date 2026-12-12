FROM node:24-bookworm-slim AS dependencies
WORKDIR /template
COPY template/package.json template/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund --cache /package-cache

FROM node:24-bookworm-slim
COPY --from=dependencies /package-cache /opt/devharbour/npm-cache
COPY --from=dependencies /template/node_modules /opt/devharbour/template/node_modules
COPY template /opt/devharbour/template
COPY draft.mjs snapshot.mjs source-policy.mjs /opt/devharbour/
RUN install -d -o node -g node /app /source /output /run/devharbour-secrets
WORKDIR /app
ENV NPM_CONFIG_OFFLINE=true
USER node
