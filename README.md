# Horizon Coast V42

A browser racing game with free roam, a tuning garage, replays and online races for 2–8 drivers. This package runs the game and the multiplayer server together.

## Deploy to Render

1. Extract the archive. Commit its contents to a Git repository with `render.yaml` at the repository root.
2. In the Render dashboard, choose **New → Blueprint** and connect that repository. Review the service settings and deploy.
3. Open the HTTPS URL shown for the web service. To invite friends, choose **Multiplayer → Create room → Copy invite link**.

The Blueprint runs the included tests during the build and starts the Node.js 24 server. Render supplies `PORT`. The health endpoint is `/healthz`; `/api/info` reports game version 42.

## Run locally

Install Node.js 24. In the extracted folder, run `npm start` and open **http://localhost:8080**. Press Ctrl+C in the terminal to stop the server. Run `npm test` to check the game page, LAN download and multiplayer API.

For a home-network game, extract the included `horizon-coast-lan.zip` and follow its `README.txt`. It shows how to find an address other devices can use.

## First drive

Choose **Free roam** to start driving. On your first outing the tutorial guides you through accelerating, steering, braking and boosting. It advances when you perform each action and shows touch instructions when the pedals are active. Choose **Skip** to dismiss it. Select **Driving tutorial** from the free-roam menu to start again.

## Saved progress and rooms

Garage builds, personal paint colors, best times and tutorial progress are saved in the current browser for the address where you play. Switching browsers or using a different site address gives you a separate set of saves.

The Node.js server holds multiplayer rooms in memory. Run one instance for this setup. A restart or redeploy ends current rooms; players can then create a new room.

## Festival career

Open **Festival career** in the Races section of the main menu. The first event is a sprint. Each event has three goals worth one star each. Earn the first star to open the next event. New stars pay credits once. Use the **Cars** tab to buy a car for the career or switch between cars you own. Free-roam builds are kept separately. Career records and credits are saved in the browser on the current site.

## Explore the new roads

Open **Region map**, select **Tideway Terminal**, **Breakwater Market** or **Signal Rise**, then set a route or start driving there. Tideway Road goes under Arrow Bridge to the docks. Breakwater Drive passes the market and service station in Azure Port. Signal Rise is a mountain road between Highridge and Silver Pass.

## Author credit

The independent script `watermark.js` displays “Made by Mark Pridachin”. The server attaches it when loading a replacement game page. To change the credit, edit this file and restart the server.
