# carom-scoreboard

Phone-first scoreboard for carom billiards (three-cushion, one-cushion, straight rail…).
The interface is in Spanish. It is a single static page (`public/index.html`) with no
dependencies, plus a small service worker so the page still reloads if the server drops.

## Features

- Asks for both players' names (white ball / yellow ball) and who breaks before the game starts.
- Big **+1 carambola** button for the player at the table, **Fallo** to end the inning,
  **Deshacer** (undo) and a **−1** correction per player.
- Target score (10–50 or any number), optional innings limit, and equal innings:
  if the player who broke reaches the target, the opponent gets one last inning.
- Innings, current run, high run, average and the run of every inning.
- Game-over summary, rematch (the other player breaks) and a head-to-head history.
- Everything is stored in the browser's `localStorage`: reloading never loses the game.
- Keeps the screen awake while scoring (needs HTTPS).

## Running it

Serve the `public/` folder with any static web server and open it on the phone, for example:

```bash
python3 -m http.server 8091 --directory public
```

Then open `http://<your-computer>:8091/` from a phone on the same network or tailnet.
Over plain HTTP everything works except keeping the screen awake and the offline cache,
which browsers only allow on HTTPS (for example behind `tailscale serve` or any static host).

## License

[MIT](LICENSE)
