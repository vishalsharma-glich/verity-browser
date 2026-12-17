FROM node:24-bookworm

WORKDIR /app

# Install Node.js dependencies
COPY package*.json ./
RUN npm install

# Install browser system dependencies
RUN npx playwright install-deps chromium

# Install Playwright's Chrome Beta
RUN npx playwright install chrome-beta

# Copy application
COPY . .

ENV NODE_ENV=production

CMD ["npm", "start"]
