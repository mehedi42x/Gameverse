import { useEffect, useState } from "react";
import { api, economyApi, ApiError, type ApiGame, type ApiUser, type ApiVersion, type Row } from "./api";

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
  ["/", "Home"], ["/games", "Games"], ["/wallet", "Wallet"], ["/developer", "Create"],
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
        <a className="logo" href="/" onClick={link("/")}><img className="logoImg" src="/assets/logo.webp" alt="GameVerse logo" />GAME<span>VERSE</span></a>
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
        {path === "/games" && <Games user={user} go={go} />}
        {path === "/wallet" && <Wallet user={user} go={go} />}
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
          "/profile", "/settings", "/wallet", "/about", "/help", "/privacy", "/terms", "/community-guidelines"]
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

export function gameThumb(g: ApiGame): string {
  if (g.thumbnail_url) return g.thumbnail_url;
  if (/parkour/i.test(g.title)) return "/assets/sky-parkour.webp";
  return "";
}

function Home({ go }: { go: (p: string) => void }) {
  return (
    <>
      <section className="hero">
        <img className="heroLogo" src="/assets/logo.webp" alt="GameVerse logo" />
        <h1>YOUR WORLD.<br />YOUR GAMES.</h1>
        <p>Create games in the Developer Portal, publish them to the world, and play
           with friends in the GameVerse Android app.</p>
        <div className="row">
          <button className="btn" onClick={() => go("/download")}>Download GameVerse APK</button>
          <button className="btn ghost" onClick={() => go("/games")}>Explore Games</button>
          <button className="btn ghost" onClick={() => go("/developer")}>Create Your Own Game</button>
        </div>
        <img className="heroImg" src="/assets/sky-parkour.webp" alt="Sky Parkour — a GameVerse 3D parkour game" />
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

function Games({ user, go }: { user: ApiUser | null; go: (p: string) => void }) {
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
          <article className="card gameCard" key={g.id}>
            {gameThumb(g) && <img className="gameThumb" src={gameThumb(g)} alt={g.title}
              loading="lazy" onError={(e) => { e.currentTarget.remove(); }} />}
            <h2>{g.title}</h2>
            <p>{g.description}</p>
            <p className="muted">by {g.developer_username} · {g.category} · up to {g.max_players} players
              {g.current_version ? ` · v${g.current_version}` : ""}</p>
            <GameEconomy game={g} user={user} go={go} />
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
      {user.isAdmin && <AdminEconomy />}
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
            <p className="muted">
              <span className={g.status === "published" ? "badge ok" : "badge"}>{g.status}</span>
              {" "}· {g.category}
              {g.current_version ? ` · v${g.current_version}` : ""}
              {` · ${g.play_count ?? 0} plays`}
            </p><p>{g.description}</p>
            <ManageGame game={g} onChanged={() =>
              api.myGames().then((r) => setGames(r.games)).catch(() => {})} />
            <DeveloperGameEconomy game={g} />
            <DeployForm game={g} onPublished={() =>
              api.myGames().then((r) => setGames(r.games)).catch(() => {})} />
          </article>
        ))}
      </div>
      <EarningsPanel />
      {path !== "/developer" && (
        <p className="muted">Visual editor and analytics pages are scheduled in
           later phases and are not available yet. Scene deployment below is live:
           no game is built into the Android app — every game is deployed from a
           developer account like this one.</p>
      )}
    </section>
  );
}

function ManageGame({ game, onChanged }: { game: ApiGame; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(game.title);
  const [description, setDescription] = useState(game.description ?? "");
  const [category, setCategory] = useState(game.category);
  const [maxPlayers, setMaxPlayers] = useState(game.max_players ?? 20);
  const [thumbnailUrl, setThumbnailUrl] = useState(game.thumbnail_url ?? "");
  const [confirmText, setConfirmText] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, okMsg: string) => {
    setError(""); setNotice(""); setBusy(true);
    try { await fn(); setNotice(okMsg); onChanged(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  if (!open) return (
    <p><button className="btn small" onClick={() => setOpen(true)}>Manage game</button></p>
  );
  return (
    <div className="manage">
      <h4>Manage “{game.title}”</h4>
      <label>Title<input value={title} maxLength={80}
        onChange={(e) => setTitle(e.target.value)} /></label>
      <label>Description<textarea value={description} maxLength={2000}
        onChange={(e) => setDescription(e.target.value)} /></label>
      <label>Category
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          {["adventure", "obby", "roleplay", "racing", "tycoon", "horror",
            "simulator", "puzzle", "sports", "other"]
            .map((c) => <option key={c} value={c}>{c}</option>)}
        </select></label>
      <label>Max players (1-50)<input type="number" min={1} max={50} value={maxPlayers}
        onChange={(e) => setMaxPlayers(Number(e.target.value))} /></label>
      <label>Thumbnail URL (https, empty = none)<input value={thumbnailUrl}
        placeholder="https://…" onChange={(e) => setThumbnailUrl(e.target.value)} /></label>
      {error && <p className="error">{error}</p>}
      {notice && <p>{notice}</p>}
      <p>
        <button className="btn small" disabled={busy} onClick={() => run(
          () => api.updateGame(game.id, { title, description, category,
            maxPlayers, thumbnailUrl: thumbnailUrl.trim() || null }),
          "Game updated.")}>Save changes</button>{" "}
        {game.status === "published" ? (
          <button className="btn small" disabled={busy} onClick={() => run(
            () => api.unpublishGame(game.id),
            "Unpublished — players can no longer see or play it. Republish anytime.")}>
            Unpublish</button>
        ) : (
          <button className="btn small" disabled={busy} onClick={() => run(
            () => api.republishGame(game.id), "Published again — live for players.")}>
            Republish</button>
        )}{" "}
        <button className="btn small" disabled={busy} onClick={() => setOpen(false)}>Close</button>
      </p>
      <div className="danger">
        <p className="muted">Delete permanently removes the game and all its versions.
          Games with economy/player history cannot be deleted — unpublish those instead.
          Type the game title to confirm:</p>
        <label>Confirm title<input value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)} /></label>
        <button className="btn small dangerBtn"
          disabled={busy || confirmText !== game.title}
          onClick={() => run(() => api.deleteGame(game.id), "Game deleted.")}>
          Delete game</button>
      </div>
    </div>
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
  const rollback = async (v: ApiVersion) => {
    if (!window.confirm(
      `Roll back “${game.title}” to version ${v.version}? ` +
      "The currently published version will be superseded and players " +
      "will get this version on their next update check.")) return;
    setError(""); setNotice(""); setBusy(true);
    try {
      await api.rollbackVersion(game.id, v.id);
      setNotice(`Rolled back to version ${v.version} — it is now the live version.`);
      await refresh(); onPublished();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  // Package metadata from the hybrid local runtime (shown when the
  // backend has computed it for the version).
  const packageInfo = (v: ApiVersion): string => {
    const parts: string[] = [];
    if (v.package_size != null) parts.push(`${(v.package_size / 1024).toFixed(1)} KB`);
    if (v.content_hash) parts.push(`#${v.content_hash.slice(0, 12)}`);
    if (v.offline_supported != null)
      parts.push(v.offline_supported ? "offline" : "online-only");
    if (v.engine_version) parts.push(`engine ${v.engine_version}`);
    return parts.length ? ` · ${parts.join(" · ")}` : "";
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
            <p key={v.id} className="muted">v{v.version} · {v.status}
              {packageInfo(v)}{" "}
              {v.status === "superseded" ? (
                <button className="btn small" disabled={busy}
                  onClick={() => rollback(v)}>Rollback</button>
              ) : v.status !== "published" && (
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


// ---- GV Economy UI ---------------------------------------------------------
const num = (v: unknown) => Number(v ?? 0);
const fmtMinor = (minor: number) => (minor / 100).toFixed(2);

function Wallet({ user, go }: { user: ApiUser | null; go: (p: string) => void }) {
  const [wallet, setWallet] = useState<Row | null>(null);
  const [txs, setTxs] = useState<Row[]>([]);
  const [pkgs, setPkgs] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = () => {
    economyApi.gvWallet().then((r) => setWallet(r.wallet)).catch((e: Error) => setError(e.message));
    economyApi.gvTransactions().then((r) => setTxs(r.transactions)).catch(() => {});
    economyApi.gvPackages().then((r) => setPkgs(r.packages)).catch(() => {});
  };
  useEffect(() => { if (user) load(); }, [user]);
  if (!user) return (
    <section className="page"><h1>GV Wallet</h1><p>Log in to see your GV Coin wallet.</p>
      <button className="btn" onClick={() => go("/login")}>Log in</button></section>);
  const buy = async (pkg: Row) => {
    setError(""); setNotice("");
    try {
      await economyApi.gvPurchaseOrder(String(pkg.id));
      setNotice("Order created. Complete payment with the provider to receive GV Coin.");
      load();
    } catch (e) {
      const err = e as ApiError;
      setNotice(err.code === "payments_not_configured"
        ? "Real-money payments are not enabled yet — GV Coin cannot be bought until an admin configures and approves a payment provider."
        : err.message);
    }
  };
  return (
    <section className="page">
      <div className="walletHead"><img className="coinImg" src="/assets/gv-coin.webp" alt="GV Coin" /><h1>GV Wallet</h1></div>
      {error && <p className="error">{error}</p>}
      <div className="grid">
        <article className="card walletCard"><img className="coinImg lg" src="/assets/gv-coin.webp" alt="" />
          <h2>{wallet ? num(wallet.balance) : "…"}</h2>
          <p>GV Coin balance{wallet && num(wallet.frozen) === 1 ? " (frozen)" : ""}</p></article>
      </div>
      <p className="muted">GV Coin is the global GameVerse currency. Spend it inside games
        for their own coin or items. It cannot be transferred between players.</p>
      <h2>Buy GV Coin</h2>
      {pkgs.length === 0 && <p className="muted">No GV Coin packages are on sale yet.
        Real-money payments are not enabled until a payment provider is configured and approved.</p>}
      <div className="grid">
        {pkgs.map((pkg) => (
          <article className="card" key={String(pkg.id)}>
            <h3>{String(pkg.name)}</h3>
            <p className="coinLine"><img className="coinImg sm" src="/assets/gv-coin.webp" alt="" />{num(pkg.gv_amount) + num(pkg.bonus_amount)} GV Coin</p>
            <p className="muted">{fmtMinor(num(pkg.price_minor))} {String(pkg.currency)}</p>
            <button className="btn" onClick={() => buy(pkg)}>Buy</button>
          </article>
        ))}
      </div>
      {notice && <p>{notice}</p>}
      <h2>Transactions</h2>
      {txs.length === 0 && <p className="muted">No GV Coin transactions yet.</p>}
      {[...txs].reverse().slice(0, 50).map((t) => (
        <p key={String(t.id)} className="muted">
          {String(t.created_at)} · {String(t.kind)} · {num(t.amount) > 0 ? "+" : ""}{num(t.amount)} GV
          {" "}· balance {num(t.balance_after)}</p>
      ))}
    </section>
  );
}

function GameEconomy({ game, user, go }: { game: ApiGame; user: ApiUser | null; go: (p: string) => void }) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<Row | null>(null);
  const [pkgs, setPkgs] = useState<Row[]>([]);
  const [items, setItems] = useState<Row[]>([]);
  const [gBalance, setGBalance] = useState<number | null>(null);
  const [gvBalance, setGvBalance] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<Row | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = () => {
    economyApi.gameEconomy(game.id).then((r) => { setSettings(r.settings); setPkgs(r.packages); })
      .catch((e: Error) => setError(e.message));
    economyApi.shop(game.id).then((r) => setItems(r.items)).catch(() => {});
    if (user) {
      economyApi.gameWallet(game.id).then((r) => setGBalance(num(r.wallet.balance))).catch(() => {});
      economyApi.gvWallet().then((r) => setGvBalance(num(r.wallet.balance))).catch(() => {});
    }
  };
  useEffect(() => { if (open) load(); }, [open]);
  const rate = num(settings?.exchange_rate);
  const coinName = String(settings?.coin_name ?? "G Coin");
  const doBuy = async () => {
    if (!confirm) return;
    setError(""); setNotice("");
    try {
      const r = await economyApi.coinPurchase(game.id, String(confirm.id));
      setNotice(`Bought ${num(r.order.g_received)} ${coinName} for ${num(r.order.gv_spent)} GV. ` +
        `New balances: ${num(r.order.g_balance_after)} ${coinName}, ${num(r.order.gv_balance_after)} GV.`);
      setConfirm(null); load();
    } catch (e) { setError((e as Error).message); }
  };
  const buyItem = async (item: Row) => {
    setError(""); setNotice("");
    try {
      const r = await economyApi.shopPurchase(game.id, String(item.id));
      setNotice(`Bought ${String(item.name)} for ${num(r.order.gv_spent)} GV. GV balance: ${num(r.order.gv_balance_after)}.`);
      load();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <div>
      <button className="btn small ghost" onClick={() => setOpen(!open)}>
        {open ? "Hide economy" : "Game economy"}</button>
      {open && (
        <div>
          {error && <p className="error">{error}</p>}
          {notice && <p>{notice}</p>}
          {!settings && <p className="muted">This game has no coin economy yet.</p>}
          {settings && num(settings.g_coin_enabled) !== 1 &&
            <p className="muted">{coinName} purchases are not enabled for this game.</p>}
          {settings && num(settings.g_coin_enabled) === 1 && (
            <>
              <p className="muted">1 GV = {rate} {coinName}
                {user && gBalance !== null ? ` · your balance: ${gBalance} ${coinName}` : ""}
                {user && gvBalance !== null ? ` · ${gvBalance} GV` : ""}</p>
              {!user && <button className="btn small" onClick={() => go("/login")}>Log in to buy</button>}
              {pkgs.length === 0 && <p className="muted">No coin packages yet.</p>}
              {pkgs.map((pkg) => {
                const g = num(pkg.gv_cost) * rate + num(pkg.bonus_g);
                return (
                  <p key={String(pkg.id)}>{g} {coinName} for {num(pkg.gv_cost)} GV{" "}
                    {user && <button className="btn small" onClick={() => setConfirm(pkg)}>Buy</button>}</p>
                );
              })}
              {confirm && (
                <div className="card">
                  <p>Confirm: spend <strong>{num(confirm.gv_cost)} GV</strong> to receive{" "}
                    <strong>{num(confirm.gv_cost) * rate + num(confirm.bonus_g)} {coinName}</strong>
                    {" "}in {game.title} (rate 1 GV = {rate} {coinName}).
                    {gvBalance !== null && <> GV balance after: {gvBalance - num(confirm.gv_cost)}.</>}
                    {" "}{coinName} works only in this game and cannot be converted back to GV.</p>
                  <div className="row">
                    <button className="btn small" onClick={doBuy}>Confirm purchase</button>
                    <button className="btn small ghost" onClick={() => setConfirm(null)}>Cancel</button>
                  </div>
                </div>
              )}
            </>
          )}
          {settings && num(settings.direct_gv_purchases_enabled) === 1 && items.length > 0 && (
            <>
              <h4>Shop (pay with GV)</h4>
              {items.map((item) => (
                <p key={String(item.id)}>{String(item.name)} — {num(item.price_amount)} GV{" "}
                  {user && <button className="btn small" onClick={() => buyItem(item)}>Buy</button>}</p>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function DeveloperGameEconomy({ game }: { game: ApiGame }) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<Row | null>(null);
  const [pkgs, setPkgs] = useState<Row[]>([]);
  const [items, setItems] = useState<Row[]>([]);
  const [history, setHistory] = useState<Row[]>([]);
  const [coinName, setCoinName] = useState("G Coin");
  const [rate, setRate] = useState("100");
  const [gvCost, setGvCost] = useState("10");
  const [bonus, setBonus] = useState("0");
  const [itemName, setItemName] = useState("");
  const [itemPrice, setItemPrice] = useState("5");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = () => {
    economyApi.gameEconomy(game.id).then((r) => {
      setSettings(r.settings); setPkgs(r.packages);
      if (r.settings) { setCoinName(String(r.settings.coin_name)); setRate(String(r.settings.exchange_rate)); }
    }).catch((e: Error) => setError(e.message));
    economyApi.ownShopItems(game.id).then((r) => setItems(r.items)).catch(() => {});
    economyApi.rateHistory(game.id).then((r) => setHistory(r.history)).catch(() => {});
  };
  useEffect(() => { if (open) load(); }, [open]);
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setError(""); setNotice("");
    try { await fn(); setNotice(msg); load(); }
    catch (e) { setError((e as Error).message); }
  };
  const enabled = settings && num(settings.g_coin_enabled) === 1;
  const direct = settings && num(settings.direct_gv_purchases_enabled) === 1;
  return (
    <div>
      <button className="btn small ghost" onClick={() => setOpen(!open)}>
        {open ? "Hide economy settings" : "Economy settings"}</button>
      {open && (
        <div>
          {error && <p className="error">{error}</p>}
          {notice && <p>{notice}</p>}
          <label>Coin name<input value={coinName} onChange={(e) => setCoinName(e.target.value)} /></label>
          <div className="row">
            <button className="btn small" onClick={() => act(
              () => economyApi.updateSettings(game.id, { coinName, gCoinEnabled: !enabled }),
              enabled ? "Coin purchases disabled." : "Coin purchases enabled.")}>
              {enabled ? "Disable coin purchases" : "Enable coin purchases"}</button>
            <button className="btn small ghost" onClick={() => act(
              () => economyApi.updateSettings(game.id, { coinName, directGvPurchasesEnabled: !direct }),
              direct ? "Direct GV purchases disabled." : "Direct GV purchases enabled.")}>
              {direct ? "Disable direct GV shop" : "Enable direct GV shop"}</button>
          </div>
          <label>Exchange rate (coin per 1 GV)
            <input type="number" min="1" max="100000" value={rate}
              onChange={(e) => setRate(e.target.value)} /></label>
          <button className="btn small" onClick={() => act(
            () => economyApi.setExchangeRate(game.id, Number(rate), "website"),
            "Exchange rate updated for future purchases.")}>Set rate</button>
          {history.length > 0 && <p className="muted">Rate history: {[...history].reverse()
            .map((h) => `${num(h.previous_rate)}→${num(h.new_rate)} (${String(h.status)})`).join(", ")}</p>}
          <h4>Coin packages</h4>
          {pkgs.length === 0 && <p className="muted">No packages yet.</p>}
          {pkgs.map((p) => <p key={String(p.id)} className="muted">
            {num(p.gv_cost)} GV → {num(p.gv_cost) * num(settings?.exchange_rate) + num(p.bonus_g)} coin</p>)}
          <label>Package GV cost<input type="number" min="1" value={gvCost}
            onChange={(e) => setGvCost(e.target.value)} /></label>
          <label>Bonus coin<input type="number" min="0" value={bonus}
            onChange={(e) => setBonus(e.target.value)} /></label>
          <button className="btn small" onClick={() => act(
            () => economyApi.createCoinPackage(game.id, Number(gvCost), Number(bonus)),
            "Package created.")}>Create package</button>
          <h4>Shop items (direct GV)</h4>
          {items.length === 0 && <p className="muted">No shop items yet. New items need staff approval before players can buy them.</p>}
          {items.map((i) => <p key={String(i.id)} className="muted">
            {String(i.name)} — {num(i.price_amount)} {String(i.price_currency)} · {String(i.approval_status)}</p>)}
          <label>Item name<input value={itemName} onChange={(e) => setItemName(e.target.value)} /></label>
          <label>Price (GV)<input type="number" min="1" value={itemPrice}
            onChange={(e) => setItemPrice(e.target.value)} /></label>
          <button className="btn small" disabled={!itemName.trim()} onClick={() => act(
            () => economyApi.createShopItem(game.id,
              { name: itemName, priceCurrency: "GV", priceAmount: Number(itemPrice) }),
            "Shop item created (pending approval).")}>Create shop item</button>
        </div>
      )}
    </div>
  );
}

function EarningsPanel() {
  const [data, setData] = useState<Awaited<ReturnType<typeof economyApi.earnings>>["earnings"] | null>(null);
  const [payouts, setPayouts] = useState<Row[]>([]);
  const [accounts, setAccounts] = useState<Row[]>([]);
  const [method, setMethod] = useState("bank");
  const [ref, setRef] = useState("");
  const [amount, setAmount] = useState("");
  const [accountId, setAccountId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = () => {
    economyApi.earnings().then((r) => setData(r.earnings)).catch((e: Error) => setError(e.message));
    economyApi.payouts().then((r) => setPayouts(r.payouts)).catch(() => {});
    economyApi.payoutAccounts().then((r) => {
      setAccounts(r.accounts);
      if (r.accounts[0]) setAccountId(String(r.accounts[0].id));
    }).catch(() => {});
  };
  useEffect(load, []);
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setError(""); setNotice("");
    try { await fn(); setNotice(msg); load(); }
    catch (e) { setError((e as Error).message); }
  };
  return (
    <section>
      <h2>Earnings & payouts</h2>
      {error && <p className="error">{error}</p>}
      {notice && <p>{notice}</p>}
      {data && (
        <div className="grid">
          <article className="card"><h3>{fmtMinor(data.availableMinor)}</h3><p>Available</p></article>
          <article className="card"><h3>{fmtMinor(data.pendingMinor)}</h3><p>Pending</p></article>
          <article className="card"><h3>{fmtMinor(data.withdrawnMinor)}</h3><p>Withdrawn</p></article>
          <article className="card"><h3>{fmtMinor(data.netMinor)}</h3><p>Net earnings</p></article>
        </div>
      )}
      <p className="muted">Amounts in major currency units. Payouts need a verified payout
        account and admin review; no automatic payouts.</p>
      <h3>Payout accounts</h3>
      {accounts.length === 0 && <p className="muted">No payout account yet.</p>}
      {accounts.map((a) => <p key={String(a.id)} className="muted">
        {String(a.method)} · {String(a.account_reference)} · {num(a.verified) === 1 ? "verified" : "unverified"}</p>)}
      <label>Method<input value={method} onChange={(e) => setMethod(e.target.value)} /></label>
      <label>Account reference (provider reference, not card/bank numbers)
        <input value={ref} onChange={(e) => setRef(e.target.value)} /></label>
      <button className="btn small" disabled={!ref.trim()} onClick={() => act(
        () => economyApi.addPayoutAccount(method, ref),
        "Payout account added (unverified until staff/provider verification).")}>Add payout account</button>
      <h3>Request payout</h3>
      <label>Account
        <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
          {accounts.map((a) => <option key={String(a.id)} value={String(a.id)}>
            {String(a.method)} · {String(a.account_reference)}</option>)}
        </select></label>
      <label>Amount (minor units, min 1000)
        <input type="number" min="1000" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
      <button className="btn small" disabled={!accountId || !amount} onClick={() => act(
        () => economyApi.requestPayout(accountId, Number(amount)),
        "Payout requested (pending review).")}>Request payout</button>
      {payouts.length > 0 && <><h3>Payout history</h3>
        {[...payouts].reverse().map((p) => <p key={String(p.id)} className="muted">
          {String(p.created_at)} · {fmtMinor(num(p.amount_minor))} {String(p.currency)} · {String(p.status)}</p>)}</>}
    </section>
  );
}

function AdminEconomy() {
  const [data, setData] = useState<Awaited<ReturnType<typeof economyApi.adminOverview>>["overview"] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    economyApi.adminOverview().then((r) => setData(r.overview))
      .catch((e: Error) => setError(e.message));
  }, []);
  return (
    <section>
      <h2>Admin — Economy overview</h2>
      {error && <p className="error">{error}</p>}
      {data && (
        <div className="grid">
          <article className="card"><h3>{data.gvIssued}</h3><p>GV issued</p></article>
          <article className="card"><h3>{data.gvLiabilityUnspent}</h3><p>Unspent GV liability</p></article>
          <article className="card"><h3>{data.conversions}</h3><p>GV→G conversions</p></article>
          <article className="card"><h3>{data.directPurchases}</h3><p>Direct GV purchases</p></article>
          <article className="card"><h3>{fmtMinor(data.developerRevenueNetMinor)}</h3><p>Developer revenue (net)</p></article>
          <article className="card"><h3>{data.outstandingPayouts}</h3><p>Outstanding payouts</p></article>
        </div>
      )}
    </section>
  );
}
