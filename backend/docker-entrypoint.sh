#!/bin/sh
set -eu
# Reject invalid production configuration before modifying the database.
node -e 'require("./dist/src/common/production.config").validateConfig(process.env)'
./node_modules/.bin/prisma migrate deploy
exec node dist/src/main.js
