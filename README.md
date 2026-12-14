# ABH Student Library Bot

A Telegram bot for students in the Artificial Intelligence Systems program. It organizes course materials by academic year and subject and sends selected documents in Telegram.

- Browse materials by year and subject.
- View the credit information available in the bot.
- Add, organize, and remove materials through administrator controls.

The bot runs as a Cloudflare Worker and uses Cloudflare D1 to store its catalog.

| File | Purpose |
| --- | --- |
| `worker.js` | Handles Telegram updates and catalog operations |
| `wrangler.toml` | Configures the Worker and its `DB` binding |
| `setup.mjs` | Initializes an empty catalog and registers the Telegram webhook |
| `.gitignore` | Excludes local secrets and database files |

## Run your own copy

Use Node.js 22+, a Cloudflare account, and a bot created through [@BotFather](https://t.me/BotFather). Use a bot and D1 database dedicated to this deployment. Registering a webhook replaces the current webhook for that bot.

1. Sign in to Cloudflare and create a D1 database.

   ```sh
   npx wrangler login
   npx wrangler d1 create abh-student-library
   ```

2. In `wrangler.toml`, replace `REPLACE_WITH_YOUR_D1_UUID` with the created database ID. Keep the binding name `DB`.
3. Deploy the Worker and enter the Telegram bot token when Wrangler prompts for the secret.

   ```sh
   npx wrangler deploy
   npx wrangler secret put BOT_TOKEN
   ```

4. Create a local `.env` file with the token, your deployed Worker's URL, and your numeric Telegram user ID. Use the numeric ID of the account that will manage the catalog.

   ```dotenv
   BOT_TOKEN=YOUR_BOT_TOKEN
   WORKER_URL=https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev
   TELEGRAM_OWNER_ID=YOUR_NUMERIC_TELEGRAM_USER_ID
   ```

5. Initialize the catalog and register the webhook.

   ```sh
   node --env-file=.env setup.mjs
   ```

6. Open the bot in Telegram and send `/start`. To add material as the administrator, send `/add` followed by a subject name, select its year, and send a document as a Telegram file. Use `/delete` to open the removal menu.

The catalog starts empty. The setup script creates its tables automatically. Keep the Telegram token in your Worker secret and local `.env` file.

[Cloudflare D1 configuration](https://developers.cloudflare.com/workers/wrangler/configuration/#d1-databases) · [Telegram Bot API](https://core.telegram.org/bots/api)
