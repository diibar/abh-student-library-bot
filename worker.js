const utf = new TextEncoder();

async function sign(token, label) {
  const key = await crypto.subtle.importKey(
    "raw",
    utf.encode(token),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const bytes = await crypto.subtle.sign("HMAC", key, utf.encode(label));
  return [...new Uint8Array(bytes)]
    .map(n => n.toString(16).padStart(2, "0"))
    .join("");
}

const button = (text, callback_data) => ({ text, callback_data });
const protectedPath = "/telegram";

async function install(req, env) {
  const db = env.DB;
  const body = await req.json();
  const q = (sql, ...v) => db.prepare(sql).bind(...v);

  if (body.action === "begin") {
    await db.batch([
      q("CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY, fingerprint TEXT, owner INTEGER, active INTEGER, ready INTEGER DEFAULT 0)"),
      q("CREATE TABLE IF NOT EXISTS subject(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_key TEXT UNIQUE NOT NULL)"),
      q("CREATE TABLE IF NOT EXISTS document(id INTEGER PRIMARY KEY AUTOINCREMENT, subject_id INTEGER NOT NULL REFERENCES subject(id) ON DELETE CASCADE, title TEXT NOT NULL, file_id TEXT NOT NULL, unique_id TEXT NOT NULL, UNIQUE(subject_id, unique_id))"),
      q("INSERT OR IGNORE INTO config(id, fingerprint) VALUES(1, ?)", body.fingerprint)
    ]);
  }

  const state = await q("SELECT * FROM config WHERE id=1").first();
  if (state.fingerprint !== body.fingerprint) {
    return new Response("Different catalog", { status: 409 });
  }
  if (state.ready) return Response.json({ ready: true });

  if (body.action === "rows") {
    const sql = body.table === "subject"
      ? "INSERT OR IGNORE INTO subject(id, name, name_key) VALUES(?, ?, ?)"
      : "INSERT OR IGNORE INTO document(id, subject_id, title, file_id, unique_id) VALUES(?, ?, ?, ?, ?)";

    if (body.rows.length) {
      await db.batch(body.rows.map(row => q(sql, ...row)));
    }
  }

  if (body.action === "finish") {
    const counts = await q(`
      SELECT
        (SELECT count(*) FROM subject) AS s,
        (SELECT count(*) FROM document) AS d
    `).first();

    if (counts.s !== body.subjects || counts.d !== body.documents) {
      return new Response("Incomplete import", { status: 409 });
    }

    const ops = [];
    if (body.maxSubject > 0) {
      ops.push(q(
        "INSERT OR IGNORE INTO subject VALUES(?, ?, ?)",
        body.maxSubject, "", body.placeholder
      ));

      if (body.maxDocument > 0) {
        ops.push(q(
          "INSERT OR IGNORE INTO document VALUES(?, ?, ?, ?, ?)",
          body.maxDocument, body.maxSubject, "", "", body.placeholder
        ));
        ops.push(q(
          "DELETE FROM document WHERE unique_id=? AND file_id=''",
          body.placeholder
        ));
      }

      ops.push(q(
        "DELETE FROM subject WHERE name_key=? AND name=''",
        body.placeholder
      ));
    }

    ops.push(q(
      "UPDATE config SET owner=?, active=?, ready=1 WHERE id=1",
      body.owner, body.active
    ));
    await db.batch(ops);
    return Response.json({ ready: true });
  }

  return Response.json({ ready: false });
}

async function processUpdate(update, env) {
  const cb = update.callback_query;
  const msg = cb?.message ?? update.message;
  const chat = msg?.chat?.id;
  const user = (cb ?? msg)?.from?.id;

  if (!chat || msg.chat.type !== "private" || chat !== user) return;

  const db = env.DB;
  const q = (sql, ...v) => db.prepare(sql).bind(...v);
  const state = await q("SELECT owner, active, ready FROM config WHERE id=1").first();
  if (!state?.ready) throw Error("Catalog not ready");

  const admin = chat === state.owner;

  async function tg(method, fields) {
    const r = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields)
    });

    if (!r.ok && r.status !== 403 && r.status !== 400) {
      throw Error("Telegram " + r.status);
    }
    if (r.status === 400 && method === "sendDocument") {
      await say("Ֆայլը չհաջողվեց ուղարկել։ Տեղեկացրու ադմինին։");
    }
  }

  async function say(text, rows = [], edit = false) {
    const fields = { chat_id: chat, text };
    if (rows.length) fields.reply_markup = { inline_keyboard: rows };
    if (edit) fields.message_id = msg.message_id;
    await tg(edit ? "editMessageText" : "sendMessage", fields);
  }

  const years = [
    "Դեռ չդասավորված",
    "Առաջին կուրս",
    "Երկրորդ կուրս",
    "Երրորդ կուրս",
    "Չորրորդ կուրս"
  ];

  await q(`
    CREATE TABLE IF NOT EXISTS subject_year(
      subject_id INTEGER PRIMARY KEY REFERENCES subject(id) ON DELETE CASCADE,
      year INTEGER NOT NULL CHECK(year BETWEEN 1 AND 4)
    )
  `).run();

  async function home() {
    const rows = years.slice(1).map((label, index) => [
      button(label, "year:" + (index + 1) + ":0")
    ]);

    const pending = await q(`
      SELECT 1 FROM subject s
      WHERE NOT EXISTS (
        SELECT 1 FROM subject_year y WHERE y.subject_id=s.id
      )
      LIMIT 1
    `).first();

    if (pending) rows.push([button(years[0], "year:0:0")]);

    let text = "Ընտրիր կուրսը։";
    if (admin) {
      text += "\nԱռարկան դասավորելու համար բացիր այն և սեղմիր «Ընտրել կուրսը»։ Ավելացնել՝ /add, ջնջել՝ /delete։";
    }
    return say(text, rows, Boolean(cb));
  }

  async function yearMenu(year, page) {
    const { results } = await q(`
      SELECT s.id, s.name
      FROM subject s
      LEFT JOIN subject_year y ON y.subject_id=s.id
      WHERE COALESCE(y.year, 0)=?
      ORDER BY s.name_key
      LIMIT 9 OFFSET ?
    `, year, page * 8).all();

    const rows = results.slice(0, 8).map(s => [
      button(s.name, "menu:" + s.id + ":0")
    ]);

    const nav = [];
    if (page) nav.push(button("‹ Նախորդ", "year:" + year + ":" + (page - 1)));
    if (results.length > 8) nav.push(button("Հաջորդ ›", "year:" + year + ":" + (page + 1)));
    if (nav.length) rows.push(nav);

    if (year >= 1 && year <= 4) {
      rows.unshift([button("Առարկաները ու կրեդիտները", "credits:" + year)]);
    }

    rows.push([button("‹ Կուրսեր", "menu:0:0")]);

    const text = years[year] + " · " +
      (results.length ? "Ընտրիր առարկան։" : "Դեռ առարկաներ չկան։");
    return say(text, rows, Boolean(cb));
  }

  function yearChoices(id) {
    return years.slice(1).map((label, index) => [
      button(label, "assign:" + id + ":" + (index + 1))
    ]);
  }

  async function menu(sub = 0, page = 0, del = false) {
    if (!sub && !del) return home();

    const mode = del ? "remove" : "menu";
    const offset = page * 8;

    const list = sub
      ? await q(
          "SELECT id, title AS label FROM document WHERE subject_id=? ORDER BY id LIMIT 9 OFFSET ?",
          sub, offset
        ).all()
      : await q(
          "SELECT id, name AS label FROM subject ORDER BY name_key LIMIT 9 OFFSET ?",
          offset
        ).all();

    let text;
    if (sub) {
      const subject = await q("SELECT name FROM subject WHERE id=?", sub).first();
      if (!subject) return say("Առարկան հեռացված է։ Սեղմիր /start։");

      const prompt = del
        ? "Ընտրիր ջնջվող նյութը։"
        : list.results.length ? "Ընտրիր ֆայլը։" : "Առայժմ ֆայլեր չկան։";
      text = "📚 " + subject.name + "\n" + prompt;
    } else {
      text = list.results.length ? "Ընտրիր առարկան։" : "Առայժմ նյութեր չկան։";
      if (admin) text += "\nԱվելացնել՝ /add Առարկայի անունը։ Ջնջել՝ /delete։";
    }

    const rows = list.results.slice(0, 8).map(x => {
      const action = sub
        ? (del ? "ask:d:" : "file:") + x.id
        : mode + ":" + x.id + ":0";
      return [button(x.label, action)];
    });

    const nav = [];
    if (page) nav.push(button("‹ Նախորդ", mode + ":" + sub + ":" + (page - 1)));
    if (list.results.length > 8) {
      nav.push(button("Հաջորդ ›", mode + ":" + sub + ":" + (page + 1)));
    }
    if (nav.length) rows.push(nav);

    if (sub && del) rows.push([button("Ջնջել ամբողջ առարկան", "ask:s:" + sub)]);

    if (sub && !del) {
      const link = await q("SELECT year FROM subject_year WHERE subject_id=?", sub).first();
      const year = link?.year ?? 0;
      if (admin) rows.push([button("Ընտրել կուրսը", "choose:" + sub)]);
      rows.push([button("‹ " + years[year], "year:" + year + ":0")]);
    } else if (sub) {
      rows.push([button("‹ Բոլոր առարկաները", mode + ":0:0")]);
    }

    await say(text, rows, Boolean(cb));
  }

  if (cb) {
    await tg("answerCallbackQuery", { callback_query_id: cb.id });
    const data = cb.data ?? "";
    const creditsButton = data.match(/^credits:([1-4])$/);
  if (creditsButton) {
    const year = Number(creditsButton[1]);
    const tableExists = await q(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='course_credits'"
    ).first();

    const saved = tableExists
      ? await q("SELECT body FROM course_credits WHERE year=?", year).first()
      : null;

      const body = saved?.body ?? "Այս կուրսի կրեդիտների ցանկը դեռ չի լրացվել։";
      const text = years[year] + "\nԱռարկաները ու կրեդիտները\n\n" + body;

      return say(text, [[button("‹ Հետ", "year:" + year + ":0")]], true);
  }


    let selection = data.match(/^year:([0-4]):(\d{1,8})$/);
    if (selection) return yearMenu(+selection[1], +selection[2]);

    selection = data.match(/^choose:(\d+)$/);
    if (admin && selection) {
      const id = +selection[1];
      const item = await q("SELECT name FROM subject WHERE id=?", id).first();
      if (!item) return home();
      return say(
        "Ընտրիր «" + item.name + "» առարկայի կուրսը։",
        [...yearChoices(id), [button("‹ Հետ", "menu:" + id + ":0")]],
        true
      );
    }

    selection = data.match(/^assign:(\d+):([1-4])$/);
    if (admin && selection) {
      const id = +selection[1];
      const year = +selection[2];
      await q(`
        INSERT INTO subject_year(subject_id, year)
        SELECT id, ? FROM subject WHERE id=?
        ON CONFLICT(subject_id) DO UPDATE SET year=excluded.year
      `, year, id).run();
      return yearMenu(year, 0);
    }

    let m = data.match(/^(menu|remove):(\d+):(\d+)$/);
    if (m && (m[1] === "menu" || admin)) {
      return menu(+m[2], +m[3], m[1] === "remove");
    }

    m = data.match(/^file:(\d+)$/);
    if (m) {
      const file = await q("SELECT * FROM document WHERE id=?", +m[1]).first();
      if (file) {
        return tg("sendDocument", {
          chat_id: chat, document: file.file_id, caption: file.title
        });
      }
      return say("Ֆայլը հեռացված է։ Սեղմիր /start։");
    }

    m = data.match(/^(ask|erase):([ds]):(\d+)$/);
    if (admin && m) {
      const [, action, kind, id] = m;
      const subject = kind === "s";
      const item = await q(
        subject
          ? "SELECT name AS label FROM subject WHERE id=?"
          : "SELECT title AS label FROM document WHERE id=?",
        +id
      ).first();

      if (!item) return say("Արդեն հեռացված է։");

      if (action === "ask") {
        return say(
          "Ջնջե՞լ «" + item.label + "» " +
            (subject ? "առարկան և դրա բոլոր ֆայլերը։" : "ֆայլը։"),
          [[
            button("Այո, ջնջել", "erase:" + kind + ":" + id),
            button("Չեղարկել", "menu:0:0")
          ]],
          true
        );
      }

      if (subject) {
        await db.batch([
          q("UPDATE config SET active=NULL WHERE active=?", +id),
          q("DELETE FROM subject WHERE id=?", +id)
        ]);
      } else {
        await q("DELETE FROM document WHERE id=?", +id).run();
      }

      return say("Ջնջված է։", [[button("Բոլոր առարկաները", "menu:0:0")]], true);
    }
    return;
  }

  const parts = (msg.text ?? "").trim().split(/\s+/);
  const cmd = parts.shift().split("@")[0].toLowerCase();

  if (cmd === "/start" && admin) {
    await q("UPDATE config SET active=NULL WHERE id=1").run();
  }
if (admin && cmd === "/credits") {
  const input = msg.text.trim().match(
    /^\/credits(?:@\w+)?\s+([1-4])\s+([\s\S]+)$/i
  );

  if (!input) {
    return say(
      "Գրիր /credits և կուրսի համարը, իսկ հաջորդ տողերում՝ առարկաներն ու կրեդիտները։\n\n" +
      "Օրինակ՝\n/credits 1\nԱռարկայի անուն — 5 կրեդիտ"
    );
  }

  const year = Number(input[1]);
  const body = input[2].trim();

  if (body.length > 3900) {
    return say("Ցանկը մի փոքր կրճատիր․ առավելագույնը 3900 նիշ է։");
  }

  await q(`
    CREATE TABLE IF NOT EXISTS course_credits (
      year INTEGER PRIMARY KEY CHECK(year BETWEEN 1 AND 4),
      body TEXT NOT NULL
    )
  `).run();

  await q(`
    INSERT INTO course_credits(year, body) VALUES(?, ?)
    ON CONFLICT(year) DO UPDATE SET body=excluded.body
  `, year, body).run();

  return say(
    "Պահվեց․ " + years[year] + "։",
    [[button("Դիտել ցանկը", "credits:" + year)]]
  );
}

  if (admin && cmd === "/delete") return menu(0, 0, true);

  if (admin && cmd === "/add") {
    const name = parts.join(" ");
    if (!name || name.length > 80) return say("Օրինակ՝ /add Մեքենայական ուսուցում");
    const key = name.toLowerCase();

    await db.batch([
      q("INSERT OR IGNORE INTO subject(name, name_key) VALUES(?, ?)", name, key),
      q("UPDATE config SET active=(SELECT id FROM subject WHERE name_key=?) WHERE id=1", key)
    ]);

    const entry = await q(`
      SELECT s.id, y.year FROM subject s
      LEFT JOIN subject_year y ON y.subject_id=s.id
      WHERE name_key=?
    `, key).first();

    const note = entry.year
      ? "Կուրս՝ " + years[entry.year] + "։"
      : "Ընտրիր կուրսը ներքևի կոճակներով։";

    return say(
      "Բացված առարկան՝ «" + name + "»։ " + note +
        " Ուղարկիր նյութերը որպես 📎 File։ Ավարտելիս՝ /start։",
      entry.year ? [] : yearChoices(entry.id)
    );
  }

  if (admin && msg.document) {
    if (!state.active) return say("Նախ ընտրիր առարկան՝ /add Առարկայի անունը։");

    const d = msg.document;
    const title = (msg.caption?.trim() || d.file_name || "Նյութ").slice(0, 100);

    await q(`
      INSERT INTO document(subject_id, title, file_id, unique_id)
      VALUES(?, ?, ?, ?)
      ON CONFLICT(subject_id, unique_id) DO UPDATE
      SET title=excluded.title, file_id=excluded.file_id
    `, state.active, title, d.file_id, d.file_unique_id).run();

    return say("Պահված է՝ " + title + "։");
  }

  return menu();
}

export default {
  async fetch(req, env) {
    if (!env.BOT_TOKEN || !env.DB) {
      return new Response("Configure BOT_TOKEN and DB", { status: 503 });
    }

    const path = new URL(req.url).pathname;

    if (path === "/verify" && req.method === "POST") {
      const nonce = await req.text();
      if (!/^[0-9a-f]{48}$/.test(nonce)) return new Response("", { status: 400 });
      return new Response(await sign(env.BOT_TOKEN, "verify:" + nonce));
    }

    if (
      path === "/install" &&
      req.method === "POST" &&
      req.headers.get("Authorization") === "Bearer " + await sign(env.BOT_TOKEN, "install")
    ) {
      return install(req, env);
    }

    if (
      path === protectedPath &&
      req.method === "POST" &&
      req.headers.get("X-Telegram-Bot-Api-Secret-Token") === await sign(env.BOT_TOKEN, "telegram")
    ) {
      await processUpdate(await req.json(), env);
      return new Response("ok");
    }

    return new Response("TT Gradaran");
  }
};