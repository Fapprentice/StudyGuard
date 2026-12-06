FROM node:24-alpine
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
RUN mkdir -p /data && chown -R node:node /data
ENV NODE_ENV=production
USER node
EXPOSE 8787
CMD ["node", "src/server.mjs"]
