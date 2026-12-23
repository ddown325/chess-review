# chess-review

small site i built to review chess.com games, in the browser, for free and with no
account. type a username, pick a game, and stockfish (wasm, runs locally) grades
every move — blunders, brilliancies, missed mates, traps.

there's a coach that talks out loud while you step through the game. pick a
personality — levy, viktor, maya or plain coach. and if you load a bunch of your
own games first, the site learns your repertoire and tells you what you usually
play in a given spot (it literally reads your old pgns).

what's in there:

- game list with result/time-control filters, opponent search, month browser, newest-games-watcher
- move grades with badges (!! brilliant, ?? blunder, ¿ tricky...), accuracy per player, eval graph + eval bar
- top moves for every position, click "play this" to test an alternative
- explore mode — drag pieces around and the engine answers at the opponent's real elo
- mate-in-N banner with a "show the mate" button
- live name suggestions under the username search
- captured material, clocks, last-move + check highlights, sounds

run it locally:

```bash
node server.mjs
```

open http://localhost:3000 — server.mjs also proxies chess.com api calls so you
don't fight rate limits while developing. the site itself is just the `public/`
folder, so it deploys as-is to github pages.

notes:

- not affiliated with chess.com. game data: chess.com published-data api
- engine: stockfish (wasm build from the stockfish.js project)
- pieces by C. M. L. Burnett, CC BY-SA 3.0 (via lichess)
- analysis is entirely client-side, no games ever get uploaded anywhere
