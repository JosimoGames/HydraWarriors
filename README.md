# Hydra Warriors

An arena game for the browser, on PC and Xbox Edge. One website runs three matches: free-for-all (6 players), 2v2 and 3v3.

## Put it online

1. On GitHub, make a new repository. Choose **Add file > Upload files** and drop in every file from this folder: `index.html`, `server.js`, `package.json`, `render.yaml` and `README.md`. Keep them at the top level, not inside a folder. Commit.
2. On Render, choose **New > Blueprint**, connect GitHub and pick that repository. Render reads `render.yaml` and fills in the rest. Approve it.
3. When it says Live, open the `onrender.com` address it gives you. Share that address with your friends.

If you would rather use **New > Web Service**: runtime Node, build command `npm install`, start command `npm start`, plan Free.

## Xbox controller

Edge on Xbox uses the controller as a mouse until you switch it. With the game open, hold the **Menu** button, choose **Use game controls**, and press A. The game shows these steps until your controller is working.

## Good to know

- It must be a Web Service. A Static Site or GitHub Pages can show the game but can't run the server.
- On the free plan the server sleeps after 15 minutes with nobody on it. The next visit takes about a minute to load.
- Run one instance only. The matches live in memory, so restarting or redeploying ends any match in progress.
- Match length: change `MATCH_MINUTES` in Render's Environment settings (12 by default).
- The server trusts each player's browser for hits and movement. That is fine among friends, but it won't stop a determined cheater.

## Try it on your own computer

Install Node 20 or newer, then run `npm install` and `npm start` in this folder and open http://localhost:3000.
