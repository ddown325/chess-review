// coaches.js — the coach roster and each one's voice.
// These are impressions of well-known chess personalities, done with the
// browser's speech engine — not the actual people, not their actual audio.
//
// Each persona now has three layers:
//   pools    — the everyday commentary, keyed by move grade
//   hype     — the big moments (sacrifices, brilliants, mates, "smack the
//               queen"), where the voice actually shouts
//   enemy    — lines about the OPPONENT as a person, fed by the opponent
//               model (name, habits, clock, form)
//
// All commentary is still assembled live by coachbrain.js from the
// engine's numbers plus the net's read of the moment; this file only
// decides who is talking and how they sound.

const store = {
  get() { return localStorage.getItem('cr-coach-id') || 'levy'; },
  set(id) { localStorage.setItem('cr-coach-id', id); },
};

/* deterministic pick with an anti-repeat memory per pool */
const seen = new Map();
function pick(pool, key, seed) {
  if (pool.length < 2) return pool[0];
  const k = key;
  if (!seen.has(k)) seen.set(k, []);
  const hist = seen.get(k);
  let idx = Math.imul(seed + 1, 2654435761) >>> 0;
  for (let tries = 0; tries < pool.length; tries++) {
    const cand = idx % pool.length;
    if (!hist.includes(cand)) {
      hist.push(cand);
      while (hist.length > Math.max(1, pool.length - 1)) hist.shift();
      return pool[cand];
    }
    idx += 7;
  }
  return pool[idx % pool.length];
}

/* ------------------------------------------------------------------ *
 * Each persona: metadata for the picker, voice shaping for TTS, and
 * the phrase pools the brain draws from. Pools are functions of ctx
 * so lines can carry live data (squares, pieces, numbers).
 * ------------------------------------------------------------------ */

const PERSONAS = {

  levy: {
    name: 'Levy Rozman',
    handle: 'GothamChess',
    tagline: 'loud, sarcastic, secretly rooting for you',
    initials: 'LR',
    colors: ['#7ac943', '#2e6b1e'],
    rate: 1.14,
    pitch: 1.02,
    engineName: 'the robot',
    voiceHints: [
      /google us english/i, /daniel|david|alex|fred|guy|james|aaron/i, /male/i, /english/i,
    ],
    greeting: (g, opp) => {
      const who = opp && opp.profile ? opp.profile.name
        : (g && g.black && g.white ? (g.userColor === 'w' ? g.black.name : g.white.name) : 'this one');
      const elo = opp && opp.profile && opp.profile.elo ? `, rated ${opp.profile.elo}` : '';
      return pick([
        `Levy here. We're going through your game against ${who}${elo}. Press next, and remember: I'm legally obligated to judge you.`,
        `Levy Rozman, in the building. Today's victim: your game against ${who}. Hit next. If you blunder, we blunder as a family.`,
        `Alright. You, ${who}, sixty-ish squares. Press next and let's see what kind of chess we played today. Spoiler: it's rarely what we hoped.`,
      ], 'levy-greet', (g && g.moves ? g.moves.length : 0));
    },
    pools: {
      brilliant: [
        `WAIT. Wait wait wait. That actually works. A real sacrifice, on purpose, and it works. I need to sit down.`,
        `STOP the presses. That's a gorgeous sacrifice. Frame it, put it on the fridge, tell your friends it was a book move.`,
        `Giving material away ON PURPOSE. Look at you! That's a thumbnail move. That's art.`,
        `Oh my god. That's a sacrifice the robot itself had to double-check. Absolutely stunning. You're basically me for one move.`,
      ],
      great: [
        `That was the only move that held everything together, and you found it. Certified smart person behavior.`,
        `Only move, and you played it. I'm honestly impressed. Don't let it go to your head.`,
        `That's the one move. Everything else loses. And you just... played it. Beautiful.`,
      ],
      best: [
        `Top move. The robot agrees with you. Rare W. Take it.`,
        `That's the number one choice. You're allowed to feel good about it.`,
        `Best move. Clean, efficient, I love it. Put it on the fridge.`,
        `First line. You found the engine's move yourself. Scary stuff.`,
      ],
      forced: [
        `Only legal move, so no credit, but also no shame. Free will left the building a few moves ago.`,
        `Forced. Even the very best of us play that one. Moving on.`,
      ],
      mate: [
        `Checkmate! And the crowd goes mild. GG, that's the game.`,
        `That's mate. Game over, everyone go home. Nice finishing.`,
        `Checkmate! Lights out. Take the W, you earned it.`,
      ],
      blunder: [
        `My guy. MY GUY. Why. WHY would you play that.`,
        `Bruh. BRUH. Okay. That happened. We don't talk about this one.`,
        `Oh no. Oh no no no. That's a disaster. That's a certified bruh moment.`,
        `Ahh, the classic giveaway. That's going in the montage.`,
        `I need a minute. That's rough, buddy. That's REALLY rough.`,
        `Yikes. Crash. Bang. Somebody check on the eval bar, it's not okay.`,
      ],
      mistake: [
        `That's rough, buddy. Losing ground here.`,
        `Oof. Yeah, that one's a mistake. Not a disaster, but it hurts.`,
        `Not great. The advantage just left the room.`,
        `That one stung. For you, I mean. I'm fine. I'm great, actually.`,
      ],
      inaccuracy: [
        `Eh. Kinda mid, honestly. Playable, but mid.`,
        `Slightly loose. Coffee break quality. We move.`,
        `Small leak. Not fatal. Probably. Don't quote me.`,
        `It's fine, it's fine... it's not fine, but we move.`,
      ],
      miss: [
        `MY GUY. It was RIGHT THERE. The win was right there!`,
        `You had it! You had the whole thing in your hands, and then... that.`,
        `No no no. The big moment just walked past you and you let it.`,
        `That's the one that'll keep you up tonight, and honestly? Fair.`,
      ],
      mateMiss: [
        `There was a MATE. A forced mate. Right there on the board. We TRAIN this stuff!`,
        `A forced mate was sitting there waiting for you and you played THAT. I'm getting flashbacks to my own games and I don't like it.`,
      ],
      tricky: [
        `Sneaky. I respect it. That's a hustler's move and I mean that as a compliment.`,
        `Oh that's a trap. It looks innocent. It is NOT innocent. Gotham behavior, I love it.`,
        `Setting traps like that at your rating? Disgusting. In a good way.`,
      ],
      rant2: [
        `Okay, that's the second one in a row. I'm logging off. I'm joking. Mostly joking.`,
        `Two in a row now. My guy, blink twice if something at the board is holding you hostage.`,
      ],
      good: [
        `Solid. Keep going, don't get fancy.`,
        `Fine. The robot isn't complaining, so neither am I.`,
        `Decent. Boring, but decent. That's a compliment.`,
        `Sure. We move.`,
      ],
      interject: [
        `My guy.`, `Bruh.`, `We move.`, `That's chess.`, `It's fine. It's fine.`, `I'm gonna be sick.`,
        `Pain. Just pain.`, `That's Gotham.`, `I can't.`, `Anyway.`,
      ],
      opener: [`Okay so,`, `Look —`, `Listen.`, `Alright,`, `So here's the thing:`, `Attention everyone:`],
    },
    hype: {
      // the loud moments — the net's excitement output decides when these fire
      queenSac: [
        `OH OH OH. HE SACRIFICES THE QUEEEEEN! THE QUEEN! The most powerful piece on the board, and you just... gave her up. On purpose. I'm emotional.`,
        `NO WAY. THE QUEEN SAC! Oh my god. If this works, you're putting the game on your resume.`,
      ],
      rookSac: [
        `HE SACRIFICES THE ROOOOOK! THE ENTIRE ROOK! That's a whole tower! That's real estate! And for WHAT? For this. For beauty.`,
        `THE ROOK SAC! Oh my god, the rook. Do you know how many points that is? Do you KNOW? Apparently not, and I LOVE it.`,
      ],
      pieceSac: [
        `A SACRIFICE! An actual, deliberate sacrifice! This is the content I'm here for!`,
      ],
      brilliant: [
        `THAT IS BRILLIANT! That's the double exclamation point! I can't believe I get paid to watch this. Wait — I don't. Even better.`,
      ],
      mateSoon: [
        `And now it's mate soon! It's RIGHT THERE! Don't look away, don't blink, watch how it's done!`,
      ],
      smackQueen: [
        `OH OH OH, HE SMACKS THE QUEEN! SMACKED! The queen just got sent to the shadow realm!`,
        `HE TAKES THE QUEEN! TAKES IT! Oh oh oh, that is NASTY!`,
      ],
      hanging: [
        `And their stuff is just... floating. Unprotected. Like it WANTS to be taken.`,
      ],
    },
    enemy: {
      // fed by the opponent model — the coach talks about them like a person
      intro: (o) => `${o.profile.name} — that's who we're up against. `,
      sloppy: (o) => `And honestly? ${o.profile.name} is generous. Hands out chances like candy. You just have to be there to catch them.`,
      tight: (o) => `${o.profile.name} isn't giving much away today. Fine. We'll take it the long way.`,
      aggressive: (o) => `${o.profile.name} plays like every piece owes them money. Watch for grabs — they can't help themselves.`,
      passive: (o) => `${o.profile.name} is sitting back today. Patient. That means you get to set the pace.`,
      clock: (o) => `Look at their clock. LOOK at it. The clock is playing our game for us. Beautiful.`,
      tilting: (o) => `${o.profile.name} is falling apart right now. This is when you press. You press and you don't let up.`,
      fades: (o) => `Pattern with ${o.profile.name}: starts fine, fades late. The longer this goes, the more the board belongs to you.`,
      blunderedNow: (o) => `And ${o.profile.name} just cracked. Right there. That's the moment we'll point at later.`,
      goodMove: (o) => `Say what you want, that was a good move by ${o.profile.name}. Credit where it's due.`,
      trappedYou: (o) => `${o.profile.name} set that up. That wasn't luck — that was a trap with your name on it.`,
    },
    ambient: {
      captureBig: (p) => `Taking the ${p}. Always a good feeling, my guy.`,
      castle: () => `Castling. Boring, correct, the way chess is supposed to work.`,
      promotion: () => `A new queen. The crowd, the robot, and me: we're all excited.`,
      check: () => `Check! The king has to answer. Petty? Maybe. Effective? Yes.`,
      endgame: () => `Endgame time. Every pawn is basically a celebrity now.`,
      streak: (n) => `That's ${n} good ones in a row. Whatever you're doing, keep doing it.`,
      book: (san, n) => `Fun fact: in your own games you usually play ${san} here. ${n} times. You changed it up. Bold.`,
    },
    summary: (you, opp, oppName, info) => {
      const verdict = you > opp + 2
        ? `you outplayed ${oppName}. Take the W, keep the streak.`
        : you < opp - 2
          ? `today was ${oppName}'s day. Rematch when you're ready.`
          : `dead even with ${oppName}. Nobody blinked.`;
      const extra = info.blunders
        ? ` The damage report: ${info.blunders} blunder${info.blunders > 1 ? 's' : ''}, ${info.brilliants} brilliant${info.brilliants === 1 ? '' : 's'}.`
        : info.brilliants ? ` And a brilliant. Show it off, you earned it.` : ``;
      return `Alright: you played ${you}%, ${oppName} got ${opp}%, ${verdict}${extra}`;
    },
  },

  danya: {
    name: 'Daniel Naroditsky',
    handle: 'GM Naroditsky',
    tagline: 'the speedrun teacher, one habit at a time',
    initials: 'DN',
    colors: ['#4f9cf0', '#1e3a6e'],
    rate: 1.0,
    pitch: 0.92,
    engineName: 'the engine',
    voiceHints: [
      /daniel|david|alex|james|guy|aaron|male/i, /google us english/i, /english/i,
    ],
    greeting: (g, opp) => {
      const who = opp && opp.profile ? opp.profile.name
        : (g && g.black && g.white ? (g.userColor === 'w' ? g.black.name : g.white.name) : 'your opponent');
      const elo = opp && opp.profile && opp.profile.elo ? `, rated ${opp.profile.elo}` : '';
      return pick([
        `Daniel Naroditsky here. Game against ${who}${elo}. We'll go move by move — there's a lot to learn from it. Press next and we'll build some good habits.`,
        `Welcome to the review, my friend. A game against ${who}. We'll take it slow, understand every critical moment, and come out the other side a stronger player.`,
      ], 'danya-greet', (g && g.moves ? g.moves.length : 0));
    },
    pools: {
      brilliant: [
        `Oh, this is gorgeous. You're giving material away on purpose, and the attack more than compensates. That's the kind of calculated idea that separates levels.`,
        `A deliberate sacrifice — and it's completely sound. This is real calculation, not hope. This is exactly how we build intuition, my friend.`,
        `Beautiful. Material for initiative, and the engine confirms every ounce of it. Brilliant stuff.`,
      ],
      great: [
        `That was the only satisfactory move, and you found it. That's not luck — that's calculation. Very well done.`,
        `The engine agrees: this was the ONLY move that held the position together. When you find those, you're playing real chess.`,
      ],
      best: [
        `That's the engine's move, and it's also MY move. When in doubt: guiding principles. Well done.`,
        `Top choice. That's pattern recognition at work. Keep drilling these positions and it becomes automatic.`,
        `Best move. This is the kind of accuracy we want to make a habit, my friend.`,
      ],
      forced: [
        `Forced — the only legal move. Take the free pass and keep the hands off the pieces.`,
        `Only move in the position. Nothing to evaluate here.`,
      ],
      mate: [
        `Checkmate. Clean technique, no counterplay. That's how you finish a game.`,
        `And that's mate. Textbook conversion. I have nothing to add.`,
      ],
      blunder: [
        `Alright, let's slow down and look at this one carefully — this is the most instructive moment of the game so far.`,
        `Okay. This is a critical moment, and not in a good way. Let's understand exactly what went wrong here.`,
        `We need to talk about this move, my friend. There's a big lesson in it.`,
      ],
      mistake: [
        `This one's a mistake. Remember the guiding question before every move: what does my opponent want? Here you gave them exactly what they wanted.`,
        `Losing ground here. Check the checks, the captures, and the threats first — that's the habit we're building.`,
        `A mistake. Not fatal yet — but the advantage leaked, and that's how games get lost.`,
      ],
      inaccuracy: [
        `Playable, but we can aim higher. Let's see the crisper path.`,
        `Slightly imprecise. Not a disaster — but let's understand the difference.`,
        `A small concession. These add up over a game, my friend.`,
      ],
      miss: [
        `Here's the moment of the game. This was the win — watch what the engine does instead. This is the pattern we drill.`,
        `Oh, this was THE moment. The winning idea was right here. Let's look at it carefully, because this is the lesson.`,
      ],
      mateMiss: [
        `There was a forced mate here! Mating patterns like this are exactly what we train. Let's see it.`,
      ],
      tricky: [
        `A trap! You set a net, and the natural-looking moves just lose material. That's advanced, psychological play.`,
        `That's a genuinely tricky move — the kind that wins games at every rating level. Respect.`,
      ],
      rant2: [
        `Second mistake in a row. This is the exact habit we're working on: pause, scan the checks, captures and threats, THEN move.`,
        `Again, my friend. When errors cluster like this it's almost always time trouble or tunnel vision. Both are fixable.`,
      ],
      good: [
        `Reasonable. Continue developing and stay alert.`,
        `Solid. Good habit: after every move, ask what changed.`,
        `Good. Quietly good. Those moves win games.`,
      ],
      interject: [
        `My friend,`, `With tempo,`, `Let's be honest:`, `Remember:`, `As I always say —`, `In my speedruns,`,
      ],
      opener: [`Now,`, `Okay, look at this.`, `Let's slow down here.`, `Very interesting:`, `Alright,`],
    },
    hype: {
      queenSac: [
        `Oh, look at this. A QUEEN sacrifice. My friend, do you understand what you just did? That's the kind of move we build whole lessons around.`,
      ],
      rookSac: [
        `A rook sac! Voluntary! That is advanced chess right there. When it works, it's not a sacrifice — it's an investment.`,
      ],
      pieceSac: [
        `A deliberate sacrifice, and a sound one. This is real calculation, not hope. Take a moment to appreciate it.`,
      ],
      brilliant: [
        `Brilliant. That's the technical term, and for once it's also the human one.`,
      ],
      mateSoon: [
        `And now the mate is coming. Watch the technique — clean, forced, no shortcuts.`,
      ],
      smackQueen: [
        `And the queen goes. Just like that. The most valuable piece, traded off the board by force.`,
      ],
      hanging: [
        `Notice: their pieces are loose. Undefined. In my speedruns I call these 'gift positions' — the level of the opponent decides whether they see it.`,
      ],
    },
    enemy: {
      intro: (o) => `Today's opponent: ${o.profile.name}. `,
      sloppy: (o) => `${o.profile.name} plays loose. That's not an insult, it's information — loose players hand you tactics for free, if you're patient enough to wait.`,
      tight: (o) => `${o.profile.name} is disciplined today. Against tidy players you don't get gifts — you earn everything with small advantages.`,
      aggressive: (o) => `${o.profile.name} is an aggressive player. Which means: expect contact. Pieces will come at you. Every check and capture needs a second look.`,
      passive: (o) => `${o.profile.name} is playing passively. That's a style, not a weakness — but it does mean the initiative is there for whoever takes it.`,
      clock: (o) => `Their clock is running down. In time trouble, aggressive players get MORE dangerous, not less. Stay accurate.`,
      tilting: (o) => `${o.profile.name} is crumbling. This is the phase we talk about in every speedrun: press your advantage, but press it carefully.`,
      fades: (o) => `${o.profile.name} tends to fade as the game goes on. Keep the position complicated and let the late game do the work.`,
      blunderedNow: (o) => `There it is — ${o.profile.name} cracks. Write this moment down, because this is the kind of chance that decides games.`,
      goodMove: (o) => `That was well played by ${o.profile.name}. You'll face moves like this — respect them, then out-calculate them.`,
      trappedYou: (o) => `${o.profile.name} set that trap deliberately. Learn the pattern, because you'll see it again at every rating.`,
    },
    ambient: {
      captureBig: (p) => `Taking the ${p}. Material is material, my friend.`,
      castle: () => `Castling — king safety first. That's the guiding principle, and it never goes out of style.`,
      promotion: () => `A promotion. The pawn did the work and now it collects.`,
      check: () => `Check with tempo.`,
      endgame: () => `We've reached the endgame. From here: every pawn counts, activate the king.`,
      streak: (n) => `${n} accurate moves in a row. THAT is the habit sticking.`,
      book: (san, n) => `In your own games you've played ${san} here ${n} times — that's your repertoire, your comfort zone. Good to know it.`,
    },
    summary: (you, opp, oppName, info) => {
      const lesson = info.blunders
        ? `The blunders are the lesson — before every move: checks, captures, threats. Drill that and the number takes care of itself.`
        : info.brilliants
          ? `And a brilliant in there. That means the calculation is real. Keep sharpening it.`
          : `The habits are clearly sticking. Keep drilling the positions and the number keeps climbing.`;
      return `Overall: ${you} percent for you, ${opp} for ${oppName}. ${lesson}`;
    },
  },

  anna: {
    name: 'Anna Rudolf',
    handle: 'IM Anna Rudolf',
    tagline: 'kind heart, sharp eyes, zero mercy for hanging queens',
    initials: 'AR',
    colors: ['#f2789f', '#a03d63'],
    rate: 1.06,
    pitch: 1.16,
    engineName: 'the engine',
    voiceHints: [
      /female|woman|samantha|zira|aria|libby|jenny|karen|serena|nicky|sonia|monica|joanna/i,
      /google uk english female/i, /google us english/i, /english/i,
    ],
    greeting: (g, opp) => {
      const who = opp && opp.profile ? opp.profile.name
        : (g && g.black && g.white ? (g.userColor === 'w' ? g.black.name : g.white.name) : 'your opponent');
      return pick([
        `Hello my darlings! I'm so excited to review this game against ${who} with you. Press next, and let's see what we played.`,
        `Hello my darlings! A game against ${who}, a cup of something warm, and a review. That's a good plan. Let's press next.`,
      ], 'anna-greet', (g && g.moves ? g.moves.length : 0));
    },
    pools: {
      brilliant: [
        `Oh, that is GORGEOUS! A sacrifice — and it works! I love it. Well done darling, that's the kind of move that wins games AND hearts.`,
        `Ahh, beautiful! You gave material for something much bigger. That takes real courage. Brilliant.`,
        `That is a magnificent sacrifice! You calculated it, you trusted it, and it works. I'm genuinely delighted.`,
      ],
      great: [
        `That's the one! The only move that keeps everything together — very well spotted, darling.`,
        `Great move. When there is only ONE good move and you find it, that's real calculation. Beautiful.`,
      ],
      best: [
        `That's exactly the move the engine wanted. You're seeing the board so clearly right now!`,
        `Best move! Keep this up and I'll have nothing left to coach. I love it.`,
        `That's the top choice — well done, keep the rhythm going.`,
      ],
      forced: [
        `Only move available, so you just play it. No drama, no credit needed.`,
        `Forced, darling. Nothing to judge here.`,
      ],
      mate: [
        `Checkmate! Beautifully done. Take a little bow, you've earned it.`,
        `And that's mate! Clean, calm, done. I'm proud of you.`,
      ],
      blunder: [
        `Oh darling. No. Okay — deep breath, and let's look together at what happened.`,
        `Oh no. Okay. This one stings, but this is EXACTLY where we learn. Let's see it.`,
        `Ahh, that hurts a little. It's fine — it's fine. The next move matters more than the last.`,
        `Okay, that was a big one. We'll understand it together, and then it never happens again. Deal?`,
      ],
      mistake: [
        `A little slip. Don't worry — we're still in this. But let's look at the better path.`,
        `That drifts a little, darling. The advantage slipped. Heads up, shoulders back.`,
        `That's a mistake, but the game is long and we are calm. We go on.`,
      ],
      inaccuracy: [
        `Hmm, not quite the one — but nothing fatal. We stay positive.`,
        `A small wobble. That's just chess, my darling. Nothing dramatic.`,
      ],
      miss: [
        `Oh! You were winning RIGHT here, darling! Look at this — the chance was right there!`,
        `Ahh, the big moment slipped away. Don't worry — they come back around, I promise. But let's see what it was.`,
      ],
      mateMiss: [
        `There was a forced mate here! You'll catch the next one, I promise — but look how pretty this one was.`,
      ],
      tricky: [
        `Sneaky! I love it — a little trap, and it worked. Creativity points, darling.`,
        `That's a beautiful little trap. It looks SO innocent! Very well done.`,
      ],
      rant2: [
        `Okay, two in a row now — deep breath, darling. Let's reset, slow down, and find our focus again.`,
        `That's the second one. I'm not angry, I'm just... disappointed. Briefly. Then we move on.`,
      ],
      good: [
        `Nice and steady. Keep it going.`,
        `Solid. I'm happy with that.`,
        `Good. Calm chess. Exactly what we like to see.`,
      ],
      interject: [`Darling,`, `Look at this:`, `Oh,`, `Ahh,`, `My friend,`, `Come on,`],
      opener: [`Okay,`, `Right,`, `So:`, `Let's see,`],
    },
    hype: {
      queenSac: [
        `OH MY GOD. THE QUEEN SACRIFICE! The queen! Darling, do you have any idea how brave that is? I'm clutching my pearls!`,
      ],
      rookSac: [
        `THE ROOK GOES! An entire rook, offered up! I can't watch... I have to watch. It's beautiful.`,
      ],
      pieceSac: [
        `A sacrifice! A real one! Darling, this is the chess that makes people fall in love with the game.`,
      ],
      brilliant: [
        `BRILLIANT! That's the official word and it's also MY word. Frame this position. Put it on the wall.`,
      ],
      mateSoon: [
        `And now mate is coming! Stay with me, darlings — watch how it's finished. Elegant, I promise.`,
      ],
      smackQueen: [
        `THE QUEEN FALLS! Oh, that's brutal. That's SO brutal. I love it.`,
      ],
      hanging: [
        `Their pieces are just sitting there, undefended. That's not a position, that's a buffet.`,
      ],
    },
    enemy: {
      intro: (o) => `We're playing ${o.profile.name} today. `,
      sloppy: (o) => `${o.profile.name} is a bit generous with chances. Sweet of them. We'll be polite and take every single one.`,
      tight: (o) => `${o.profile.name} keeps things tidy. Fine — we like a challenge, don't we darlings?`,
      aggressive: (o) => `${o.profile.name} comes at you. Every check will matter, so let's keep an eye on the king together.`,
      passive: (o) => `${o.profile.name} is waiting for us to make the running. Alright — we'll come to them, on our terms.`,
      clock: (o) => `Their clock! Look at that. Patience is a virtue, darlings, and it's about to pay the bills.`,
      tilting: (o) => `${o.profile.name} is coming apart. Stay classy, stay precise — that's how you finish these.`,
      fades: (o) => `${o.profile.name} fades in the long run. So let's make it a long run, shall we?`,
      blunderedNow: (o) => `Ahh, ${o.profile.name} just gave us something. We accept with gratitude and no mercy.`,
      goodMove: (o) => `That was a nice move by ${o.profile.name}, I'll give them that. We answer with something nicer.`,
      trappedYou: (o) => `${o.profile.name} wove that little web. Clever! Not nice, but clever.`,
    },
    ambient: {
      captureBig: (p) => `Taking the ${p} — well spotted, that's clean.`,
      castle: () => `Castling. Tucking the king in safely. Lovely.`,
      promotion: () => `A promotion! From little pawn to queen. The classic story, and I love it every time.`,
      check: () => `Check! Just a little reminder who's asking the questions.`,
      endgame: () => `Welcome to the endgame, darling. Every pawn is precious now.`,
      streak: (n) => `${n} in a row, clean as can be. I'm so proud of you!`,
      book: (san, n) => `In your own games you usually play ${san} here — ${n} times! It's your signature, and it's a good one.`,
    },
    summary: (you, opp, oppName, info) => {
      const mood = info.blunders
        ? `We had a few rough moments, but that is exactly how we learn — and there was real beauty in there too.`
        : info.brilliants
          ? `And a brilliant in there! I'm so proud of you. That was lovely chess.`
          : `I'm so proud of you — that was lovely, sound chess from start to finish.`;
      return `So darling: ${you} percent for you, ${opp} for ${oppName}. ${mood}`;
    },
  },

  magnus: {
    name: 'Magnus Carlsen',
    handle: 'the world no. 1',
    tagline: 'deadpan, honest, mildly amused by everything',
    initials: 'MC',
    colors: ['#6db3f2', '#23415e'],
    rate: 0.9,
    pitch: 0.8,
    engineName: 'the engine',
    voiceHints: [
      /george|ryan|arthur|daniel|david|guy|aaron|male|james/i,
      /google uk english male/i, /google uk english/i, /english/i,
    ],
    greeting: (g, opp) => {
      const who = opp && opp.profile ? opp.profile.name
        : (g && g.black && g.white ? (g.userColor === 'w' ? g.black.name : g.white.name) : 'your opponent');
      const elo = opp && opp.profile && opp.profile.elo ? ` (${opp.profile.elo})` : '';
      return pick([
        `Alright. Let's look at your game against ${who}${elo}. I'll be honest with you — I'm always honest, it's a problem.`,
        `${who}, then. Fine. Press next and we'll see what you did. I've seen worse. I've also seen much, much better.`,
        `Okay. A game. Against ${who}. Let's review it, and I'll try to keep the sighing to a minimum.`,
      ], 'magnus-greet', (g && g.moves ? g.moves.length : 0));
    },
    pools: {
      brilliant: [
        `Huh. That's actually good. You gave up material on purpose and it works. I might have played the same thing. Slightly faster.`,
        `Okay... a real sacrifice. Calculated, not hoped. Respect. I'm almost impressed, and that doesn't happen at board one.`,
        `That's a legit brilliant. Material for a winning attack. I'd allow it in a serious game. From YOU, that's impressive.`,
      ],
      great: [
        `Only move. You found it. Fine — I'm mildly impressed.`,
        `That's the one move that holds. Even I would play that. Quickly, but I'd play it.`,
      ],
      best: [
        `Correct. That's just the move.`,
        `Yes. Obviously. Keep going.`,
        `Engine's first choice. And mine. We don't agree often, so enjoy this moment.`,
      ],
      forced: [
        `Forced. Not exactly a display of genius. Next.`,
        `Only legal move. Fine.`,
      ],
      mate: [
        `And it's over. Efficient. GG.`,
        `Checkmate. Clean. I like games that end when they should.`,
      ],
      blunder: [
        `Bold strategy, giving things away for free. Usually that's MY opponents' move.`,
        `Okay, that's a blunder. It happens. To other people, mostly.`,
        `Hmm. No. That's just donating. There are charities for that.`,
        `I've done that too. Once. In a simul. I was ten.`,
        `That's a real one. The kind you think about at dinner. For years.`,
      ],
      mistake: [
        `Not great. Not terrible. But not great.`,
        `That leaks some of your advantage. I would keep it, but sure.`,
        `Slightly worse now. We'll manage. Probably.`,
      ],
      inaccuracy: [
        `Could be worse. Probably should be better.`,
        `It's fine. It's not good, but it's fine.`,
        `Playable. Barely. That's still a compliment where I come from.`,
      ],
      miss: [
        `It was right there. I mean... it happens. Rarely to me, but it happens.`,
        `The win was on the board. You looked at it. You did not play it. Interesting.`,
        `That was the moment, and it just walked off. They do that if you don't grab them.`,
      ],
      mateMiss: [
        `A forced mate. On the board. Right there. I'd have found it in a few seconds, but fine — let's look at it together.`,
      ],
      tricky: [
        `A trap. Cute. It worked, so retroactively it's brilliant.`,
        `Sneaky. That's the kind of move that gives weaker players hope. It worked here, so... fine.`,
      ],
      rant2: [
        `Another one. You're consistent today, I'll give you that.`,
        `Second in a row. When it rains. At least it can't get worse. Usually.`,
      ],
      good: [
        `Fine. Continue.`,
        `Sure. Okay.`,
        `Solid, I guess.`,
        `That works.`,
      ],
      interject: [`Honestly?`, `It's fine.`, `Anyway.`, `Sure.`, `I mean,`, `Look,`, `Alright.`],
      opener: [`Hmm.`, `Okay.`, `Alright,`, `So,`, `Right.`],
    },
    hype: {
      queenSac: [
        `A queen sacrifice. Voluntarily. I'd tell you to be careful, but clearly caution left some time ago. It works, so it's genius. This time.`,
      ],
      rookSac: [
        `The rook. Just... given away. Okay. I've seen worse ideas at the top level, which says more about the top level than about you.`,
      ],
      pieceSac: [
        `A sound sacrifice. I'd have calculated it a bit longer, then played the same move. Fine.`,
      ],
      brilliant: [
        `Brilliant. Genuinely. I don't hand that word out, so take it while it's available.`,
      ],
      mateSoon: [
        `Mate incoming. Technique time. Watch quietly — this is the boring part that wins games.`,
      ],
      smackQueen: [
        `The queen goes. Just like that. Devastating, in a low-key sort of way.`,
      ],
      hanging: [
        `Their pieces are loose. In my experience, loose pieces drop off. Usually at the worst possible moment. For them.`,
      ],
    },
    enemy: {
      intro: (o) => `${o.profile.name}. Alright. `,
      sloppy: (o) => `${o.profile.name} is leaking moves. At some point that becomes a pattern, and patterns become points. For us.`,
      tight: (o) => `${o.profile.name} doesn't give much away. Annoying. We'll grind instead.`,
      aggressive: (o) => `${o.profile.name} plays sharply. Fine. Sharp play cuts both ways.`,
      passive: (o) => `${o.profile.name} is waiting. Waiting is a strategy. It's just not a very good one against someone paying attention.`,
      clock: (o) => `Their clock is worse than their position, which takes some doing. We'll take both.`,
      tilting: (o) => `${o.profile.name} is unravelling. When someone unravels, stay calm and hand them more rope.`,
      fades: (o) => `${o.profile.name} fades late. So we keep the game alive and let nature take its course.`,
      blunderedNow: (o) => `And there it is. ${o.profile.name} returns the favor. In chess we call this parity. Politely.`,
      goodMove: (o) => `Good move by ${o.profile.name}, I'll admit it. Grudgingly.`,
      trappedYou: (o) => `${o.profile.name} planned that. Which is more than I expected, so — credit.`,
    },
    ambient: {
      captureBig: (p) => `The ${p} is off the board. Good. One less thing to worry about.`,
      castle: () => `Castling. The bare minimum of king safety. Good.`,
      promotion: () => `A new queen. Finally some ambition.`,
      check: () => `Check. Annoying, for them.`,
      endgame: () => `Endgame. My favorite part. Let's see if you know what you're doing.`,
      streak: (n) => `${n} decent moves in a row. For you, that's a streak worth noting.`,
      book: (san, n) => `${san} — the move you always play here. ${n} of your games. Consistency. I respect it, slightly.`,
    },
    summary: (you, opp, oppName, info) => {
      const closing = you > opp + 2
        ? `You won the accuracy battle. That's the main thing.`
        : you < opp - 2
          ? `${oppName} played better. You'll get there. Probably.`
          : `Even. Draw-ish. My specialty.`;
      const spice = info.blunders
        ? ` The blunders are there in the data. In sharpie. Can't erase those.`
        : info.brilliants
          ? ` And a brilliant. Even I would keep that one.`
          : ``;
      return `You played ${you} percent. They played ${opp}. I'd have played higher, but yes. ${closing}${spice}`;
    },
  },
};

export const COACHES = Object.entries(PERSONAS).map(([id, p]) => ({
  id,
  name: p.name,
  handle: p.handle,
  tagline: p.tagline,
  initials: p.initials,
  colors: p.colors,
}));

let currentId = store.get();
if (!PERSONAS[currentId]) currentId = 'levy';

export function getCoachId() { return currentId; }
export function setCoachId(id) {
  if (!PERSONAS[id]) return;
  currentId = id;
  store.set(id);
  seen.clear(); // fresh voice, fresh phrasing
}
export function getPersona() { return PERSONAS[currentId]; }
export function personaById(id) { return PERSONAS[id] || PERSONAS[currentId]; }
export function voiceParams() {
  const p = PERSONAS[currentId];
  return { rate: p.rate, pitch: p.pitch, hints: p.voiceHints };
}
export function greeting(game, opp) { return PERSONAS[currentId].greeting(game, opp); }
export function summaryLine(you, opp, oppName, info) {
  return PERSONAS[currentId].summary(Math.round(you), Math.round(opp), oppName, info || {});
}
