# START HERE: Run SOLANA 100X HUNTER on a computer (free)

Total time: about 30–45 minutes. Everything here is free.
The bot only runs **while that computer is on and awake**. If you close the laptop, alerts stop and start again when you reopen it.

---

## Before you sit down (do these on your iPhone)

1. **Telegram bot.** In Telegram, open **@BotFather**, send `/newbot`, name it `SOLANA 100X HUNTER`, and give it a username ending in `bot`. Save the **token** it gives you (in Notes, for example). Never share it.
2. **Your Telegram ID.** Open **@userinfobot**, tap Start, and save the **Id** number.
3. **Helius key (optional, free).** Go to dashboard.helius.dev, sign up, and save your API key.
4. **Get the zip onto the computer.** Email it to yourself, use iCloud Drive (open icloud.com on the computer), or AirDrop it to a Mac.

---

## On the computer

### Step 1: Install Docker Desktop
- Go to **docker.com/products/docker-desktop**, download it for your system (Windows or Mac), and install it.
- On Windows, accept everything the installer asks for (including "WSL"), then restart if it asks.
- Open Docker Desktop and wait until it says it is **running** (green). You can skip creating an account.

### Step 2: Unzip the project
- Unzip `solana-100x-hunter.zip` somewhere easy, such as your Desktop.
- You should now have a folder called `solana-100x-hunter`.

### Step 3: Create your settings file
- In that folder, find `.env.example`. On a Mac it may be hidden: press **Cmd + Shift + .** to show hidden files.
- Make a copy of it and name the copy exactly **`.env`** (with the dot, and no `.txt` on the end).
  - **Windows tip:** in File Explorer, open View, then Show, then turn on "File name extensions", so you can see whether it accidentally became `.env.txt`.
- Open `.env` with Notepad (Windows) or TextEdit (Mac) and fill in these lines:

```
TELEGRAM_BOT_TOKEN=paste-your-botfather-token
TELEGRAM_ALLOWED_USER_ID=your-id-number
TELEGRAM_ALERT_CHAT_ID=your-id-number
HELIUS_API_KEY=paste-helius-key-or-leave-empty
DASHBOARD_TOKEN=make-up-any-long-password
POSTGRES_PASSWORD=make-up-another-long-password
```

- Leave everything else as it is. Save and close.

### Step 4: Start it
- **Windows:** open the `solana-100x-hunter` folder, click the address bar at the top, type `cmd`, and press Enter. A black window opens.
- **Mac:** open the Terminal app, type `cd `, drag the folder into the window, and press Enter.
- Type this and press Enter:

```
docker compose up -d --build
```

- The first time takes 3–10 minutes. It's done when it prints lines ending in **Started** or **Running**.

### Step 5: Check that it works
1. In Telegram, open your new bot and send `/start`. It should reply "Activated".
2. Send `/scan`, wait about 5 minutes, then send `/top`.
3. Optionally, open the dashboard in the computer's browser: **http://localhost:8080/?token=YOUR_DASHBOARD_TOKEN**

---

## Everyday use
- **Stop it:** in the same window, run `docker compose stop`
- **Start it again:** `docker compose start` (Docker Desktop must be open)
- **See what it's doing:** `docker compose logs -f hunter` (press Ctrl + C to stop watching)
- **Stop alerts quickly from your phone:** send `/settings set alertsPaused true` to the bot
- **Keep the laptop awake:** in its power settings, set sleep to "Never" while plugged in.

## What to expect
- In the first days you'll see **few or no opportunity alerts**. That's normal: the smart-money history starts empty, and the system won't invent evidence.
- Use `/top`, `/details MINT` and `/risk` on your phone anytime the computer is running.
- The bot only researches. It **never buys or sells**, and it never needs your wallet or seed phrase. Never type those anywhere.

## If something goes wrong
- **"docker: command not found" or "cannot connect":** Docker Desktop isn't open or running yet. Open it, wait for green, and try again.
- **"Set POSTGRES_PASSWORD":** your `.env` is missing that line, or the file is named `.env.txt`.
- **The bot doesn't answer:** the token or ID in `.env` is wrong. Fix it, then run `docker compose up -d` again.
- For anything else, copy the error text and paste it to Claude.
