# Alpha HUD

Fullscreen velomobile dashboard for a phone in landscape (made for a Galaxy S23+ in Chrome).

## Put it online (once, about 10 minutes)
Bluetooth, GPS and offline mode only work from an https address, so the app needs hosting. GitHub Pages is free:
1. Make a free account at github.com.
2. Create a new public repository, for example `alpha-hud`.
3. On the repository page choose "uploading an existing file" and drag in everything inside this folder (index.html, sw.js, manifest.webmanifest and the js, data and icons folders). Commit.
4. Settings → Pages → Source: "Deploy from a branch", branch `main`, folder `/ (root)`. Save.
5. After a minute the app is at https://YOURNAME.github.io/alpha-hud/

## On the phone
1. Open that address in Chrome, allow location.
2. Chrome menu → "Add to home screen" → Install. Start it from the icon: it opens fullscreen in landscape.
3. On the start screen tap each sensor tile to pair it over Bluetooth. Keep the Garmin on ANT+ for the pedals and strap, so the phone can have the Bluetooth link.
4. Menu → Offline map → Download map (on wifi) so the map works without mobile data.

## Use
- Swipe left or right: Commute → Map → Intervals.
- Press and hold anywhere: menu (targets, interval set, sensors, finish ride, demo).
- Laps split by themselves at Netekanaal, Viersel, Albertkanaal and Haven, with the live difference to your best lap. Off the commute it laps every 5 km; tap the lap card for a manual lap.
- The ride timer starts when you roll and the ride finishes by itself when you stop at the end of the commute.
- "Demo ride" on the start screen plays back the morning ride of 4 December at 10× speed.

Map data: OpenFreeMap © OpenMapTiles, data from OpenStreetMap contributors.
