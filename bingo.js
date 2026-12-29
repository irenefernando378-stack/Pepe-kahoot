const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

module.exports = function setupBingo(app) {
  const express = require("express");

  const categories = [
    "ambo",
    "terno",
    "quaterna",
    "cinquina",
    "tombola"
  ];

  const songs = {
    ambo: {
      title: "Mamma Mia",
      artist: "ABBA",
      file: "mamma-mia.mp3"
    },
    terno: {
      title: "Rasputin",
      artist: "Boney M.",
      file: "rasputin.mp3"
    },
    quaterna: {
      title: "Y.M.C.A.",
      artist: "Village People",
      file: "ymca.mp3"
    },
    cinquina: {
      title: "The Final Countdown",
      artist: "Europe",
      file: "final-countdown.mp3"
    },
    tombola: {
      title: "We Are the Champions",
      artist: "Queen",
      file: "we-are-the-champions.mp3"
    }
  };

  const audioDir = path.join(__dirname, "bingo-audio");
  const saveFile = process.env.BINGO_STATE_FILE ||
    path.join(__dirname, "bingo-state.json");

  const hosts = new Set();
  let timer = null;

  function newGame() {
    return {
      id: crypto.randomUUID(),
      drawn: [],
      players: [],
      winners: {},
      queue: [],
      celebration: null,
      status: "waiting"
    };
  }

  let game = newGame();

  try {
    if (fs.existsSync(saveFile)) {
      game = JSON.parse(fs.readFileSync(saveFile, "utf8"));
    }
  } catch (error) {
    console.error("Bingo restore error:", error);
  }

  function save() {
    fs.writeFileSync(
      saveFile + ".tmp",
      JSON.stringify(game)
    );

    fs.renameSync(saveFile + ".tmp", saveFile);
  }

  function random(max) {
    return crypto.randomInt(max);
  }

  function shuffle(array) {
    const result = [...array];

    for (let i = result.length - 1; i > 0; i--) {
      const j = random(i + 1);
      [result[i], result[j]] = [result[j], result[i]];
    }

    return result;
  }

  function generateTicket() {
    while (true) {
      const ticket = Array.from(
        { length: 3 },
        () => Array(9).fill(null)
      );

      const positions = Array.from(
        { length: 3 },
        () => shuffle(
          Array.from({ length: 9 }, (_, i) => i)
        ).slice(0, 5)
      );

      const valid = Array.from(
        { length: 9 },
        (_, col) => positions.some(row => row.includes(col))
      ).every(Boolean);

      if (!valid) continue;

      for (let col = 0; col < 9; col++) {
        const min = col === 0 ? 1 : col * 10;
        const max = col === 8 ? 90 : col * 10 + 9;

        const available = Array.from(
          { length: max - min + 1 },
          (_, i) => min + i
        );

        const rows = [0, 1, 2].filter(
          row => positions[row].includes(col)
        );

        const numbers = shuffle(available)
          .slice(0, rows.length)
          .sort((a, b) => a - b);

        rows.forEach((row, i) => {
          ticket[row][col] = numbers[i];
        });
      }

      return ticket;
    }
  }

  function uniqueTicket() {
    const existing = new Set(
      game.players.map(player =>
        JSON.stringify(
          player.ticket.flat().filter(Boolean)
            .sort((a, b) => a - b)
        )
      )
    );

    while (true) {
      const ticket = generateTicket();

      const signature = JSON.stringify(
        ticket.flat().filter(Boolean)
          .sort((a, b) => a - b)
      );

      if (!existing.has(signature)) {
        return ticket;
      }
    }
  }

  function getPlayer(token) {
    return game.players.find(
      player => player.token === token
    );
  }

  function isHost(token) {
    return hosts.has(token);
  }

  function audioExists(file) {
    return fs.existsSync(path.join(audioDir, file));
  }

  function publicState(token) {
    const player = getPlayer(token);

    if (player) {
      player.lastSeen = Date.now();
    }

    return {
      gameId: game.id,
      drawn: game.drawn,
      status: game.status,
      connected: game.players.filter(
        player => Date.now() - player.lastSeen < 15000
      ).length,
      winners: game.winners,
      celebration: game.celebration,
      backgroundAudio: audioExists("background.mp3")
        ? "/bingo-audio/background.mp3"
        : null,
      me: player ? {
        id: player.id,
        nickname: player.nickname,
        ticket: player.ticket
      } : null
    };
  }

  function checkWinners() {
    const drawn = new Set(game.drawn);

    const results = game.players.map(player => {
      const counts = player.ticket.map(row =>
        row.filter(n => n !== null && drawn.has(n)).length
      );

      return {
        player,
        maxRow: Math.max(...counts),
        total: counts.reduce((a, b) => a + b, 0)
      };
    });

    categories.forEach((category, index) => {
      if (game.winners[category]) return;

      const eligible = results.filter(result => {
        if (category === "tombola") {
          return result.total === 15;
        }

        return result.maxRow >= index + 2;
      });

      if (!eligible.length) return;

      const winner = eligible[random(eligible.length)].player;
      const song = songs[category];

      const start = Number(
        process.env[
          "BINGO_" + category.toUpperCase() + "_START"
        ] || 0
      );

      const award = {
        id: crypto.randomUUID(),
        category,
        playerId: winner.id,
        nickname: winner.nickname,
        number: game.drawn[game.drawn.length - 1],
        song: song.title,
        artist: song.artist,
        audioUrl: audioExists(song.file)
          ? "/bingo-audio/" + song.file
          : null,
        start: Number.isFinite(start) && start >= 0
          ? start
          : 0,
        duration: 25
      };

      game.winners[category] = award;
      game.queue.push(award);
    });
  }

  function scheduleCelebration() {
    clearTimeout(timer);

    if (!game.celebration) return;

    const delay = Math.max(
      0,
      game.celebration.endsAt - Date.now()
    );

    timer = setTimeout(() => {
      nextCelebration();
    }, delay);
  }

  function nextCelebration() {
    clearTimeout(timer);

    if (game.queue.length > 0) {
      game.celebration = game.queue.shift();

      game.celebration.endsAt =
        Date.now() + game.celebration.duration * 1000;

      game.status = "celebrating";

      save();
      scheduleCelebration();

      return;
    }

    game.celebration = null;

    game.status = game.winners.tombola ||
      game.drawn.length === 90
      ? "finished"
      : "playing";

    save();
  }

  if (game.celebration) {
    scheduleCelebration();
  }

  app.get("/bingo", (req, res) => {
    res.sendFile(path.join(__dirname, "bingo.html"));
  });

  app.use(
    "/bingo-audio",
    express.static(audioDir)
  );

  const router = express.Router();

  router.use(express.json({ limit: "16kb" }));

  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.post("/host", (req, res) => {
    const password = process.env.BINGO_HOST_PASSWORD;

    if (!password) {
      return res.status(503).json({
        error: "Host password not configured"
      });
    }

    if (req.body.password !== password) {
      return res.status(403).json({
        error: "Incorrect password"
      });
    }

    const token = crypto.randomBytes(32).toString("hex");

    hosts.add(token);

    res.json({ token });
  });

  router.post("/join", (req, res) => {
    const previous = getPlayer(req.body.resumeToken);

    if (previous) {
      previous.lastSeen = Date.now();

      return res.json({
        token: previous.token
      });
    }

    const nickname = String(
      req.body.nickname || ""
    ).trim().slice(0, 24);

    if (!nickname) {
      return res.status(400).json({
        error: "Nickname required"
      });
    }

    if (game.status !== "waiting") {
      return res.status(409).json({
        error: "Game already started"
      });
    }

    if (game.players.length >= 60) {
      return res.status(409).json({
        error: "Game full"
      });
    }

    const player = {
      id: crypto.randomUUID(),
      token: crypto.randomBytes(32).toString("hex"),
      nickname,
      ticket: uniqueTicket(),
      lastSeen: Date.now()
    };

    game.players.push(player);

    save();

    res.json({
      token: player.token
    });
  });

  router.post("/state", (req, res) => {
    const token = req.body.token;

    if (!isHost(token) && !getPlayer(token)) {
      return res.status(403).json({
        error: "Invalid session"
      });
    }

    res.json(publicState(token));
  });

  function hostOnly(req, res, next) {
    if (!isHost(req.body.token)) {
      return res.status(403).json({
        error: "Host access required"
      });
    }

    next();
  }

  router.post("/draw", hostOnly, (req, res) => {
    if (
      game.status === "celebrating" ||
      game.status === "finished"
    ) {
      return res.status(409).json({
        error: "Draw unavailable"
      });
    }

    if (!game.players.length) {
      return res.status(409).json({
        error: "No players"
      });
    }

    const alreadyDrawn = new Set(game.drawn);

    const remaining = Array.from(
      { length: 90 },
      (_, i) => i + 1
    ).filter(n => !alreadyDrawn.has(n));

    if (!remaining.length) {
      game.status = "finished";

      save();

      return res.json(publicState(req.body.token));
    }

    const number = remaining[random(remaining.length)];

    game.drawn.push(number);
    game.status = "playing";

    checkWinners();

    if (game.queue.length) {
      nextCelebration();
    } else {
      if (game.drawn.length === 90) {
        game.status = "finished";
      }

      save();
    }

    res.json(publicState(req.body.token));
  });

  router.post("/resume", hostOnly, (req, res) => {
    if (game.status === "celebrating") {
      if (
        game.celebration &&
        Date.now() < game.celebration.endsAt
      ) {
        return res.json(publicState(req.body.token));
      }

      nextCelebration();
    }

    res.json(publicState(req.body.token));
  });

  router.post("/reset", hostOnly, (req, res) => {
    clearTimeout(timer);

    const previousPlayers = game.players.map(player => ({
      id: player.id,
      token: player.token,
      nickname: player.nickname,
      lastSeen: player.lastSeen
    }));

    game = newGame();

    previousPlayers.forEach(player => {
      player.ticket = uniqueTicket();
      game.players.push(player);
    });

    save();

    res.json(publicState(req.body.token));
  });

  app.use("/api/bingo", router);
};
