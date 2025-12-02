FROM node:16-alpine

WORKDIR /srv/opensso

COPY package*.json ./

RUN npm install

COPY . ./

EXPOSE 3000