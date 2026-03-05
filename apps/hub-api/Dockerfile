FROM node:22-alpine
WORKDIR /app
COPY hub-api.mjs /app/hub-api.mjs
COPY shared/jwksVerifier.mjs /shared/jwksVerifier.mjs
EXPOSE 3001
CMD ["node", "/app/hub-api.mjs"]
