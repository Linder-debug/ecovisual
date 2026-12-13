FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY server.js ./
COPY lib ./lib
COPY aws ./aws
COPY public ./public
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
