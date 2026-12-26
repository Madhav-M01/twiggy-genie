FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node . .
RUN mkdir -p /app/var && chown node:node /app/var
USER node
ENV PORT=3000 TWIGGY_DB=/app/var/twiggy.sqlite
EXPOSE 3000
CMD ["node", "server.mjs"]
