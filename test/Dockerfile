# Same image as the test server, so pg_dump matches its version.
FROM postgres:16-alpine
RUN apk add --no-cache nodejs yarn mongodb-tools
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --ignore-scripts --network-timeout 100000
COPY tsconfig.json ./
COPY src ./src
RUN yarn build
COPY test ./test
ENTRYPOINT []
CMD ["node", "--test", "test/roundtrip.test.mts"]
