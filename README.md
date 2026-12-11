# Blood on the Clocktower

**[Play Blood on the Clocktower](https://arghya314.github.io/blood-on-the-clocktower-video/)**

An unofficial browser tabletop with voice and video for friends playing with a human Storyteller. Bring your own script. Each player has a private character card and can message the Storyteller, nominate, and vote from their seat.

## Start a table

1. The Storyteller chooses **Create table**, enters a name, and shares the six-character code or invite link with the group. Keep the Storyteller’s original tab open and the device awake during play.
2. Players open the invitation or choose **Join with code**, enter the code and their name, and take a seat.
3. The Storyteller loads the group’s script, chooses characters for the game, and deals them. Each player reveals their own character privately.
4. Select **Join call** to listen and watch. The microphone and camera start off. Choose **Turn on mic** or **Turn on camera** and grant browser access to the device you want to share. Use **Leave call** to disconnect your media. The app does not record audio or video.

To return after a refresh, use the same browser and device. The Storyteller’s browser stores game state, and players’ browsers store their own seat credentials. Refreshing the host’s original tab can restore the table after a disconnection. Clearing site data removes local recovery information.

## Daytime conversation rooms

1. During daytime discussion, a player can select **Conversation rooms → Create room**, name the room, set its capacity, and invite one or more players. The capacity includes the creator. You can invite more people than there are seats, and invitees can enter while a seat is free.
2. Everyone at the table can see the room directory, including each room’s capacity, the people inside, and the invitees. Select **Review invitation** to see these details, then **Join room** or **Decline invitation**. Accepting moves you from your current conversation to the new one. **Return to town** takes you back to the square.
3. The Storyteller can select **Observe silently** to watch and listen without appearing in the room’s participant list, or **Enter openly** to join visibly. **Recall everyone** starts a ten-second countdown when conversation rooms are open. At zero, those rooms close and everyone returns to the town square.

## Connections

GitHub Pages serves the static site. Live tables connect through the public Itty Sockets relay for encrypted game updates. The invite link includes the Storyteller’s identity fingerprint. Joining by code trusts the first Storyteller reached for that code and saves its fingerprint for reconnects. Keep codes and invites within your group. [Itty Sockets](https://ittysockets.com/)

The optional audio and video call uses WebRTC through the bundled VDO.Ninja SDK and is available to participants aged 16 or older under the service’s terms. Calls need network access to its signaling service and, on some networks, a TURN relay. The media service provides its own connection options. If you have a TURN server, you can enter its address and credentials under **How to play → Connection settings**. These settings stay in the current browser tab. [VDO.Ninja terms](https://docs.vdo.ninja/help/privacy-and-security-details/vdo.ninja-terms-of-service) · [VDO.Ninja privacy policy](https://docs.vdo.ninja/help/privacy-and-security-details/vdo.ninja-privacy-policy)

## Host a copy

Publish the contents of `docs/` on an HTTPS static web host. For GitHub Pages, use a separate repository such as `blood-on-the-clocktower-video`, include the entire `docs/` directory and its bundled files, and select **Settings → Pages → Deploy from a branch → /docs**. Each deployment has its own rooms and browser storage.

[GitHub Pages publishing sources](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## Development

Serve the static files locally, for example with `python -m http.server 8000 --directory docs`, and open `http://localhost:8000/`. Use a second browser profile to try a separate player seat. Run `npm test` with Node.js 22 or later for the automated checks.

## Bundled software

- The integrated call uses the VDO.Ninja SDK, version 1.6.2, under the Mozilla Public License 2.0. [Attribution](docs/vendor/vdo/NOTICE) · [License](docs/vendor/vdo/LICENSE)
- The direct game connection transport uses PeerJS under the MIT License. [License and attribution](docs/vendor/peerjs-LICENSE.txt)
