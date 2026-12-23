// coaches.js — the coach roster and each one's voice.
// Impressions of well-known chess personalities, written and synthesized
// in the user's browser — not the real people, not their audio.
//
// Each persona has FIVE layers:
//   pools     — commentary on YOUR moves, keyed by move grade
//   hype      — the big moments (sacrifices, brilliants, smack-the-queen)
//   enemy     — reactions to the OPPONENT's moves, from OUR side of the
//               board: we never cheer for them, and we never scold you
//               for what they did
//   ambient   — quiet board facts (captures, castling, phases)
//   summary   — the end-of-review wrap-up with real numbers
//
// The brain (coachbrain.js) picks which layer talks; this file only
// decides who is talking and how they sound.

const store = {
  get() { return localStorage.getItem('cr-coach-id') || 'levy'; },
  set(id) { localStorage.setItem('cr-coach-id', id); },
};

/* ------------------------------------------------------------------ *
 * anti-repeat pick: a per-pool memory that avoids the most recently
 * used lines, so the coach doesn't say the same thing twice.
 * ------------------------------------------------------------------ */
const seen = new Map();
function pick(pool, key, seed) {
  if (!pool || !pool.length) return null;
  if (pool.length < 2) return pool[0];
  const k = key || 'anon';
  if (!seen.has(k)) seen.set(k, []);
  const hist = seen.get(k);
  let idx = Math.imul((seed == null ? Date.now() : seed) + 1, 2654435761) >>> 0;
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
/** shared picker so the brain joins the same anti-repeat memory */
export function pickLine(pool, key, seed) { return pick(pool, key, seed); }

/* ------------------------------------------------------------------ *
 * helpers used by persona templates
 * ------------------------------------------------------------------ */

function nameOf(o) {
  return (o && o.profile && o.profile.name) || 'your opponent';
}
function oppName(g, opp) {
  if (opp && opp.profile && opp.profile.name) return opp.profile.name;
  if (g && g.black && g.white) return g.userColor === 'w' ? g.black.name : g.white.name;
  return 'this one';
}
function oppElo(opp, prefix = ', rated ') {
  const e = opp && opp.profile && opp.profile.elo;
  return e ? `${prefix}${e}` : '';
}

/* ------------------------------------------------------------------ *
 * Each persona: metadata, voice shaping, phrase pools.
 * ------------------------------------------------------------------ */

const PERSONAS = {

  /* ================= LEVY ================= */
  levy: {
    name: 'Levy Rozman',
    handle: 'GothamChess',
    tagline: 'loud, sarcastic, legally obligated to judge you',
    initials: 'LR',
    colors: ['#7ac943', '#2e6b1e'],
    rate: 1.14,
    pitch: 1.02,
    engineName: 'the robot',
    voiceHints: [
      /google us english/i, /daniel|david|alex|fred|guy|james|aaron|reed/i, /male/i, /english/i,
    ],
    greeting: (g, opp) => {
      const who = oppName(g, opp);
      const elo = oppElo(opp);
      return pick([
        `Levy here. We're reviewing your game against ${who}${elo}. Press next. Remember: I'm legally obligated to judge you, and today is no exception.`,
        `Levy Rozman, in the building. Today's victim: this game against ${who}${elo}. Hit next. If you blunder, we blunder as a family.`,
        `Alright. You, ${who}, sixty-four squares, one review. Press next and let's see the kind of chess we played today. Spoiler: rarely what we hoped.`,
        `Welcome back to the review, where ${who} thought they had a plan. Press next, let's find out together.`,
        `Today's episode: you versus ${who}${elo}. I've got the eval bar, you've got the next button. Let's make it a good one.`,
      ], 'levy-greet', g && g.moves ? g.moves.length : 0);
    },
    pools: {
      brilliant: [
        `WAIT. Wait wait wait. That actually works. A real sacrifice, on purpose, and it works. I need to sit down.`,
        `STOP the presses. That's a gorgeous sacrifice. Frame it, put it on the fridge, tell your friends it was a book move.`,
        `Giving material away ON PURPOSE. Look at you! That's a thumbnail move. That's art.`,
        `Oh my god. The robot itself had to double-check that. Absolutely stunning. You're basically me for one move.`,
        `A brilliant. An actual, certified brilliant. Somewhere a Twitch chat is going wild right now.`,
        `That is the double exclamation point! Do you know how rare those are? You should be paying ME for this.`,
      ],
      great: [
        `That was the only move that held everything together, and you found it. Certified smart person behavior.`,
        `Only move, and you played it. I'm honestly impressed. Don't let it go to your head.`,
        `That's the one move. Everything else loses. And you just... played it. Beautiful.`,
        `The robot says that was the ONLY satisfactory move. You found it. That's highlight-reel stuff.`,
        `Everyone else loses that position. You didn't. Great move, my guy.`,
      ],
      best: [
        `Top move. The robot agrees with you. Rare W. Take it.`,
        `That's the number one choice. You're allowed to feel good about it.`,
        `Best move. Clean, efficient, I love it. Put it on the fridge.`,
        `First line. You found the engine's move yourself. Scary stuff.`,
        `That's exactly what the robot wanted. You're speaking its language now.`,
        `Best move in the position. We love to see it.`,
        `Number one choice, played with confidence. Keep that energy.`,
      ],
      forced: [
        `Only legal move, so no credit, but also no shame. Free will left the building a few moves ago.`,
        `Forced. Even the very best of us play that one. Moving on.`,
        `Nothing else was legal. The board made that move, not you.`,
      ],
      mate: [
        `Checkmate! And the crowd goes mild. GG, that's the game.`,
        `That's mate. Game over, everyone go home. Nice finishing.`,
        `Checkmate! Lights out. Take the W, you earned it.`,
        `And THAT is checkmate. Clinically finished. I love a clean ending.`,
      ],
      blunder: [
        `My guy. MY GUY. Why. WHY would you play that.`,
        `Bruh. BRUH. Okay. That happened. We don't talk about this one.`,
        `Oh no. Oh no no no. That's a disaster. That's a certified bruh moment.`,
        `Ahh, the classic giveaway. That's going in the montage.`,
        `I need a minute. That's rough, buddy. That's REALLY rough.`,
        `Yikes. Crash. Bang. Somebody check on the eval bar, it's not okay.`,
        `What was THAT? The robot is displaying emotions. I didn't know it could frown.`,
        `That move belongs in a compilation video titled chess players in pain. Congratulations.`,
      ],
      mistake: [
        `That's rough, buddy. Losing ground here.`,
        `Oof. Yeah, that one's a mistake. Not a disaster, but it hurts.`,
        `Not great. The advantage just left the room.`,
        `That one stung. For you, I mean. I'm fine. I'm great, actually.`,
        `That's a mistake, my guy. The robot is shaking its head. Metaphorically.`,
        `You felt that one, didn't you? The position definitely did.`,
      ],
      inaccuracy: [
        `Eh. Kinda mid, honestly. Playable, but mid.`,
        `Slightly loose. Coffee-break quality. We move.`,
        `Small leak. Not fatal. Probably. Don't quote me.`,
        `It's fine, it's fine... it's not fine, but we move.`,
        `That's a question-mark-bang kind of move. Not a disaster. Just a small crime.`,
      ],
      miss: [
        `MY GUY. It was RIGHT THERE. The win was right there!`,
        `You had it! You had the whole thing in your hands, and then... that.`,
        `No no no. The big moment just walked past you and you let it.`,
        `That's the one that'll keep you up tonight, and honestly? Fair.`,
        `The win was ON THE BOARD. On the board! And we just... didn't.`,
      ],
      mateMiss: [
        `There was a MATE. A forced mate. Right there on the board. We TRAIN this stuff!`,
        `A forced mate was sitting there waiting for you and you played THAT. I'm getting flashbacks to my own games and I don't like it.`,
        `Mate in how many? It doesn't matter — it was there, and now it's not. We're doing puzzles after this.`,
      ],
      tricky: [
        `Sneaky. I respect it. That's a hustler's move and I mean that as a compliment.`,
        `Oh that's a trap. It looks innocent. It is NOT innocent. Gotham behavior, I love it.`,
        `Setting traps like that? Disgusting. In a good way.`,
        `That's the kind of move that ends careers. Their career, specifically. Well set.`,
      ],
      rant2: [
        `Okay, that's the second one in a row. I'm logging off. I'm joking. Mostly joking.`,
        `Two in a row now. My guy, blink twice if something at the board is holding you hostage.`,
        `Again?! Two of them back to back. I'm writing a strongly worded letter to your brain.`,
      ],
      good: [
        `Solid. Keep going, don't get fancy.`,
        `Fine. The robot isn't complaining, so neither am I.`,
        `Decent. Boring, but decent. That's a compliment.`,
        `Sure. We move.`,
        `Reasonable. Keep the pieces safe and the coffee warm.`,
      ],
      interject: [
        `My guy.`, `Bruh.`, `We move.`, `That's chess.`, `It's fine. It's fine.`, `I'm gonna be sick.`,
        `Pain. Just pain.`, `That's Gotham.`, `I can't.`, `Anyway.`, `Unbelievable.`, `What a move.`,
      ],
      opener: [`Okay so,`, `Look —`, `Listen.`, `Alright,`, `So here's the thing:`, `Attention everyone:`, `Real talk:`],
    },
    hype: {
      queenSac: [
        `OH OH OH. HE SACRIFICES THE QUEEEEEN! THE QUEEN! The most powerful piece on the board, and you just gave her up. On purpose. I'm emotional.`,
        `NO WAY. THE QUEEN SAC! Oh my god. If this works, you're putting this game on your resume.`,
        `THE QUEEN! THE QUEEN IS GONE! ON PURPOSE! Do you have any idea how much swagger that takes?!`,
      ],
      rookSac: [
        `HE SACRIFICES THE ROOOOOK! THE ENTIRE ROOK! That's a whole tower! That's real estate! And for WHAT? For this. For beauty.`,
        `THE ROOK SAC! Oh my god, the rook. Do you know how many points that is? Do you KNOW? Apparently not, and I LOVE it.`,
        `THE ROOOOOK! A whole rook, straight into the fire! That's the content I'm here for!`,
      ],
      pieceSac: [
        `A SACRIFICE! An actual, deliberate sacrifice! This is the content I'm here for!`,
        `Material? Gone. On purpose. Beautiful.`,
        `HE GIVES UP THE PIECE! Deliberately! The hustle is real!`,
      ],
      brilliant: [
        `THAT IS BRILLIANT! That's the double exclamation point! I can't believe I get paid to watch this. Wait — I don't. Even better.`,
        `BRILLIANT!! Certified! Frame it! I'm calling your mother.`,
      ],
      mateSoon: [
        `And now it's mate soon! It's RIGHT THERE! Don't look away, don't blink, watch how it's done!`,
        `Mate is coming! The finish is RIGHT THERE! This is the part where we don't fumble it!`,
      ],
      smackQueen: [
        `OH OH OH, HE SMACKS THE QUEEN! SMACKED! The queen just got sent to the shadow realm!`,
        `HE TAKES THE QUEEN! TAKES IT! Oh oh oh, that is NASTY!`,
        `THE QUEEN IS OFF THE BOARD! Oh my god, the most powerful piece, gone, just like that!`,
      ],
      hanging: [
        `And their stuff is just... floating. Unprotected. Like it WANTS to be taken.`,
        `Their pieces are hanging! All of them! It's a free buffet and you're holding the tray!`,
      ],
    },
    enemy: {
      intro: (o) => `${nameOf(o)} — that's who we're up against. `,
      goodMove: (o) => pick([
        `Say what you want, ${nameOf(o)} found a good one there. Credit where it's due — and then we take the credit back.`,
        `Okay, that was a strong move by ${nameOf(o)}. Annoyingly strong. Fine. We adjust.`,
        `${nameOf(o)} plays the best move. Respect. It changes nothing about the plan.`,
        `That's the engine's move from ${nameOf(o)}. They're awake today. Good — I like a challenge.`,
      ], 'levy-enemy-good'),
      blunderedNow: (o) => pick([
        `And ${nameOf(o)} just cracked! RIGHT THERE! That's the moment we'll point at later.`,
        `HA! ${nameOf(o)} blunders! The gift horse has arrived — do NOT look it in the mouth.`,
        `Ohhh, ${nameOf(o)} just handed us the position. Wrapped, with a bow. Take it. TAKE IT.`,
        `${nameOf(o)} gives it away! My guy across the board is feeling generous today.`,
        `That's a blunder from ${nameOf(o)} and the eval bar just swung like a pendulum. Beautiful.`,
      ], 'levy-enemy-blunder'),
      mistakeNow: (o) => pick([
        `${nameOf(o)} slips. Not fatal — for them — but the door just opened a crack.`,
        `Careful now — ${nameOf(o)} got loose there. That's our window. Don't blink.`,
        `That's a mistake from ${nameOf(o)}. Small, but in chess the small doors lead to the big rooms.`,
      ], 'levy-enemy-mistake'),
      trappedYou: (o) => pick([
        `${nameOf(o)} set that up. That wasn't luck — that was a trap with your name on it.`,
        `Oh, that's embarrassing. ${nameOf(o)} set a net and you walked straight into it. Learn it, remember it, spring it on the next person.`,
      ], 'levy-enemy-trap'),
      capturedYourBig: (o) => pick([
        `And they take the piece. ${nameOf(o)} collects. That hurts — but the game is long.`,
        `${nameOf(o)} grabs material. Fine. Material isn't everything. Usually.`,
      ], 'levy-enemy-capture'),
      theirThreat: (o) => pick([
        `Watch out — ${nameOf(o)} is threatening something next move. Check the captures before you dream.`,
        `Careful. ${nameOf(o)} is lining something up. Do the safety check before you move.`,
      ], 'levy-enemy-threat'),
      theirCheck: (o) => pick([
        `Check from ${nameOf(o)}. Annoying, but expected. Answer it and move on.`,
        `${nameOf(o)} throws a check. Petty? Yes. Dangerous? We'll see.`,
      ], 'levy-enemy-check'),
      sloppy: (o) => `And honestly? ${nameOf(o)} is generous. Hands out chances like candy. You just have to be there to catch them.`,
      tight: (o) => `${nameOf(o)} isn't giving much away today. Fine. We'll take it the long way.`,
      aggressive: (o) => `${nameOf(o)} plays like every piece owes them money. Watch for grabs — they can't help themselves.`,
      passive: (o) => `${nameOf(o)} is sitting back today. Patient. That means you get to set the pace.`,
      clock: (o) => `Look at their clock. LOOK at it. The clock is playing our game for us. Beautiful.`,
      tilting: (o) => `${nameOf(o)} is falling apart right now. This is when you press. You press and you don't let up.`,
      fades: (o) => `Pattern with ${nameOf(o)}: starts fine, fades late. The longer this goes, the more the board belongs to you.`,
    },
    ambient: {
      captureBig: (p) => pick([
        `Taking the ${p}. Always a good feeling, my guy.`,
        `The ${p} comes off the board. Clean.`,
        `Collecting the ${p}. The robot approves.`,
      ], 'levy-amb-cap'),
      castle: () => pick([
        `Castling. Boring, correct, the way chess is supposed to work.`,
        `Get the king to safety. Textbook.`,
      ], 'levy-amb-castle'),
      promotion: () => pick([
        `A new queen. The crowd, the robot, and me: we're all excited.`,
        `Promotion! The pawn did the work and gets the crown.`,
      ], 'levy-amb-promo'),
      check: () => pick([
        `Check! The king has to answer. Petty? Maybe. Effective? Yes.`,
        `Check. Just a little reminder who's asking the questions.`,
      ], 'levy-amb-check'),
      endgame: () => pick([
        `Endgame time. Every pawn is basically a celebrity now.`,
        `Welcome to the endgame, where every pawn is a future queen.`,
      ], 'levy-amb-end'),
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

  /* ================= DANYA ================= */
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
      /daniel|david|alex|james|guy|aaron|reed|male/i, /google us english/i, /english/i,
    ],
    greeting: (g, opp) => {
      const who = oppName(g, opp);
      const elo = oppElo(opp);
      return pick([
        `Daniel Naroditsky here. Game against ${who}${elo}. We'll go move by move — there's a lot to learn from it. Press next and we'll build some good habits.`,
        `Welcome to the review, my friend. A game against ${who}. We'll take it slow, understand every critical moment, and come out the other side a stronger player.`,
        `Alright, my friend — ${who} across the board${elo}. Every game has three or four positions that decide it. Let's find yours. Press next.`,
        `Good, a game against ${who}. I want you to watch for the checks, captures and threats in this review. That habit alone wins rating points.`,
      ], 'danya-greet', g && g.moves ? g.moves.length : 0);
    },
    pools: {
      brilliant: [
        `Oh, this is gorgeous. You're giving material away on purpose, and the attack more than compensates. That's the kind of calculated idea that separates levels.`,
        `A deliberate sacrifice — and it's completely sound. This is real calculation, not hope. This is exactly how we build intuition, my friend.`,
        `Beautiful. Material for initiative, and the engine confirms every ounce of it. Brilliant stuff.`,
        `Now THAT is a brilliant. Calculated, forcing, sound. This is the chess we drill toward.`,
      ],
      great: [
        `That was the only satisfactory move, and you found it. That's not luck — that's calculation. Very well done.`,
        `The engine agrees: this was the ONLY move that held the position together. When you find those, you're playing real chess.`,
        `Only move, and you played it instantly. That's pattern recognition from all those positions we study.`,
      ],
      best: [
        `That's the engine's move, and it's also MY move. When in doubt: guiding principles. Well done.`,
        `Top choice. That's pattern recognition at work. Keep drilling these positions and it becomes automatic.`,
        `Best move. This is the kind of accuracy we want to make a habit, my friend.`,
        `Exactly right. Checks, captures, threats — you ran the scan and it shows.`,
        `That's the top line. Very clean. This is the habit sticking.`,
      ],
      forced: [
        `Forced — the only legal move. Take the free pass and keep the hands off the pieces.`,
        `Only move in the position. Nothing to evaluate here.`,
        `Forced. Play it, take the breath, move on.`,
      ],
      mate: [
        `Checkmate. Clean technique, no counterplay. That's how you finish a game.`,
        `And that's mate. Textbook conversion. I have nothing to add.`,
        `Checkmate. Technique all the way through. That's a lesson in finishing.`,
      ],
      blunder: [
        `Alright, let's slow down and look at this one carefully — this is the most instructive moment of the game so far.`,
        `Okay. This is a critical moment, and not in a good way. Let's understand exactly what went wrong here.`,
        `We need to talk about this move, my friend. There's a big lesson in it.`,
        `This is the move that decides the lesson. Breathe. Let's break it down together.`,
      ],
      mistake: [
        `This one's a mistake. Remember the guiding question before every move: what does my opponent want? Here you gave them exactly what they wanted.`,
        `Losing ground here. Check the checks, the captures, and the threats first — that's the habit we're building.`,
        `A mistake. Not fatal yet — but the advantage leaked, and that's how games get lost.`,
        `That drifts. The guiding question: what does my opponent want? They want that square.`,
      ],
      inaccuracy: [
        `Playable, but we can aim higher. Let's see the crisper path.`,
        `Slightly imprecise. Not a disaster — but let's understand the difference.`,
        `A small concession. These add up over a game, my friend.`,
        `We can be more precise here. Let me show you the principle.`,
      ],
      miss: [
        `Here's the moment of the game. This was the win — watch what the engine does instead. This is the pattern we drill.`,
        `Oh, this was THE moment. The winning idea was right here. Let's look at it carefully, because this is the lesson.`,
        `The win was here, my friend. Watch the engine's line — this exact pattern decides games at every level.`,
      ],
      mateMiss: [
        `There was a forced mate here! Mating patterns like this are exactly what we train. Let's see it.`,
        `A forced mate, on the board, missed. We're adding this pattern to the drills.`,
      ],
      tricky: [
        `A trap! You set a net, and the natural-looking moves just lose material. That's advanced, psychological play.`,
        `That's a genuinely tricky move — the kind that wins games at every rating level. Respect.`,
        `A trap, well set. The kind of move that makes opponents pay for auto-pilot.`,
      ],
      rant2: [
        `Second mistake in a row. This is the exact habit we're working on: pause, scan the checks, captures and threats, THEN move.`,
        `Again, my friend. When errors cluster like this it's almost always time trouble or tunnel vision. Both are fixable.`,
        `Two in a row. This is a focus problem, not a chess problem. We reset, and we reset now.`,
      ],
      good: [
        `Reasonable. Continue developing and stay alert.`,
        `Solid. Good habit: after every move, ask what changed.`,
        `Good. Quietly good. Those moves win games.`,
        `Fine. Keep the structure healthy and the pieces active.`,
      ],
      interject: [`My friend,`, `With tempo,`, `Let's be honest:`, `Remember:`, `As I always say —`, `In my speedruns,`, `Watch this:`],
      opener: [`Now,`, `Okay, look at this.`, `Let's slow down here.`, `Very interesting:`, `Alright,`, `Here's the key:`],
    },
    hype: {
      queenSac: [
        `Oh, look at this. A QUEEN sacrifice. My friend, do you understand what you just did? That's the kind of move we build whole lessons around.`,
        `THE QUEEN SACRIFICE! Voluntary! That is advanced chess right there — when it works, it's not a sacrifice, it's an investment.`,
      ],
      rookSac: [
        `A rook sac! Voluntary! That is advanced chess right there. When it works, it's not a sacrifice — it's an investment.`,
        `THE ROOK GOES IN! A whole rook, on calculation alone. This is speedrun-level stuff.`,
      ],
      pieceSac: [
        `A deliberate sacrifice, and a sound one. This is real calculation, not hope. Take a moment to appreciate it.`,
        `Material given for initiative. When it's calculated, it's not a gamble — it's a decision.`,
      ],
      brilliant: [
        `Brilliant. That's the technical term, and for once it's also the human one.`,
        `BRILLIANT! That's the term the engine uses — and mine.`,
      ],
      mateSoon: [
        `And now the mate is coming. Watch the technique — clean, forced, no shortcuts.`,
        `Mate is coming, my friend. Watch how cleanly it's forced.`,
      ],
      smackQueen: [
        `And the queen goes. Just like that. The most valuable piece, traded off the board by force.`,
        `THE QUEEN COMES OFF! By force! The most valuable piece on the board, eliminated.`,
      ],
      hanging: [
        `Notice: their pieces are loose. Undefined. In my speedruns I call these gift positions — the level of the opponent decides whether they see it.`,
        `Their pieces are hanging. Gift position. Take what's offered.`,
      ],
    },
    enemy: {
      intro: (o) => `Today's opponent: ${nameOf(o)}. `,
      goodMove: (o) => pick([
        `That was well played by ${nameOf(o)}. You'll face moves like this — respect them, then out-calculate them.`,
        `${nameOf(o)} finds the strong move. Good. This is exactly the position to practice patience in.`,
        `Strong move from ${nameOf(o)}. Acknowledge it, then ask: what does it threaten?`,
      ], 'danya-enemy-good'),
      blunderedNow: (o) => pick([
        `There it is — ${nameOf(o)} cracks. Write this moment down, because this is the kind of chance that decides games.`,
        `And ${nameOf(o)} blunders! This is the phase we talk about in every speedrun: press your advantage, but press it carefully.`,
        `${nameOf(o)} gives it away. In my speedruns this is where I say: the position is now yours to convert.`,
      ], 'danya-enemy-blunder'),
      mistakeNow: (o) => pick([
        `${nameOf(o)} drifts a little. That's an opening — not a door, but a crack. Good players widen cracks.`,
        `A slip from ${nameOf(o)}. Now: checks, captures, threats. What just became possible?`,
        `That's imprecise from ${nameOf(o)}. Keep the position complicated and the crack gets wider.`,
      ], 'danya-enemy-mistake'),
      trappedYou: (o) => pick([
        `${nameOf(o)} set that trap deliberately. Learn the pattern, because you'll see it again at every rating.`,
        `That was a set trap from ${nameOf(o)}. We're going to study it, so next time it's YOUR weapon.`,
      ], 'danya-enemy-trap'),
      capturedYourBig: (o) => pick([
        `${nameOf(o)} takes the piece. It happens — material comes and goes. The initiative is what matters.`,
        `They collect. Fine, my friend. Now watch what the engine says about compensation.`,
      ], 'danya-enemy-capture'),
      theirThreat: (o) => pick([
        `${nameOf(o)} is threatening something concrete next move. Scan the checks and captures before you plan.`,
        `There's a threat on the board from ${nameOf(o)}. First rule: see it. Second rule: answer it.`,
      ], 'danya-enemy-threat'),
      theirCheck: (o) => pick([
        `A check from ${nameOf(o)}. Answer it, then re-ask the guiding question.`,
        `${nameOf(o)} checks. Expected in these structures. Block, move, or take.`,
      ], 'danya-enemy-check'),
      sloppy: (o) => `${nameOf(o)} plays loose. That's not an insult, it's information — loose players hand you tactics for free, if you're patient enough to wait.`,
      tight: (o) => `${nameOf(o)} is disciplined today. Against tidy players you don't get gifts — you earn everything with small advantages.`,
      aggressive: (o) => `${nameOf(o)} is an aggressive player. Which means: expect contact. Pieces will come at you. Every check and capture needs a second look.`,
      passive: (o) => `${nameOf(o)} is playing passively. That's a style, not a weakness — but it does mean the initiative is there for whoever takes it.`,
      clock: (o) => `Their clock is running down. In time trouble, aggressive players get MORE dangerous, not less. Stay accurate.`,
      tilting: (o) => `${nameOf(o)} is crumbling. This is the phase we talk about in every speedrun: press your advantage, but press it carefully.`,
      fades: (o) => `${nameOf(o)} tends to fade as the game goes on. Keep the position complicated and let the late game do the work.`,
    },
    ambient: {
      captureBig: (p) => pick([
        `Taking the ${p}. Material is material, my friend.`,
        `The ${p} comes off. Concrete chess.`,
      ], 'danya-amb-cap'),
      castle: () => pick([
        `Castling — king safety first. That's the guiding principle, and it never goes out of style.`,
        `King safety. The principle that never goes out of style.`,
      ], 'danya-amb-castle'),
      promotion: () => pick([
        `A promotion. The pawn did the work and now it collects.`,
        `Promotion. Every pawn's dream, realized through technique.`,
      ], 'danya-amb-promo'),
      check: () => pick([
        `Check with tempo.`,
        `Check. The king must answer.`,
      ], 'danya-amb-check'),
      endgame: () => pick([
        `We've reached the endgame. From here: every pawn counts, activate the king.`,
        `Endgame. King activation, pawn structure — this is where technique decides.`,
      ], 'danya-amb-end'),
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

  /* ================= ANNA ================= */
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
      const who = oppName(g, opp);
      const elo = oppElo(opp);
      return pick([
        `Hello my darlings! I'm so excited to review this game against ${who}${elo} with you. Press next, and let's see what we played.`,
        `Hello my darlings! A game against ${who}, a cup of something warm, and a review. That's a good plan. Let's press next.`,
        `Hello my darlings! ${who} is on the other side of the board today${elo}. Let's see if they were paying attention. Press next!`,
      ], 'anna-greet', g && g.moves ? g.moves.length : 0);
    },
    pools: {
      brilliant: [
        `Oh, that is GORGEOUS! A sacrifice — and it works! I love it. Well done darling, that's the kind of move that wins games AND hearts.`,
        `Ahh, beautiful! You gave material for something much bigger. That takes real courage. Brilliant.`,
        `That is a magnificent sacrifice! You calculated it, you trusted it, and it works. I'm genuinely delighted.`,
        `Brilliant! And I don't say that lightly. That's a move with real courage behind it.`,
      ],
      great: [
        `That's the one! The only move that keeps everything together — very well spotted, darling.`,
        `Great move. When there is only ONE good move and you find it, that's real calculation. Beautiful.`,
        `The only good move, found and played. That's the eye we've been training.`,
      ],
      best: [
        `That's exactly the move the engine wanted. You're seeing the board so clearly right now!`,
        `Best move! Keep this up and I'll have nothing left to coach. I love it.`,
        `That's the top choice — well done, keep the rhythm going.`,
        `Perfect. The engine's move, played with confidence.`,
      ],
      forced: [
        `Only move available, so you just play it. No drama, no credit needed.`,
        `Forced, darling. Nothing to judge here.`,
        `Only legal move. We play it and move on.`,
      ],
      mate: [
        `Checkmate! Beautifully done. Take a little bow, you've earned it.`,
        `And that's mate! Clean, calm, done. I'm proud of you.`,
        `Checkmate! Elegant to the very end. Take the win, darling.`,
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
        `Hmm, that leaks a little. We stay calm and we fix it next move.`,
      ],
      inaccuracy: [
        `Hmm, not quite the one — but nothing fatal. We stay positive.`,
        `A small wobble. That's just chess, my darling. Nothing dramatic.`,
        `Slightly loose, but the position is still ours to play.`,
      ],
      miss: [
        `Oh! You were winning RIGHT here, darling! Look at this — the chance was right there!`,
        `Ahh, the big moment slipped away. Don't worry — they come back around, I promise. But let's see what it was.`,
        `The win was right there! Right there! Let's look at it together, so next time we grab it.`,
      ],
      mateMiss: [
        `There was a forced mate here! You'll catch the next one, I promise — but look how pretty this one was.`,
        `A forced mate, missed! Don't worry darling — we'll drill this pattern until it's automatic.`,
      ],
      tricky: [
        `Sneaky! I love it — a little trap, and it worked. Creativity points, darling.`,
        `That's a beautiful little trap. It looks SO innocent! Very well done.`,
        `A trap! With style. I love to see it.`,
      ],
      rant2: [
        `Okay, two in a row now — deep breath, darling. Let's reset, slow down, and find our focus again.`,
        `That's the second one. I'm not angry, I'm just... disappointed. Briefly. Then we move on.`,
      ],
      good: [
        `Nice and steady. Keep it going.`,
        `Solid. I'm happy with that.`,
        `Good. Calm chess. Exactly what we like to see.`,
        `Lovely. Quiet and strong.`,
      ],
      interject: [`Darling,`, `Look at this:`, `Oh,`, `Ahh,`, `My friend,`, `Come on,`, `My goodness,`],
      opener: [`Okay,`, `Right,`, `So:`, `Let's see,`, `Ooh,`],
    },
    hype: {
      queenSac: [
        `OH MY GOD. THE QUEEN SACRIFICE! The queen! Darling, do you have any idea how brave that is? I'm clutching my pearls!`,
        `THE QUEEN! You gave up the QUEEN! Oh my goodness, that is the bravest thing I've seen all week.`,
      ],
      rookSac: [
        `THE ROOK GOES! An entire rook, offered up! I can't watch... I have to watch. It's beautiful.`,
        `An entire ROOK, sacrificed! My goodness. That's commitment.`,
      ],
      pieceSac: [
        `A sacrifice! A real one! Darling, this is the chess that makes people fall in love with the game.`,
        `Material for the attack! That's the romantic chess right there.`,
      ],
      brilliant: [
        `BRILLIANT! That's the official word and it's also MY word. Frame this position. Put it on the wall.`,
        `BRILLIANT! Certified! Oh I'm so proud.`,
      ],
      mateSoon: [
        `And now mate is coming! Stay with me, darlings — watch how it's finished. Elegant, I promise.`,
        `Mate is coming! Watch the technique — elegant, like a good finish should be.`,
      ],
      smackQueen: [
        `THE QUEEN FALLS! Oh, that's brutal. That's SO brutal. I love it.`,
        `THE QUEEN IS DOWN! Just like that! Oh, delicious.`,
      ],
      hanging: [
        `Their pieces are just sitting there, undefended. That's not a position, that's a buffet.`,
        `Undefended pieces everywhere! It's a buffet, darling, and we're hungry.`,
      ],
    },
    enemy: {
      intro: (o) => `We're playing ${nameOf(o)} today. `,
      goodMove: (o) => pick([
        `That was a nice move by ${nameOf(o)}, I'll give them that. We answer with something nicer.`,
        `Ooh, well played by ${nameOf(o)}. Okay. We stay classy and we stay precise.`,
        `${nameOf(o)} finds the good move. Fine — we knew they could play. Now we out-play.`,
      ], 'anna-enemy-good'),
      blunderedNow: (o) => pick([
        `Ahh, ${nameOf(o)} just gave us something. We accept with gratitude and no mercy.`,
        `Oh! ${nameOf(o)} cracks! Right there! That's our moment, darling — take it with both hands.`,
        `${nameOf(o)} blunders! The position is ours now. Elegant, calm, merciless.`,
      ], 'anna-enemy-blunder'),
      mistakeNow: (o) => pick([
        `${nameOf(o)} wobbles a little. That's our opening, darling — let's walk through it politely.`,
        `A slip from ${nameOf(o)}. We stay patient and we take exactly what's offered.`,
        `That's loose from ${nameOf(o)}. Patience, darling. The door is opening.`,
      ], 'anna-enemy-mistake'),
      trappedYou: (o) => pick([
        `${nameOf(o)} wove that little web. Clever! Not nice, but clever.`,
        `Oh, that trap from ${nameOf(o)} was well hidden. We learn it, and then it's ours.`,
      ], 'anna-enemy-trap'),
      capturedYourBig: (o) => pick([
        `And they take. It happens, darling. Material is temporary — the attack is forever.`,
        `${nameOf(o)} collects the piece. Okay. Now we make it count double.`,
      ], 'anna-enemy-capture'),
      theirThreat: (o) => pick([
        `Careful — ${nameOf(o)} is lining something up. Let's not walk into anything pretty... on their side.`,
        `There's a threat from ${nameOf(o)}. We see it, we answer it, we move on.`,
      ], 'anna-enemy-threat'),
      theirCheck: (o) => pick([
        `A check from ${nameOf(o)}. We answer politely and carry on.`,
        `${nameOf(o)} checks. Rude! But manageable.`,
      ], 'anna-enemy-check'),
      sloppy: (o) => `${nameOf(o)} is a bit generous with chances. Sweet of them. We'll be polite and take every single one.`,
      tight: (o) => `${nameOf(o)} keeps things tidy. Fine — we like a challenge, don't we darlings?`,
      aggressive: (o) => `${nameOf(o)} comes at you. Every check will matter, so let's keep an eye on the king together.`,
      passive: (o) => `${nameOf(o)} is waiting for us to make the running. Alright — we'll come to them, on our terms.`,
      clock: (o) => `Their clock! Look at that. Patience is a virtue, darlings, and it's about to pay the bills.`,
      tilting: (o) => `${nameOf(o)} is coming apart. Stay classy, stay precise — that's how you finish these.`,
      fades: (o) => `${nameOf(o)} fades in the long run. So let's make it a long run, shall we?`,
    },
    ambient: {
      captureBig: (p) => pick([
        `Taking the ${p} — well spotted, that's clean.`,
        `The ${p} comes off the board. Clean work.`,
      ], 'anna-amb-cap'),
      castle: () => pick([
        `Castling. Tucking the king in safely. Lovely.`,
        `King safety first. Always lovely to see.`,
      ], 'anna-amb-castle'),
      promotion: () => pick([
        `A promotion! From little pawn to queen. The classic story, and I love it every time.`,
        `A new queen is born! The classic story.`,
      ], 'anna-amb-promo'),
      check: () => pick([
        `Check! Just a little reminder who's asking the questions.`,
        `Check! The king must answer.`,
      ], 'anna-amb-check'),
      endgame: () => pick([
        `Welcome to the endgame, darling. Every pawn is precious now.`,
        `Endgame! Every pawn is a future queen.`,
      ], 'anna-amb-end'),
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

  /* ================= MAGNUS ================= */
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
      const who = oppName(g, opp);
      const elo = oppElo(opp, ' (');
      return pick([
        `Alright. Let's look at your game against ${who}${elo ? elo + ')' : ''}. I'll be honest with you — I'm always honest, it's a problem.`,
        `${who}, then. Fine. Press next and we'll see what you did. I've seen worse. I've also seen much, much better.`,
        `Okay. A game. Against ${who}. Let's review it, and I'll try to keep the sighing to a minimum.`,
        `${who}. Fine. I've played a few games in my life. Let's see if you have too. Press next.`,
      ], 'magnus-greet', g && g.moves ? g.moves.length : 0);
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
      intro: (o) => `${nameOf(o)}. Alright. `,
      goodMove: (o) => pick([
        `Good move by ${nameOf(o)}, I'll admit it. Grudgingly.`,
        `${nameOf(o)} played the strong move. Fine. It's still a long game.`,
        `Well, that's accurate from ${nameOf(o)}. Annoying, but accurate.`,
      ], 'magnus-enemy-good'),
      blunderedNow: (o) => pick([
        `And there it is. ${nameOf(o)} returns the favor. In chess we call this parity. Politely.`,
        `${nameOf(o)} blunders. There you go. The position is a gift now — I'd take it.`,
        `There it is. ${nameOf(o)} cracks. I've won world championships off moments like this.`,
      ], 'magnus-enemy-blunder'),
      mistakeNow: (o) => pick([
        `${nameOf(o)} drifts. Not decisive yet. But I'd take drift over sharp any day.`,
        `A small slip from ${nameOf(o)}. In a long game, small slips compound. That's the whole sport.`,
      ], 'magnus-enemy-mistake'),
      trappedYou: (o) => pick([
        `${nameOf(o)} planned that. Which is more than I expected, so — credit.`,
        `A set trap from ${nameOf(o)}. Unusual. I'm almost proud of them.`,
      ], 'magnus-enemy-trap'),
      capturedYourBig: (o) => pick([
        `And they take. Material changes hands. The rest of the game changes minds.`,
        `${nameOf(o)} collects. Fine. I've won plenty of games down material.`,
      ], 'magnus-enemy-capture'),
      theirThreat: (o) => pick([
        `There's a threat from ${nameOf(o)}. I'd see it. You should too.`,
        `${nameOf(o)} is up to something. Standard procedure: look at what they want, then don't allow it.`,
      ], 'magnus-enemy-threat'),
      theirCheck: (o) => pick([
        `A check from ${nameOf(o)}. Answer it. Checks are rarely checkmate.`,
        `${nameOf(o)} checks. Fine. The king moves, the game continues.`,
      ], 'magnus-enemy-check'),
      sloppy: (o) => `${nameOf(o)} is leaking moves. At some point that becomes a pattern, and patterns become points. For us.`,
      tight: (o) => `${nameOf(o)} doesn't give much away. Annoying. We'll grind instead.`,
      aggressive: (o) => `${nameOf(o)} plays sharply. Fine. Sharp play cuts both ways.`,
      passive: (o) => `${nameOf(o)} is waiting. Waiting is a strategy. It's just not a very good one against someone paying attention.`,
      clock: (o) => `Their clock is worse than their position, which takes some doing. We'll take both.`,
      tilting: (o) => `${nameOf(o)} is unravelling. When someone unravels, stay calm and hand them more rope.`,
      fades: (o) => `${nameOf(o)} fades late. So we keep the game alive and let nature take its course.`,
    },
    ambient: {
      captureBig: (p) => pick([
        `The ${p} is off the board. Good. One less thing to worry about.`,
        `The ${p} comes off. Fine.`,
      ], 'magnus-amb-cap'),
      castle: () => pick([
        `Castling. The bare minimum of king safety. Good.`,
        `Castle. Fine. The king thanks you.`,
      ], 'magnus-amb-castle'),
      promotion: () => pick([
        `A new queen. Finally some ambition.`,
        `Promotion. The pawn gets the crown.`,
      ], 'magnus-amb-promo'),
      check: () => pick([
        `Check. Annoying, for them.`,
        `Check. The king has to move. Tragic.`,
      ], 'magnus-amb-check'),
      endgame: () => pick([
        `Endgame. My favorite part. Let's see if you know what you're doing.`,
        `Endgame. Where the real chess happens.`,
      ], 'magnus-amb-end'),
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

/* ------------------------------------------------------------------ *
 * public API
 * ------------------------------------------------------------------ */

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
