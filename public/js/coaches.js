// coaches.js — the coach roster and each one's voice.
// These are impressions of the personalities you know from chess.com's game
// review, done with the browser's speech engine — not the actual people.
// All the actual commentary is generated live by coachbrain.js out of the
// engine's own numbers; this file just decides WHO is talking and how they
// sound.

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
    rate: 1.12,
    pitch: 1.0,
    engineName: 'the robot',
    voiceHints: [
      /google us english/i, /daniel|david|alex|fred|guy|james/i, /male/i, /english/i,
    ],
    greeting: (g) => {
      const who = g && g.black && g.white ? (g.userColor === 'w' ? g.black.name : g.white.name) : 'this one';
      return pick([
        `Levy here. Let's look at your game against ${who}. Press next, and no matter what happens, remember: I'm legally obligated to judge you.`,
        `Levy Rozman, in the building. We've got a game against ${who} to review. Hit next and let's see what kind of chess we played today. Spoiler: it's rarely what we hoped.`,
        `Alright, game against ${who}. Press next and we go through it together. If you blunder, we blunder as a family.`,
      ], 'levy-greet', (g && g.moves ? g.moves.length : 0));
    },
    pools: {
      brilliant: [
        `WAIT. Wait wait wait. That actually works. A real sacrifice, on purpose, and it works. I need to sit down.`,
        `STOP the presses. That's a gorgeous sacrifice. Frame it, put it on the fridge, tell your friends it was a "book move".`,
        `Giving material away ON PURPOSE. Look at you! That's brilliant, that's a thumbnail move, that's art.`,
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
    rate: 0.97,
    pitch: 0.9,
    engineName: 'the engine',
    voiceHints: [
      /daniel|david|alex|james|guy|male/i, /google us english/i, /english/i,
    ],
    greeting: (g) => {
      const who = g && g.black && g.white ? (g.userColor === 'w' ? g.black.name : g.white.name) : 'your opponent';
      return pick([
        `Daniel Naroditsky here. Let's go through this game against ${who} move by move — there's a lot to learn from it. Press next and we'll build some good habits.`,
        `Welcome to the review, my friend. Game against ${who}. We'll take it slow, understand every critical moment, and come out the other side a stronger player.`,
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
    rate: 1.03,
    pitch: 1.14,
    engineName: 'the engine',
    voiceHints: [
      /female|woman|samantha|zira|aria|libby|jenny|karen|serena|nicky|sonia|sonia|monica|joanna/i,
      /google uk english female/i, /google us english/i, /english/i,
    ],
    greeting: (g) => {
      const who = g && g.black && g.white ? (g.userColor === 'w' ? g.black.name : g.white.name) : 'your opponent';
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
    rate: 0.87,
    pitch: 0.8,
    engineName: 'the engine',
    voiceHints: [
      /george|ryan|arthur|daniel|david|guy|male|james/i,
      /google uk english male/i, /google uk english/i, /english/i,
    ],
    greeting: (g) => {
      const who = g && g.black && g.white ? (g.userColor === 'w' ? g.black.name : g.white.name) : 'your opponent';
      return pick([
        `Alright. Let's look at your game against ${who}. I'll be honest with you — I'm always honest, it's a problem.`,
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
export function greeting(game) { return PERSONAS[currentId].greeting(game); }
export function summaryLine(you, opp, oppName, info) {
  return PERSONAS[currentId].summary(Math.round(you), Math.round(opp), oppName, info || {});
}
