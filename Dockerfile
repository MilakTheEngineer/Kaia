FROM node:24-alpine
WORKDIR /app
COPY --chown=node:node package.json server.js builds.js build-protocol.js release-version.js ./
COPY --chown=node:node public ./public
ENV NODE_ENV=production
USER node
CMD ["node", "server.js"]
