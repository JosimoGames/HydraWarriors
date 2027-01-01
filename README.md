# Hydra Warriors

An arena game for the browser, on PC and Xbox Edge. One website runs five matches: free-for-all (6 players), arena 2v2 and 3v3, and Skirmish 2v2 and 3v3.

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
- Arena matches last 15 minutes, and the highest level at the end wins (climbs finished count first, and a tie goes to more kills, then fewer deaths). A player can win sooner: the first to stay at level 21, on their third climb, for 3 minutes without dying wins (for their whole team in 2v2 and 3v3). Above level 10, each death costs a level, so dying at 21 starts the 3 minutes over. Change the 3 minutes with `HOLD_SECONDS` in Render's Environment settings. To change the 15 minutes, set `ARENA_MINUTES` in Render's Environment settings. `MATCH_MINUTES` no longer does anything.
- The server trusts each player's browser for hits and movement. That is fine among friends, but it won't stop a determined cheater.

## Try it on your own computer

Install Node 20 or newer, then run `npm install` and `npm start` in this folder and open http://localhost:3000.

## Skirmish (2v2 and 3v3)

A long map with towers, minions, jungle camps, a Basilisk, the Hydra in its pit, and one Titan per side: Pyrax, a beetle of fire, and Solara, a moth of light. There is no time limit: a match ends when a side loses its Titan or surrenders. To add a limit, set the `LANE_MINUTES` environment variable. In every team mode, players can pick Team 1 or Team 2 on the join screen.

## Starting and giving up

Joining a mode puts you in its lobby. Once everyone there has pressed **Ready up** (D-pad down on a controller), you all get 30 seconds to pick characters, and then the match starts. A team can only have one of each character. Anyone who runs out of time gets the character they were looking at, or a free one. Set `PICK_SECONDS` to change that. In team modes, the menu has a **Surrender** button. Everyone on the team has to agree, and a team can hold one vote every 6 minutes. Set `SURRENDER_MINUTES` to change that.

## Everyone's scores and items

In a match, hold **T** to see every player's level, kills, deaths and items. On a controller, press D-pad right to open it, look through it with the left stick, and press D-pad right again to close it.
