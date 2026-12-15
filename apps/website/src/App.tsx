import { useEffect, useState } from "react";
import { api, type ApiGame, type ApiUser, type ApiVersion } from "./api";

function useRoute(): [string, (p: string) => void] {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = (p: string) => { window.history.pushState(null, "", p); setPath(p); window.scrollTo(0, 0); };
  return [path, go];
}

const NAV: Array<[string, string]> = [
  ["/", "Home"], ["/games", "Games"], ["/developer", "Create"],
  ["/download", "Download"], ["/help", "Help"],
];

export default function App() {
  const [path, go] = useRoute();
  const [user, setUser] = useState<ApiUser | null>(null);
  useEffect(() => { api.me().then((r) => setUser(r.user)).catch(() => setUser(null)); }, []);

  const link = (p: string) => (e: React.MouseEvent) => { e.preventDefault(); go(p); };

  return (
    <div className="shell">
      <header className="topbar">
        <a className="logo" href="/" onClick={link("/")}>GAME<span>VERSE</span></a>
        <nav aria-label="Main">
          {NAV.map(([p, label]) => (
            <a key={p} href={p} onClick={link(p)} className={path === p ? "active" : ""}>{label}</a>
          ))}
        </nav>
        <div className="account">
          {user ? (
            <>
              <a href="/dashboard" onClick={link("/dashboard")}>{user.username}</a>
              <button onClick={() => api.logout().then(() => { setUser(null); go("/"); })}>Log out</button>
            </>
          ) : (
            <>
              <a href="/login" onClick={link("/login")}>Log in</a>
              <a className="btn small" href="/register" onClick={link("/register")}>Sign up</a>
            </>
          )}
        </div>
      </header>

      <main>
        {path === "/" && <Home go={go} />}
        {path === "/games" && <Games />}
        {path === "/download" && <Download />}
        {path === "/login" && <AuthForm mode="login" go={go} setUser={setUser} />}
        {path === "/register" && <AuthForm mode="register" go={go} setUser={setUser} />}
        {path === "/forgot-password" && (
          <section className="page"><h1>Forgot password</h1>
            <p>Password reset by email is not available yet — it needs the email provider
            setup tracked in Phase 1 of TASKS.md. It will appear here when live.</p></section>
        )}
        {(path === "/dashboard" || path === "/profile" || path === "/settings") &&
          <Dashboard user={user} setUser={setUser} go={go} />}
        {path.startsWith("/developer") && <Developer user={user} setUser={setUser} go={go} path={path} />}
        {path === "/about" && <Static title="About GameVerse" body="GameVerse is a user-generated gaming platform. Create and publish games from this website; play them in the Android app with the protected Boy and Girl characters, server-authoritative multiplayer, proximity voice and room chat." />}
        {path === "/help" && <Static title="Help & Support" body="Games are played in the GameVerse Android app, not in the browser. Use the same account on the website and in the app. Developer tools live under Create. For account help, contact support from the email on your account." />}
        {path === "/privacy" && <Static title="Privacy Policy" body="We collect the account data needed to run GameVerse (email, username, gameplay and safety records). We do not sell personal data. Microphone audio is only transmitted when you enable voice in a game room. A full policy will be published before public launch." />}
        {path === "/terms" && <Static title="Terms of Service" body="You are responsible for content you publish. You may not replace or modify the protected GameVerse character system, cheat, or abuse other players. Games and accounts that break the rules may be removed. Full terms will be published before public launch." />}
        {path === "/community-guidelines" && <Static title="Community Guidelines" body="Be kind. No harassment, hate, scams, or sharing personal information. Use block and report tools in game. Voice and chat are moderated; younger players get stricter communication settings." />}
        {!["/", "/games", "/download", "/login", "/register", "/forgot-password", "/dashboard",
          "/profile", "/settings", "/about", "/help", "/privacy", "/terms", "/community-guidelines"]
          .includes(path) && !path.startsWith("/developer") && !path.startsWith("/games/") && (
          <section className="page"><h1>Not found</h1><p>That page does not exist.</p></section>
        )}
        {path.startsWith("/games/") && (
          <section className="page"><h1>Game details</h1>
            <p>Open this game in the GameVerse Android app to play. Games cannot be played in the browser.</p>
            <a className="btn" href="/download" onClick={link("/download")}>Download GameVerse</a></section>
        )}
      </main>

      <footer>
        <span>© {new Date().getFullYear()} GameVerse</span>
        <a href="/about" onClick={link("/about")}>About</a>
        <a href="/privacy" onClick={link("/privacy")}>Privacy</a>
        <a href="/terms" onClick={link("/terms")}>Terms</a>
        <a href="/community-guidelines" onClick={link("/community-guidelines")}>Community Guidelines</a>
        <a href="/help" onClick={link("/help")}>Support</a>
      </footer>
    </div>
  );
}

function Home({ go }: { go: (p: string) => void }) {
  return (
    <>
      <section className="hero">
        <h1>YOUR WORLD.<br />YOUR GAMES.</h1>
        <p>Create games in the Developer Portal, publish them to the world, and play
           with friends in the GameVerse Android app.</p>
        <div className="row">
          <button className="btn" onClick={() => go("/download")}>Download GameVerse APK</button>
          <button className="btn ghost" onClick={() => go("/games")}>Explore Games</button>
          <button className="btn ghost" onClick={() => go("/developer")}>Create Your Own Game</button>
        </div>
      </section>
      <section className="grid">
        {[
          ["Multiplayer rooms", "Server-authoritative rooms targeting 50 players, with room text chat and proximity voice."],
          ["Boy & Girl characters", "Two protected default characters with platform-controlled movement and animation in every game."],
          ["Developer platform", "Build maps, missions and game logic in the browser studio, then publish updates safely."],
          ["Play on Android", "Download games in the app, keep your library, friends and character in one account."],
        ].map(([t, b]) => (
          <article className="card" key={t}><h2>{t}</h2><p>{b}</p></article>
        ))}
      </section>
      <section className="page">
        <h2>FAQ</h2>
        <p><strong>Can I play on the website?</strong> No — gameplay happens in the Android app.
           The website is for your account, creating and publishing.</p>
        <p><strong>Do I need separate player and developer accounts?</strong> No. One account does both;
           enable developer access in your dashboard.</p>
        <p><strong>Can I change the default character?</strong> The Boy/Girl character system is protected
           so every game feels consistent and fair.</p>
      </section>
    </>
  );
}

function Games() {
  const [games, setGames] = useState<ApiGame[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api.games().then((r) => setGames(r.games)).catch((e: Error) => setError(e.message));
  }, []);
  return (
    <section className="page">
      <h1>Explore Games</h1>
      <p>Published games appear here. Tap Play in the Android app to join.</p>
      {error && <p className="error">Could not load games: {error}</p>}
      {games === null && !error && <p>Loading…</p>}
      {games?.length === 0 && <p>No published games yet. Be the first creator.</p>}
      <div className="grid">
        {games?.map((g) => (
          <article className="card" key={g.id}>
            <h2>{g.title}</h2>
            <p>{g.description}</p>
            <p className="muted">by {g.developer_username} · {g.category} · up to {g.max_players} players
              {g.current_version ? ` · v${g.current_version}` : ""}</p>
          </article>
        ))}
      </div>
    </section>
  );
}

function Download() {
  return (
    <section className="page">
      <h1>Download GameVerse</h1>
      <p>The Android app is where you discover, download and play games.
         Log in with the same account, choose Boy or Girl, and play games deployed by developers. No game is built into the app.</p>
      <p>
        <a className="btn" href="https://github.com/mehedi42x/Gameverse/releases/download/apk-latest/GameVerse-debug.apk">
          ⬇ Download GameVerse APK (Android)
        </a>
      </p>
      <p className="muted">This is the latest debug build, updated automatically from the
         GameVerse repository. It is not a Play Store release yet.</p>
      <h2>How to install</h2>
      <ol className="muted">
        <li>Tap the download button above on your Android phone.</li>
        <li>Open the downloaded <strong>GameVerse-debug.apk</strong> file.</li>
        <li>If Android asks, allow installing apps from your browser, then tap Install.</li>
        <li>Open GameVerse, log in or play as guest, and start playing.</li>
      </ol>
    </section>
  );
}

function AuthForm({ mode, go, setUser }: {
  mode: "login" | "register"; go: (p: string) => void; setUser: (u: ApiUser) => void;
}) {
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError("");
    try {
      const r = mode === "login"
        ? await api.login(email, password)
        : await api.register(email, username, password);
      setUser(r.user); go("/dashboard");
    } catch (err) { setError((err as Error).message); }
  };
  return (
    <section className="page narrow">
      <h1>{mode === "login" ? "Log in" : "Create your account"}</h1>
      <p className="muted">One account for playing and developing.</p>
      <form onSubmit={submit}>
        <label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        {mode === "register" && (
          <label>Username<input required value={username} onChange={(e) => setUsername(e.target.value)}
            placeholder="3-20 chars, letters/numbers/_" /></label>
        )}
        <label>Password<input type="password" required value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="10+ chars, upper + lower + number" /></label>
        {error && <p className="error">{error}</p>}
        <button className="btn" type="submit">{mode === "login" ? "Log in" : "Sign up"}</button>
      </form>
      {mode === "login"
        ? <p><a href="/forgot-password" onClick={(e) => { e.preventDefault(); go("/forgot-password"); }}>Forgot password?</a></p>
        : <p className="muted">By signing up you agree to the Terms and Community Guidelines.</p>}
    </section>
  );
}

function Dashboard({ user, setUser, go }: {
  user: ApiUser | null; setUser: (u: ApiUser) => void; go: (p: string) => void;
}) {
  const [error, setError] = useState("");
  if (!user) return (
    <section className="page"><h1>Dashboard</h1><p>Please log in first.</p>
      <button className="btn" onClick={() => go("/login")}>Log in</button></section>
  );
  const act = (fn: () => Promise<unknown>, patch: Partial<ApiUser>) =>
    fn().then(() => setUser({ ...user, ...patch })).catch((e: Error) => setError(e.message));
  return (
    <section className="page">
      <h1>{user.username}</h1>
      <p className="muted">{user.email} · joined {new Date(user.createdAt).toLocaleDateString()}</p>
      <h2>Your character</h2>
      <p>{user.characterType ? `Selected: ${user.characterType}` : "Not selected yet — pick Boy or Girl."}</p>
      <div className="row">
        <button className="btn ghost" onClick={() => act(() => api.setCharacter("boy"), { characterType: "boy" })}>Boy</button>
        <button className="btn ghost" onClick={() => act(() => api.setCharacter("girl"), { characterType: "girl" })}>Girl</button>
      </div>
      <h2>Developer access</h2>
      {user.developerEnabled
        ? <><p>Enabled. </p><button className="btn" onClick={() => go("/developer")}>Open Developer Portal</button></>
        : <button className="btn" onClick={() => act(() => api.enableDeveloper(), { developerEnabled: true })}>
            Enable developer access</button>}
      <h2>Friends & achievements</h2>
      <p className="muted">Friends, recently played games and achievements arrive with the
         social features in later phases.</p>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

function Developer({ user, setUser, go, path }: {
  user: ApiUser | null; setUser: (u: ApiUser) => void; go: (p: string) => void; path: string;
}) {
  const [games, setGames] = useState<ApiGame[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("adventure");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (user?.developerEnabled) api.myGames().then((r) => setGames(r.games)).catch(() => {});
  }, [user]);

  if (!user) return (
    <section className="page"><h1>Developer Portal</h1><p>Log in to create games.</p>
      <button className="btn" onClick={() => go("/login")}>Log in</button></section>
  );
  if (!user.developerEnabled) return (
    <section className="page"><h1>Developer Portal</h1>
      <p>Enable developer access on this account to create games. No second account needed.</p>
      <button className="btn" onClick={() =>
        api.enableDeveloper().then(() => setUser({ ...user, developerEnabled: true }))
          .catch((e: Error) => setError(e.message))}>Enable developer access</button>
      {error && <p className="error">{error}</p>}</section>
  );

  const create = async (e: React.FormEvent) => {
    e.preventDefault(); setError(""); setNotice("");
    try {
      await api.createGame(title, description, category);
      setNotice(`Draft "${title}" created. Deploy a scene version below, then publish it.`);
      setTitle(""); setDescription("");
      setGames((await api.myGames()).games);
    } catch (err) { setError((err as Error).message); }
  };

  return (
    <section className="page">
      <h1>Developer Dashboard</h1>
      <div className="grid">
        <article className="card"><h2>{games.filter((g) => g.status === "published").length}</h2><p>Published games</p></article>
        <article className="card"><h2>{games.filter((g) => g.status === "draft").length}</h2><p>Draft games</p></article>
        <article className="card"><h2>{games.reduce((s, g) => s + (g.play_count ?? 0), 0)}</h2><p>Total plays</p></article>
      </div>
      <h2>Create a new game</h2>
      <form onSubmit={create} className="narrow">
        <label>Title<input required value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>Description<textarea value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        <label>Category
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {["adventure", "obby", "roleplay", "racing", "tycoon", "horror", "simulator", "puzzle", "sports", "other"]
              .map((c) => <option key={c} value={c}>{c}</option>)}
          </select></label>
        {error && <p className="error">{error}</p>}
        {notice && <p>{notice}</p>}
        <button className="btn" type="submit">Create draft</button>
      </form>
      <h2>Your games</h2>
      {games.length === 0 && <p className="muted">No games yet.</p>}
      <div className="grid">
        {games.map((g) => (
          <article className="card" key={g.id}><h3>{g.title}</h3>
            <p className="muted">{g.status} · {g.category}</p><p>{g.description}</p>
            <DeployForm game={g} onPublished={() =>
              api.myGames().then((r) => setGames(r.games)).catch(() => {})} />
          </article>
        ))}
      </div>
      {path !== "/developer" && (
        <p className="muted">Visual editor and analytics pages are scheduled in
           later phases and are not available yet. Scene deployment below is live:
           no game is built into the Android app — every game is deployed from a
           developer account like this one.</p>
      )}
    </section>
  );
}

function DeployForm({ game, onPublished }: { game: ApiGame; onPublished: () => void }) {
  const [version, setVersion] = useState("1.0.0");
  const [sceneText, setSceneText] = useState("");
  const [versions, setVersions] = useState<ApiVersion[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = () => api.myVersions(game.id)
    .then((r) => setVersions(r.versions)).catch(() => {});
  useEffect(() => { refresh(); }, [game.id]);

  const onFile = (f: File | undefined) => {
    if (!f) return;
    f.text().then(setSceneText).catch(() => setError("Could not read that file."));
  };
  const deploy = async () => {
    setError(""); setNotice(""); setBusy(true);
    try {
      const scene = JSON.parse(sceneText) as unknown;
      const manifest = {
        title: game.title, version, maxPlayers: game.max_players,
        characterSystem: { protected: true, characters: ["boy", "girl"],
          movement: "platform-controlled", animation: "platform-controlled" },
      };
      const r = await api.deployVersion(game.id, version, manifest, scene);
      setNotice(`Version ${r.version.version} deployed (${r.version.status}). Publish it to make it playable in the app.`);
      await refresh();
    } catch (err) {
      setError(err instanceof SyntaxError
        ? "Scene is not valid JSON." : (err as Error).message);
    } finally { setBusy(false); }
  };
  const publish = async (v: ApiVersion) => {
    setError(""); setNotice(""); setBusy(true);
    try {
      await api.publishVersion(game.id, v.id);
      setNotice(`Version ${v.version} published — players can now play it in the Android app.`);
      await refresh(); onPublished();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <div>
      <h4>Deploy a version</h4>
      <label>Version
        <input value={version} onChange={(e) => setVersion(e.target.value)}
          placeholder="1.0.0" /></label>
      <label>Scene JSON file
        <input type="file" accept=".json,application/json"
          onChange={(e) => onFile(e.target.files?.[0])} /></label>
      <label>…or paste scene JSON
        <textarea value={sceneText} onChange={(e) => setSceneText(e.target.value)}
          placeholder='{"format":"3d","spawn":{"x":0,"y":10,"z":-2},"platforms":[{"x":0,"y":8.8,"z":0,"w":9,"d":9,"h":1.2}],"checkpoints":[],"finish":{"x":0,"y":10,"z":20,"w":5,"d":5,"h":4},"voidY":-20}'
          rows={6} /></label>
      {error && <p className="error">{error}</p>}
      {notice && <p>{notice}</p>}
      <button className="btn" disabled={busy || !sceneText.trim()} onClick={deploy}>
        Deploy version</button>
      {versions.length > 0 && (
        <>
          <h4>Versions</h4>
          {versions.map((v) => (
            <p key={v.id} className="muted">v{v.version} · {v.status}{" "}
              {v.status !== "published" && (
                <button className="btn small" disabled={busy}
                  onClick={() => publish(v)}>Publish</button>
              )}
            </p>
          ))}
        </>
      )}
    </div>
  );
}

function Static({ title, body }: { title: string; body: string }) {
  return <section className="page"><h1>{title}</h1><p>{body}</p></section>;
}
