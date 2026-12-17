import { useEffect, useState } from "react";
import {
  api, economyApi, ApiError,
  type ApiGame, type ApiUser, type ApiVersion, type Row,
  type ApiRelease, type ApiPublicUser, type ApiSession,
  type ApiSupportTicket, type ApiAdminStats, type ApiAdminUser, type LooseRow,
  type ApiNotification, type MfaEnrollResult,
} from "./api";

function useRoute(): [string, (p: string) => void] {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = (p: string) => {
    window.history.pushState(null, "", p);
    setPath(p.split("?")[0]); window.scrollTo(0, 0);
  };
  return [path, go];
}

const NAV: Array<[string, string]> = [
  ["/", "Home"], ["/discover", "Discover"], ["/developers", "Developers"],
  ["/about", "About"], ["/download", "Download"],
];

const APK_FALLBACK =
  "https://github.com/mehedi42x/Gameverse/releases/download/apk-latest/GameVerse-debug.apk";

/** Friendly message; a 404 means the backend route is not live yet. */
function errMsg(e: unknown, what = "That feature"): string {
  const err = e as ApiError;
  if (err?.status === 404)
    return `${what} isn't available yet — the server endpoint isn't live. Please try again later.`;
  return err?.message ?? "Something went wrong. Please try again.";
}
const fmtDate = (v?: string | null) =>
  v ? new Date(v).toLocaleDateString(undefined,
    { year: "numeric", month: "short", day: "numeric" }) : "";
function fmtBytes(n?: number | null): string {
  if (!n || n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
const truthy = (v: unknown) => v === true || v === 1 || v === "1";

function Skeletons({ count = 3 }: { count?: number }) {
  return (
    <div className="grid" aria-label="Loading" aria-busy="true">
      {Array.from({ length: count }).map((_, i) => (
        <div className="card skeleton" key={i}>
          <div className="sk skImg" /><div className="sk skLine w70" />
          <div className="sk skLine" /><div className="sk skLine w50" />
        </div>
      ))}
    </div>
  );
}

function useGames() {
  const [games, setGames] = useState<ApiGame[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api.games().then((r) => setGames(r.games))
      .catch((e) => setError(errMsg(e, "Loading games")));
  }, []);
  return { games, error };
}

export function gameThumb(g: ApiGame): string {
  if (g.thumbnail_url) return g.thumbnail_url;
  if (/parkour/i.test(g.title)) return "/assets/sky-parkour.webp";
  return "";
}

function GameCard({ g, go }: { g: ApiGame; go: (p: string) => void }) {
  const thumb = gameThumb(g);
  return (
    <article className="card gameCard">
      {thumb
        ? <img className="gameThumb" src={thumb} alt={g.title} loading="lazy"
            onError={(e) => { e.currentTarget.remove(); }} />
        : <div className="gameThumb gameThumbFallback" aria-hidden="true">
            {g.title.slice(0, 1).toUpperCase()}</div>}
      <h3><a href={`/games/${g.id}`}
        onClick={(e) => { e.preventDefault(); go(`/games/${g.id}`); }}>{g.title}</a></h3>
      <p className="clamp">{g.description}</p>
      <p className="muted">
        {g.developer_username && <>by{" "}
          <a href={`/users/${g.developer_username}`}
            onClick={(e) => { e.preventDefault(); go(`/users/${g.developer_username}`); }}>
            {g.developer_username}</a> · </>}
        {g.category} · {(g.play_count ?? 0).toLocaleString()} plays
        {g.current_version ? ` · v${g.current_version}` : ""}
      </p>
      <button className="btn small" onClick={() => go(`/games/${g.id}`)}>View game</button>
    </article>
  );
}

function GameRow({ title, games, go, empty }: {
  title: string; games: ApiGame[]; go: (p: string) => void; empty: string;
}) {
  return (
    <section className="section">
      <h2>{title}</h2>
      {games.length === 0
        ? <p className="muted">{empty}</p>
        : <div className="grid">{games.map((g) =>
            <GameCard key={g.id} g={g} go={go} />)}</div>}
    </section>
  );
}

const TITLES: Record<string, string> = {
  "/": "GameVerse — Your World. Your Games.",
  "/discover": "Discover Games — GameVerse",
  "/games": "Discover Games — GameVerse",
  "/developers": "Developers — GameVerse",
  "/developer": "Developer Studio — GameVerse",
  "/about": "About — GameVerse",
  "/download": "Download the Android App — GameVerse",
  "/login": "Log in — GameVerse",
  "/register": "Sign up — GameVerse",
  "/forgot-password": "Forgot password — GameVerse",
  "/reset-password": "Reset password — GameVerse",
  "/profile": "Your Profile — GameVerse",
  "/dashboard": "Your Profile — GameVerse",
  "/settings": "Your Profile — GameVerse",
  "/wallet": "GV Wallet — GameVerse",
  "/notifications": "Notifications — GameVerse",
  "/admin": "Admin — GameVerse",
  "/help": "Help & FAQ — GameVerse",
  "/contact": "Contact Support — GameVerse",
  "/privacy": "Privacy Policy — GameVerse",
  "/terms": "Terms of Service — GameVerse",
  "/guidelines": "Community Guidelines — GameVerse",
  "/community-guidelines": "Community Guidelines — GameVerse",
};
function titleFor(path: string): string {
  if (TITLES[path]) return TITLES[path];
  if (path.startsWith("/games/")) return "Game Details — GameVerse";
  if (path.startsWith("/users/")) return "Player Profile — GameVerse";
  if (path.startsWith("/developer")) return "Developer Studio — GameVerse";
  return "Page Not Found — GameVerse";
}

export default function App() {
  const [path, go] = useRoute();
  const [user, setUser] = useState<ApiUser | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);
  const [unread, setUnread] = useState(0);
  useEffect(() => { api.me().then((r) => setUser(r.user)).catch(() => setUser(null)); }, []);
  useEffect(() => { document.title = titleFor(path); setDrawer(false); setMenu(false); }, [path]);
  // Unread badge; silently 0 while the notifications endpoint is not live.
  useEffect(() => {
    if (!user) { setUnread(0); return; }
    api.notificationsUnreadCount()
      .then((r) => setUnread(Number(r.unread ?? r.unreadCount ?? r.count ?? 0) || 0))
      .catch(() => setUnread(0));
  }, [user, path]);

  const link = (p: string) => (e: React.MouseEvent) => { e.preventDefault(); go(p); };
  const logout = () => api.logout().then(() => { setUser(null); go("/"); });
  const known = path in TITLES || path.startsWith("/developer")
    || path.startsWith("/games/") || path.startsWith("/users/");

  return (
    <div className="shell">
      <header className="topbar">
        <button className="hamburger" aria-label="Open menu" aria-expanded={drawer}
          onClick={() => setDrawer(!drawer)}>☰</button>
        <a className="logo" href="/" onClick={link("/")}>
          <img className="logoImg" src="/assets/logo.webp" alt="GameVerse logo" />
          GAME<span>VERSE</span></a>
        <nav className="mainNav" aria-label="Main">
          {NAV.map(([p, label]) => (
            <a key={p} href={p} onClick={link(p)}
              className={path === p ? "active" : ""}>{label}</a>
          ))}
        </nav>
        <div className="account">
          {user ? (<>
            <a href="/notifications" onClick={link("/notifications")}
              aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}>
              Notifications{unread > 0 &&
                <span className="badge ok" aria-hidden="true">{unread}</span>}</a>
            <div className="avatarWrap">
              <button className="avatarBtn" aria-haspopup="menu" aria-expanded={menu}
                onClick={() => setMenu(!menu)}>
                <span className="avatar" aria-hidden="true">
                  {user.username.slice(0, 1).toUpperCase()}</span>
                <span className="avatarName">{user.username}</span> ▾
              </button>
              {menu && (
                <div className="avatarMenu" role="menu">
                  <a href="/profile" onClick={link("/profile")}>Profile</a>
                  <a href="/notifications" onClick={link("/notifications")}>
                    Notifications{unread > 0 ? ` (${unread})` : ""}</a>
                  <a href="/wallet" onClick={link("/wallet")}>Wallet</a>
                  <a href="/developer" onClick={link("/developer")}>Developer</a>
                  {user.isAdmin &&
                    <a href="/admin.html">Admin</a>}
                  <button onClick={logout}>Log out</button>
                </div>
              )}
            </div>
          </>) : (
            <>
              <a href="/login" onClick={link("/login")}>Log in</a>
              <a className="btn small" href="/register" onClick={link("/register")}>Sign up</a>
            </>
          )}
        </div>
      </header>

      {drawer && (
        <div className="drawerWrap">
          <div className="drawerScrim" onClick={() => setDrawer(false)} />
          <nav className="drawer" aria-label="Mobile">
            <button className="drawerClose" aria-label="Close menu"
              onClick={() => setDrawer(false)}>✕</button>
            {NAV.map(([p, label]) => (
              <a key={p} href={p} onClick={link(p)}
                className={path === p ? "active" : ""}>{label}</a>
            ))}
            <hr />
            {user ? (<>
              <a href="/profile" onClick={link("/profile")}>Profile ({user.username})</a>
              <a href="/notifications" onClick={link("/notifications")}>
                Notifications{unread > 0 ? ` (${unread} unread)` : ""}</a>
              <a href="/wallet" onClick={link("/wallet")}>Wallet</a>
              <a href="/developer" onClick={link("/developer")}>Developer</a>
              {user.isAdmin && <a href="/admin.html">Admin</a>}
              <button className="drawerBtn" onClick={logout}>Log out</button>
            </>) : (<>
              <a href="/login" onClick={link("/login")}>Log in</a>
              <a href="/register" onClick={link("/register")}>Sign up</a>
            </>)}
          </nav>
        </div>
      )}

      <main>
        {path === "/" && <Home go={go} />}
        {(path === "/discover" || path === "/games") && <Discover go={go} />}
        {path.startsWith("/games/") &&
          <GameDetails id={decodeURIComponent(path.slice("/games/".length))}
            user={user} go={go} />}
        {path === "/wallet" && <Wallet user={user} go={go} />}
        {path === "/notifications" &&
          <Notifications user={user} go={go} onUnread={setUnread} />}
        {path === "/download" && <Download go={go} />}
        {path === "/developers" && <Developers go={go} />}
        {path === "/login" && <AuthForm mode="login" go={go} setUser={setUser} />}
        {path === "/register" && <AuthForm mode="register" go={go} setUser={setUser} />}
        {path === "/forgot-password" && <ForgotPassword go={go} />}
        {path === "/reset-password" && <ResetPassword go={go} />}
        {(path === "/dashboard" || path === "/profile" || path === "/settings") &&
          <Profile user={user} setUser={setUser} go={go} onLogout={logout} />}
        {path.startsWith("/users/") &&
          <PublicProfile username={decodeURIComponent(path.slice("/users/".length))}
            go={go} />}
        {path === "/admin" && <AdminRedirect />}
        {path.startsWith("/developer") &&
          <Developer user={user} setUser={setUser} go={go} path={path} />}
        {path === "/about" && <Static title="About GameVerse" body="GameVerse is a user-generated gaming platform. Create and publish games from this website; play them in the Android app with the protected Boy and Girl characters, server-authoritative multiplayer, proximity voice and room chat. One account works for both playing and developing — there are no built-in games, every game is deployed and published by a developer account." />}
        {path === "/help" && <Help go={go} />}
        {path === "/contact" && <Contact user={user} go={go} />}
        {path === "/privacy" && <Static title="Privacy Policy" body="We collect the account data needed to run GameVerse (email, username, gameplay and safety records). We do not sell personal data. Microphone audio is only transmitted when you enable voice in a game room. A full policy will be published before public launch." />}
        {path === "/terms" && <Static title="Terms of Service" body="You are responsible for content you publish. You may not replace or modify the protected GameVerse character system, cheat, or abuse other players. Games and accounts that break the rules may be removed. Full terms will be published before public launch." />}
        {(path === "/guidelines" || path === "/community-guidelines") &&
          <Static title="Community Guidelines" body="Be kind. No harassment, hate, scams, or sharing personal information. Use block and report tools in game. Voice and chat are moderated; younger players get stricter communication settings." />}
        {!known && (
          <section className="page narrow center">
            <h1>404 — Page not found</h1>
            <p className="muted">That page does not exist (or has moved).</p>
            <div className="row">
              <button className="btn" onClick={() => go("/")}>Go home</button>
              <button className="btn ghost" onClick={() => go("/discover")}>Discover games</button>
            </div>
          </section>
        )}
      </main>

      <footer>
        <div className="footerBrand">
          <a className="logo" href="/" onClick={link("/")}>
            <img className="logoImg" src="/assets/logo.webp" alt="" />GAME<span>VERSE</span></a>
          <p className="muted">Your world. Your games.<br />
            Create on the web, play in the Android app.</p>
        </div>
        <nav className="footerCol" aria-label="Platform">
          <h3>Platform</h3>
          <a href="/about" onClick={link("/about")}>About</a>
          <a href="/discover" onClick={link("/discover")}>Discover</a>
          <a href="/download" onClick={link("/download")}>Download</a>
        </nav>
        <nav className="footerCol" aria-label="Creators">
          <h3>Creators</h3>
          <a href="/developers" onClick={link("/developers")}>Developers</a>
          <a href="/studio.html">Studio</a>
          <a href="/wallet" onClick={link("/wallet")}>GV Wallet</a>
        </nav>
        <nav className="footerCol" aria-label="Support">
          <h3>Support</h3>
          <a href="/help" onClick={link("/help")}>Help</a>
          <a href="/contact" onClick={link("/contact")}>Contact</a>
        </nav>
        <nav className="footerCol" aria-label="Legal">
          <h3>Legal</h3>
          <a href="/privacy" onClick={link("/privacy")}>Privacy</a>
          <a href="/terms" onClick={link("/terms")}>Terms</a>
          <a href="/guidelines" onClick={link("/guidelines")}>Guidelines</a>
        </nav>
        <p className="copyright">© {new Date().getFullYear()} GameVerse. All rights reserved.</p>
      </footer>
    </div>
  );
}

function Home({ go }: { go: (p: string) => void }) {
  const { games, error } = useGames();
  const byPlays = [...(games ?? [])]
    .sort((a, b) => (b.play_count ?? 0) - (a.play_count ?? 0));
  const byNew = [...(games ?? [])].sort((a, b) =>
    (b.created_at ?? "").localeCompare(a.created_at ?? ""));
  return (
    <>
      <section className="hero">
        <img className="heroLogo" src="/assets/logo.webp" alt="GameVerse logo" />
        <h1>YOUR WORLD.<br />YOUR GAMES.</h1>
        <p>Create games in the Developer Studio, publish them to the world, and play
           with friends in the GameVerse Android app.</p>
        <div className="row">
          <button className="btn" onClick={() => go("/download")}>Download GameVerse APK</button>
          <button className="btn ghost" onClick={() => go("/discover")}>Explore Games</button>
          <button className="btn ghost" onClick={() => go("/developer")}>Create Your Own Game</button>
        </div>
        <img className="heroImg" src="/assets/sky-parkour.webp"
          alt="Sky Parkour — a GameVerse 3D parkour game" />
      </section>

      {error && <p className="error">Could not load games: {error}</p>}
      {games === null && !error && <Skeletons />}
      {games !== null && (<>
        <GameRow title="Featured Games" games={byPlays.slice(0, 3)} go={go}
          empty="No published games yet. Be the first creator." />
        <GameRow title="Popular Games" games={byPlays.slice(0, 6)} go={go}
          empty="No published games yet." />
        <GameRow title="Recently Published" games={byNew.slice(0, 6)} go={go}
          empty="No published games yet." />
      </>)}

      <section className="section">
        <h2>One platform, two sides</h2>
        <p className="muted lead">GameVerse is a user-generated gaming platform.
          The website is for your account, discovering games, and creating and
          publishing as a developer. Gameplay happens in the Android app — no game
          is built into the app, every game you play was deployed and published
          from a developer account. One account does both: play and create.</p>
        <div className="grid">
          {[
            ["Discover & play", "Browse published games here, then download and play them in the Android app with your library, friends and character in one account."],
            ["Create & publish", "Build maps, missions and game logic, deploy versions, and publish updates safely from the Developer Studio."],
            ["Safe by design", "Protected characters, server-authoritative gameplay, reporting and moderation keep every world fair."],
          ].map(([t, b]) => (
            <article className="card" key={t}><h3>{t}</h3><p>{b}</p></article>
          ))}
        </div>
      </section>

      <section className="section">
        <h2>Multiplayer, together</h2>
        <div className="grid">
          {[
            ["Rooms for up to 50", "Server-authoritative multiplayer rooms targeting 50 players per room, so movement and results stay fair for everyone."],
            ["Room text chat", "Chat with everyone in your room from the clean in-game chat popup."],
            ["Proximity voice", "Voice is proximity-only: you hear players near you in the world, and only when you enable your microphone. There is no video."],
          ].map(([t, b]) => (
            <article className="card" key={t}><h3>{t}</h3><p>{b}</p></article>
          ))}
        </div>
      </section>

      <section className="section split">
        <img className="splitImg" src="/assets/sky-parkour.webp"
          alt="A GameVerse character exploring a published 3D world" loading="lazy" />
        <div>
          <h2>Meet Boy &amp; Girl</h2>
          <p className="muted">Every player chooses one of exactly two protected
            default characters — <strong>Boy</strong> or <strong>Girl</strong> —
            with platform-controlled movement and animation. Developers build
            worlds around them but can never replace or modify the character
            system, so every game feels consistent and fair. Pick yours in your
            profile or in the app.</p>
          <button className="btn ghost" onClick={() => go("/profile")}>Choose your character</button>
        </div>
      </section>

      <section className="section ctaBand">
        <h2>BUILD YOUR OWN WORLD</h2>
        <p>Design a world, deploy it, publish it — and watch players explore it
           in the app. Developer access is free on your existing account.</p>
        <button className="btn" onClick={() => { window.location.href = "/studio.html"; }}>Open GameVerse Studio</button>
      </section>

      <section className="section split">
        <img className="coinImg xl" src="/assets/gv-coin.webp" alt="GV Coin" loading="lazy" />
        <div>
          <h2>GV Coin economy</h2>
          <p className="muted">GV Coin is the global GameVerse currency, tracked on
            an immutable ledger. Inside a game you can exchange GV for that game's
            own coin at the rate the developer sets — for example,
            <strong> 1 GV = 100 game coins</strong> in a game that chooses that
            rate. Rates differ per game, game coins work only in their own game,
            and they cannot be converted back to GV. Real-money purchases stay
            disabled until a verified payment provider is approved.</p>
          <button className="btn ghost" onClick={() => go("/wallet")}>Open GV Wallet</button>
        </div>
      </section>

      <section className="section ctaBand">
        <img className="heroLogo sm" src="/assets/logo.webp" alt="" />
        <h2>Take GameVerse anywhere</h2>
        <p>Download the Android app, log in with the same account, choose Boy or
           Girl, and start playing published games.</p>
        <button className="btn" onClick={() => go("/download")}>Download the APK</button>
      </section>
    </>
  );
}

function Discover({ go }: { go: (p: string) => void }) {
  const { games, error } = useGames();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [sort, setSort] = useState<"popular" | "newest" | "title">("popular");
  const categories = ["all", ...Array.from(new Set(
    (games ?? []).map((g) => g.category).filter(Boolean))).sort()];
  const q = query.trim().toLowerCase();
  const shown = (games ?? [])
    .filter((g) => category === "all" || g.category === category)
    .filter((g) => !q || g.title.toLowerCase().includes(q)
      || (g.developer_username ?? "").toLowerCase().includes(q))
    .sort((a, b) => sort === "popular"
      ? (b.play_count ?? 0) - (a.play_count ?? 0)
      : sort === "newest"
        ? (b.created_at ?? "").localeCompare(a.created_at ?? "")
        : a.title.localeCompare(b.title));
  return (
    <section className="page">
      <h1>Discover Games</h1>
      <p className="muted">Published games from GameVerse developers.
        Open one in the Android app to play — games don't run in the browser.</p>
      <div className="toolbar">
        <input type="search" aria-label="Search by title or developer"
          placeholder="Search title or developer…" value={query}
          onChange={(e) => setQuery(e.target.value)} />
        <label className="sortLabel">Sort
          <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="popular">Most popular</option>
            <option value="newest">Newest</option>
            <option value="title">Title A–Z</option>
          </select></label>
      </div>
      <div className="chips" role="group" aria-label="Categories">
        {categories.map((c) => (
          <button key={c} className={category === c ? "chip active" : "chip"}
            onClick={() => setCategory(c)}>{c === "all" ? "All" : c}</button>
        ))}
      </div>
      {error && <p className="error">Could not load games: {error}</p>}
      {games === null && !error && <Skeletons count={6} />}
      {games !== null && shown.length === 0 &&
        <p className="muted">No games match. Try a different search or category.</p>}
      <div className="grid">
        {shown.map((g) => <GameCard key={g.id} g={g} go={go} />)}
      </div>
    </section>
  );
}

function GameDetails({ id, user, go }: {
  id: string; user: ApiUser | null; go: (p: string) => void;
}) {
  const [game, setGame] = useState<ApiGame | null>(null);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("inappropriate");
  const [details, setDetails] = useState("");
  const [reportMsg, setReportMsg] = useState("");
  const [reportErr, setReportErr] = useState("");
  useEffect(() => {
    let live = true;
    api.games()
      .then(async (r) => {
        const found = r.games.find((g) => g.id === id);
        if (found) return found;
        return (await api.game(id)).game; // fallback: direct fetch
      })
      .then((g) => { if (live) setGame(g); })
      .catch((e) => { if (live) setError(errMsg(e, "This game")); });
    return () => { live = false; };
  }, [id]);
  useEffect(() => {
    if (game) document.title = `${game.title} — GameVerse`;
  }, [game]);

  if (error) return (
    <section className="page"><h1>Game not found</h1>
      <p className="error">{error}</p>
      <button className="btn" onClick={() => go("/discover")}>Back to Discover</button>
    </section>);
  if (!game) return <section className="page"><Skeletons count={1} /></section>;

  const thumb = gameThumb(game);
  const submitReport = async (e: React.FormEvent) => {
    e.preventDefault(); setReportMsg(""); setReportErr("");
    try {
      await api.reportGame(game.id, reason, details);
      setReportMsg("Thanks — your report was sent to the moderation team.");
      setDetails("");
    } catch (err) { setReportErr(errMsg(err, "Reporting")); }
  };
  return (
    <section className="page">
      {thumb && <img className="detailImg" src={thumb} alt={game.title}
        onError={(e) => { e.currentTarget.remove(); }} />}
      <h1>{game.title}</h1>
      <p className="muted">
        {game.developer_username && <>by{" "}
          <a href={`/users/${game.developer_username}`}
            onClick={(e) => { e.preventDefault(); go(`/users/${game.developer_username}`); }}>
            {game.developer_username}</a> · </>}
        {game.category}
        {game.current_version ? ` · version ${game.current_version}` : ""}
        {` · ${(game.play_count ?? 0).toLocaleString()} plays`}
        {game.max_players ? ` · up to ${game.max_players} players` : ""}
        {game.created_at ? ` · published ${fmtDate(game.created_at)}` : ""}
      </p>
      <p className="lead">{game.description || "No description provided."}</p>
      <div className="card">
        <h2>Play in the Android app</h2>
        <p className="muted">Games are played in the GameVerse Android app, not in
          the browser. Download the app, log in, and open “{game.title}”.</p>
        <button className="btn" onClick={() => go("/download")}>
          ⬇ Download GameVerse APK</button>
      </div>
      <GameEconomy game={game} user={user} go={go} />
      <h2>Report this game</h2>
      {user ? (
        <form onSubmit={submitReport} className="narrow">
          <label>Reason
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="inappropriate">Inappropriate content</option>
              <option value="harassment">Harassment or bullying</option>
              <option value="scam">Scam or fraud</option>
              <option value="cheating">Cheating or exploits</option>
              <option value="copyright">Copyright infringement</option>
              <option value="other">Other</option>
            </select></label>
          <label>Details (optional)
            <textarea value={details} maxLength={1000}
              onChange={(e) => setDetails(e.target.value)}
              placeholder="What happened?" /></label>
          {reportErr && <p className="error">{reportErr}</p>}
          {reportMsg && <p className="success">{reportMsg}</p>}
          <button className="btn ghost" type="submit">Send report</button>
        </form>
      ) : (
        <p className="muted">Please <a href="/login"
          onClick={(e) => { e.preventDefault(); go("/login"); }}>log in</a> to report this game.</p>
      )}
    </section>
  );
}

function Developers({ go }: { go: (p: string) => void }) {
  return (
    <section className="page">
      <h1>Developers</h1>
      <p className="lead muted">Build your own world on GameVerse. One account is
        both player and developer — enable developer access, create a game,
        deploy scene versions, and publish them for players in the Android app.</p>
      <div className="grid">
        {[
          ["Create", "Draft games with a title, description and category from the Studio."],
          ["Deploy", "Upload scene versions; the protected Boy/Girl character system is built in."],
          ["Publish & update", "Publish, unpublish, republish or roll back versions safely at any time."],
          ["Earn", "Set your game's coin rate and shop items; GV earnings land in your developer balance."],
        ].map(([t, b]) => (
          <article className="card" key={t}><h2>{t}</h2><p>{b}</p></article>
        ))}
      </div>
      <button className="btn" onClick={() => { window.location.href = "/studio.html"; }}>Open GameVerse Studio</button>
    </section>
  );
}

function Download({ go }: { go: (p: string) => void }) {
  const [release, setRelease] = useState<ApiRelease | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    api.latestRelease()
      .then((r) => setRelease(r.release))
      .catch((e) => setError(errMsg(e, "Release info")))
      .finally(() => setLoading(false));
  }, []);
  const apkUrl = release?.file_url || APK_FALLBACK;
  return (
    <section className="page">
      <h1>Download GameVerse</h1>
      <p>The Android app is where you discover, download and play games.
         Log in with the same account, choose Boy or Girl, and play games
         deployed by developers. No game is built into the app.</p>
      {loading && <Skeletons count={1} />}
      {release && (
        <div className="card">
          <h2>Latest release{release.version ? ` — v${release.version}` : ""}</h2>
          <p className="muted">
            {fmtBytes(release.file_size) && <>Size: {fmtBytes(release.file_size)} · </>}
            {release.created_at && <>Released {fmtDate(release.created_at)} · </>}
            {release.min_android && <>Requires Android {release.min_android} or newer</>}
          </p>
          {release.release_notes &&
            <><h3>Release notes</h3><p className="prewrap">{release.release_notes}</p></>}
        </div>
      )}
      {error && <p className="muted">{error} You can still download the latest
        build below.</p>}
      <p><a className="btn" href={apkUrl}>⬇ Download GameVerse APK (Android)</a></p>
      <p className="muted">This is the latest debug build, updated automatically
         from the GameVerse repository. It is not a Play Store release yet.</p>
      <h2>How to install</h2>
      <ol className="steps">
        <li>Tap the download button above on your Android phone.</li>
        <li>Open the downloaded <strong>GameVerse APK</strong> file.</li>
        <li>If Android asks, allow installing apps from your browser, then tap Install.</li>
        <li>Open GameVerse, log in (or play as guest), choose Boy or Girl.</li>
        <li>Pick a published game and start playing.</li>
      </ol>
      <p className="muted">Trouble installing? See the{" "}
        <a href="/help" onClick={(e) => { e.preventDefault(); go("/help"); }}>Help page</a>{" "}
        or <a href="/contact" onClick={(e) => { e.preventDefault(); go("/contact"); }}>
        contact support</a>.</p>
    </section>
  );
}

function AuthForm({ mode, go, setUser }: {
  mode: "login" | "register"; go: (p: string) => void; setUser: (u: ApiUser) => void;
}) {
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [terms, setTerms] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // MFA second factor (login only): shown after the server answers
  // 401 { mfaRequired: true }; codes live in component state only.
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError("");
    if (mode === "register") {
      if (password !== confirm) { setError("Passwords do not match."); return; }
      if (!terms) {
        setError("Please accept the Terms and Community Guidelines to continue.");
        return;
      }
    }
    setBusy(true);
    try {
      const r = mode === "login"
        ? await api.login(email, password, mfaRequired
            ? (useRecovery ? { recoveryCode: recoveryCode.trim() }
                           : { mfaCode: mfaCode.trim() })
            : undefined)
        : await api.register(email, username, password);
      setMfaCode(""); setRecoveryCode("");
      setUser(r.user); go("/profile");
    } catch (err) {
      const payload = (err as ApiError)?.payload;
      if (mode === "login" && payload?.mfaRequired === true) {
        setError(mfaRequired
          ? "That code was not accepted. Enter a fresh 6-digit code from your authenticator app, or use a recovery code."
          : "This account has two-factor authentication (MFA) enabled. Enter the 6-digit code from your authenticator app.");
        setMfaRequired(true); setMfaCode("");
      } else setError(errMsg(err, "Signing in"));
    }
    finally { setBusy(false); }
  };
  const nav = (p: string) => (e: React.MouseEvent) => { e.preventDefault(); go(p); };
  return (
    <section className="page narrow">
      <h1>{mode === "login" ? "Log in" : "Create your account"}</h1>
      <p className="muted">One account for playing and developing.</p>
      <form onSubmit={submit}>
        <label>Email<input type="email" required autoComplete="email" value={email}
          onChange={(e) => setEmail(e.target.value)} /></label>
        {mode === "register" && (
          <label>Username<input required autoComplete="username" value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="3-20 chars, letters/numbers/_" /></label>
        )}
        <label>Password<input type="password" required
          autoComplete={mode === "login" ? "current-password" : "new-password"}
          value={password} onChange={(e) => setPassword(e.target.value)}
          placeholder="10+ chars, upper + lower + number" /></label>
        {mode === "register" && (<>
          <label>Confirm password<input type="password" required
            autoComplete="new-password" value={confirm}
            onChange={(e) => setConfirm(e.target.value)} /></label>
          <label className="check">
            <input type="checkbox" checked={terms} required
              onChange={(e) => setTerms(e.target.checked)} />
            <span>I agree to the <a href="/terms" onClick={nav("/terms")}>Terms of
              Service</a> and <a href="/guidelines"
              onClick={nav("/guidelines")}>Community Guidelines</a>.</span>
          </label>
        </>)}
        {mode === "login" && mfaRequired && (
          <div className="card">
            <p><strong>Two-factor authentication</strong></p>
            {!useRecovery ? (
              <label>Authenticator code
                <input required inputMode="numeric" autoComplete="one-time-code"
                  pattern="[0-9 ]*" maxLength={10} value={mfaCode} autoFocus
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="6-digit code" /></label>
            ) : (
              <label>Recovery code
                <input required autoComplete="off" value={recoveryCode} autoFocus
                  onChange={(e) => setRecoveryCode(e.target.value)}
                  placeholder="One of your saved recovery codes" /></label>
            )}
            <p className="muted small">Recovery codes are single-use.</p>
            <button className="btn small ghost" type="button"
              onClick={() => { setUseRecovery(!useRecovery); setError(""); }}>
              {useRecovery ? "Use authenticator code instead"
                           : "Use a recovery code instead"}</button>
          </div>
        )}
        {error && <p className="error">{error}</p>}
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "Please wait…"
            : mode === "login" ? (mfaRequired ? "Verify & log in" : "Log in")
            : "Sign up"}</button>
      </form>
      {mode === "login" ? (<>
        <p><a href="/forgot-password" onClick={nav("/forgot-password")}>Forgot password?</a></p>
        <p className="muted">New here? <a href="/register" onClick={nav("/register")}>Sign up</a></p>
      </>) : (
        <p className="muted">Already have an account?{" "}
          <a href="/login" onClick={nav("/login")}>Log in</a></p>
      )}
    </section>
  );
}

function ForgotPassword({ go }: { go: (p: string) => void }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError("");
    try { await api.forgotPassword(email); setSent(true); }
    catch (err) { setError(errMsg(err, "Password reset")); }
  };
  return (
    <section className="page narrow">
      <h1>Forgot password</h1>
      {sent ? (
        <p className="success">If an account exists for that email, reset
          instructions will be sent to it.</p>
      ) : (
        <form onSubmit={submit}>
          <label>Email<input type="email" required autoComplete="email" value={email}
            onChange={(e) => setEmail(e.target.value)} /></label>
          {error && <p className="error">{error}</p>}
          <button className="btn" type="submit">Send reset instructions</button>
        </form>
      )}
      <p className="muted small">Honest note: email delivery for password resets
        is not live yet, so a reset email may not arrive. If you're locked out,
        please contact support from the Help page.</p>
      <p><a href="/login" onClick={(e) => { e.preventDefault(); go("/login"); }}>
        Back to log in</a></p>
    </section>
  );
}

function ResetPassword({ go }: { go: (p: string) => void }) {
  const token = new URLSearchParams(window.location.search).get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError("");
    if (password !== confirm) { setError("Passwords do not match."); return; }
    try { await api.resetPassword(token, password); setDone(true); }
    catch (err) { setError(errMsg(err, "Password reset")); }
  };
  return (
    <section className="page narrow">
      <h1>Reset password</h1>
      {!token && <p className="error">This reset link is missing its token.
        Request a new one from the forgot-password page.</p>}
      {done ? (<>
        <p className="success">Your password has been reset.</p>
        <button className="btn" onClick={() => go("/login")}>Log in</button>
      </>) : (
        <form onSubmit={submit}>
          <label>New password<input type="password" required
            autoComplete="new-password" value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="10+ chars, upper + lower + number" /></label>
          <label>Confirm new password<input type="password" required
            autoComplete="new-password" value={confirm}
            onChange={(e) => setConfirm(e.target.value)} /></label>
          {error && <p className="error">{error}</p>}
          <button className="btn" type="submit" disabled={!token}>Reset password</button>
        </form>
      )}
    </section>
  );
}

function Profile({ user, setUser, go, onLogout }: {
  user: ApiUser | null; setUser: (u: ApiUser) => void;
  go: (p: string) => void; onLogout: () => void;
}) {
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [character, setCharacter] = useState<"boy" | "girl">("boy");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [pwMsg, setPwMsg] = useState("");
  const [pwErr, setPwErr] = useState("");
  const [sessions, setSessions] = useState<ApiSession[] | null>(null);
  const [sessErr, setSessErr] = useState("");
  useEffect(() => {
    if (!user) return;
    setDisplayName(user.displayName ?? "");
    setBio(user.bio ?? "");
    if (user.characterType) setCharacter(user.characterType);
    api.sessions().then((r) => setSessions(r.sessions))
      .catch((e) => setSessErr(errMsg(e, "Sessions")));
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!user) return (
    <section className="page"><h1>Profile</h1><p>Please log in first.</p>
      <button className="btn" onClick={() => go("/login")}>Log in</button></section>
  );
  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault(); setError(""); setNotice("");
    try {
      const r = await api.updateProfile(
        { displayName: displayName.trim(), bio: bio.trim(), characterType: character });
      setUser(r.user ?? { ...user, displayName: displayName.trim(),
        bio: bio.trim(), characterType: character });
      setNotice("Profile saved.");
    } catch (err) { setError(errMsg(err, "Profile editing")); }
  };
  const pickCharacter = (c: "boy" | "girl") => {
    setCharacter(c); setError("");
    api.setCharacter(c).then(() => setUser({ ...user, characterType: c }))
      .catch((e) => setError(errMsg(e, "Character selection")));
  };
  const changePw = async (e: React.FormEvent) => {
    e.preventDefault(); setPwMsg(""); setPwErr("");
    if (newPw !== confirmPw) { setPwErr("New passwords do not match."); return; }
    try {
      await api.changePassword(curPw, newPw);
      setPwMsg("Password changed."); setCurPw(""); setNewPw(""); setConfirmPw("");
    } catch (err) { setPwErr(errMsg(err, "Changing password")); }
  };
  const revoke = async (id: string) => {
    setSessErr("");
    try {
      await api.revokeSession(id);
      setSessions((s) => (s ?? []).filter((x) => x.id !== id));
    } catch (e) { setSessErr(errMsg(e, "Revoking sessions")); }
  };
  return (
    <section className="page">
      <div className="profileHead">
        <span className="avatar lg" aria-hidden="true">
          {user.username.slice(0, 1).toUpperCase()}</span>
        <div>
          <h1>{user.displayName || user.username}</h1>
          <p className="muted">@{user.username} · {user.email} ·
            joined {fmtDate(user.createdAt)}
            {user.developerEnabled ? " · developer" : ""}
            {user.isAdmin ? " · admin" : ""}</p>
          {user.bio && <p>{user.bio}</p>}
        </div>
      </div>
      <p><a href={`/users/${user.username}`}
        onClick={(e) => { e.preventDefault(); go(`/users/${user.username}`); }}>
        View public profile</a></p>

      <h2>Edit profile</h2>
      <form onSubmit={saveProfile} className="narrow">
        <label>Display name<input value={displayName} maxLength={50}
          onChange={(e) => setDisplayName(e.target.value)} /></label>
        <label>Bio<textarea value={bio} maxLength={300} rows={3}
          onChange={(e) => setBio(e.target.value)}
          placeholder="Tell players about yourself…" /></label>
        <label>Character
          <select value={character}
            onChange={(e) => setCharacter(e.target.value as "boy" | "girl")}>
            <option value="boy">Boy</option>
            <option value="girl">Girl</option>
          </select></label>
        {error && <p className="error">{error}</p>}
        {notice && <p className="success">{notice}</p>}
        <button className="btn" type="submit">Save profile</button>
      </form>

      <h2>Your character</h2>
      <p>{user.characterType
        ? `Selected: ${user.characterType}` : "Not selected yet — pick Boy or Girl."}</p>
      <div className="row left">
        <button className={character === "boy" ? "btn" : "btn ghost"}
          onClick={() => pickCharacter("boy")}>Boy</button>
        <button className={character === "girl" ? "btn" : "btn ghost"}
          onClick={() => pickCharacter("girl")}>Girl</button>
      </div>

      <h2>Developer access</h2>
      {user.developerEnabled
        ? <button className="btn" onClick={() => go("/developer")}>
            Open Developer Studio</button>
        : <button className="btn" onClick={() =>
            api.enableDeveloper()
              .then(() => setUser({ ...user, developerEnabled: true }))
              .catch((e) => setError(errMsg(e, "Developer access")))}>
            Enable developer access</button>}

      <h2>Change password</h2>
      <form onSubmit={changePw} className="narrow">
        <label>Current password<input type="password" required
          autoComplete="current-password" value={curPw}
          onChange={(e) => setCurPw(e.target.value)} /></label>
        <label>New password<input type="password" required
          autoComplete="new-password" value={newPw}
          onChange={(e) => setNewPw(e.target.value)}
          placeholder="10+ chars, upper + lower + number" /></label>
        <label>Confirm new password<input type="password" required
          autoComplete="new-password" value={confirmPw}
          onChange={(e) => setConfirmPw(e.target.value)} /></label>
        {pwErr && <p className="error">{pwErr}</p>}
        {pwMsg && <p className="success">{pwMsg}</p>}
        <button className="btn ghost" type="submit">Change password</button>
      </form>

      <MfaPanel />
      <h2>Active sessions</h2>
      {sessErr && <p className="muted">{sessErr}</p>}
      {sessions === null && !sessErr && <p className="muted">Loading sessions…</p>}
      {sessions?.length === 0 && <p className="muted">No other sessions found.</p>}
      {sessions?.map((s) => (
        <div className="listRow" key={s.id}>
          <span>Session {String(s.id).slice(0, 8)}…
            {s.created_at ? ` · started ${fmtDate(s.created_at)}` : ""}
            {s.expires_at ? ` · expires ${fmtDate(s.expires_at)}` : ""}</span>
          <button className="btn small ghost" onClick={() => revoke(s.id)}>Revoke</button>
        </div>
      ))}

      {user.isAdmin && <AdminEconomy />}
      <h2>Friends &amp; achievements</h2>
      <p className="muted">Friends, recently played games and achievements arrive
        with the social features in later phases.</p>
      <p><button className="btn ghost" onClick={onLogout}>Log out</button></p>
    </section>
  );
}


/** Two-factor authentication (TOTP) management. The enroll secret and
 * recovery codes are kept in component state only — never localStorage —
 * and are shown exactly once, as returned by the server. */
function MfaPanel() {
  const [password, setPassword] = useState("");
  const [enroll, setEnroll] = useState<MfaEnrollResult | null>(null);
  const [code, setCode] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [disableRecovery, setDisableRecovery] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [msg, setMsg] = useState(""); const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); setMsg(`${what} copied.`); }
    catch { setErr(`Could not copy automatically — select and copy the ${what} manually.`); }
  };
  const needPassword = () => {
    if (password) return false;
    setErr("Enter your current password first — the server re-checks it for every MFA change.");
    return true;
  };
  const startEnroll = async () => {
    setErr(""); setMsg(""); if (needPassword()) return;
    setBusy(true);
    try {
      const r = await api.mfaEnroll(password);
      setEnroll(r); setEnabled(false);
      setMsg("Enrollment started. Add the secret to your authenticator app, save the recovery codes, then verify a code below. MFA does not protect login until you verify.");
    } catch (e) {
      if ((e as ApiError)?.status === 409) setEnabled(true);
      setErr(errMsg(e, "MFA enrollment"));
    } finally { setBusy(false); }
  };
  const verify = async () => {
    setErr(""); setMsg(""); if (needPassword()) return;
    if (!code.trim()) { setErr("Enter the 6-digit code from your authenticator app."); return; }
    setBusy(true);
    try {
      await api.mfaVerify(password, code.trim());
      setEnabled(true); setEnroll(null); setCode(""); setPassword("");
      setMsg("MFA is now enabled. You will be asked for a code at every login.");
    } catch (e) { setErr(errMsg(e, "MFA verification")); }
    finally { setBusy(false); }
  };
  const disable = async () => {
    setErr(""); setMsg(""); if (needPassword()) return;
    setBusy(true);
    try {
      await api.mfaDisable(password, useRecovery
        ? { recoveryCode: disableRecovery.trim() }
        : { code: disableCode.trim() });
      setEnabled(false); setEnroll(null);
      setDisableCode(""); setDisableRecovery(""); setPassword("");
      setMsg("MFA has been disabled for this account.");
    } catch (e) { setErr(errMsg(e, "Disabling MFA")); }
    finally { setBusy(false); }
  };
  return (
    <>
      <h2>Two-factor authentication (MFA)</h2>
      <p className="muted">
        {enabled === true ? "MFA is enabled on this account."
          : enabled === false ? "MFA is not enabled yet."
          : "Protect your account with an authenticator app (TOTP). "
            + "If MFA is already enabled, starting enrollment will say so."}
      </p>
      <div className="narrow" style={{ display: "grid", gap: "1rem" }}>
        <label>Current password
          <input type="password" autoComplete="current-password" value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Required for every MFA change" /></label>
        <div className="row left">
          <button className="btn ghost" type="button" disabled={busy}
            onClick={startEnroll}>Start MFA enrollment</button>
        </div>
        {enroll && (
          <div className="card">
            <p><strong>Save this now — shown only once.</strong> It is not
              stored in this browser.</p>
            <p>Secret key:<br /><code className="prewrap">{enroll.secret}</code></p>
            <div className="row left">
              <button className="btn small ghost" type="button"
                onClick={() => copy(enroll.secret, "Secret key")}>Copy secret</button>
            </div>
            <p>Authenticator setup link (otpauth):<br />
              <code className="prewrap">{enroll.otpauthUri}</code></p>
            <div className="row left">
              <button className="btn small ghost" type="button"
                onClick={() => copy(enroll.otpauthUri, "Setup link")}>Copy setup link</button>
            </div>
            <p><strong>Recovery codes</strong> (each works once if you lose
              your authenticator):</p>
            <pre className="prewrap">{enroll.recoveryCodes.join("\n")}</pre>
            <div className="row left">
              <button className="btn small ghost" type="button"
                onClick={() => copy(enroll.recoveryCodes.join("\n"), "Recovery codes")}>
                Copy recovery codes</button>
              <button className="btn small ghost" type="button"
                onClick={() => setEnroll(null)}>Hide secret &amp; codes</button>
            </div>
          </div>
        )}
        <label>Authenticator code (to enable MFA)
          <input inputMode="numeric" autoComplete="one-time-code" maxLength={10}
            value={code} onChange={(e) => setCode(e.target.value)}
            placeholder="6-digit code" /></label>
        <div className="row left">
          <button className="btn" type="button" disabled={busy}
            onClick={verify}>Verify &amp; enable MFA</button>
        </div>
        <h3>Disable MFA</h3>
        {!useRecovery ? (
          <label>Authenticator code
            <input inputMode="numeric" autoComplete="one-time-code" maxLength={10}
              value={disableCode} onChange={(e) => setDisableCode(e.target.value)}
              placeholder="6-digit code" /></label>
        ) : (
          <label>Recovery code
            <input autoComplete="off" value={disableRecovery}
              onChange={(e) => setDisableRecovery(e.target.value)}
              placeholder="One saved recovery code" /></label>
        )}
        <div className="row left">
          <button className="btn small ghost" type="button"
            onClick={() => setUseRecovery(!useRecovery)}>
            {useRecovery ? "Use authenticator code instead"
                         : "Use a recovery code instead"}</button>
          <button className="btn ghost dangerBtn" type="button" disabled={busy}
            onClick={disable}>Disable MFA</button>
        </div>
        {err && <p className="error">{err}</p>}
        {msg && <p className="success">{msg}</p>}
      </div>
    </>
  );
}

const notifRead = (n: ApiNotification) =>
  Boolean(n.read_at) || n.read === true || n.read === 1
  || n.is_read === true || n.is_read === 1;

function Notifications({ user, go, onUnread }: {
  user: ApiUser | null; go: (p: string) => void;
  onUnread: (n: number) => void;
}) {
  const [items, setItems] = useState<ApiNotification[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState("");
  const syncUnread = (list: ApiNotification[]) =>
    onUnread(list.filter((n) => !notifRead(n)).length);
  const load = () => {
    setError(""); setUnavailable(false);
    api.notifications(30, 0).then((r) => {
      const list = r.notifications ?? r.items ?? [];
      setItems(list); syncUnread(list);
    }).catch((e) => {
      const st = (e as ApiError)?.status;
      if (st === 404 || st === 503) {
        // Endpoint not live yet: honest empty state, no fake data.
        setItems([]); setUnavailable(true); onUnread(0);
      } else { setItems([]); setError(errMsg(e, "Notifications")); }
    });
  };
  useEffect(() => { if (user) load(); }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!user) return (
    <section className="page"><h1>Notifications</h1><p>Please log in first.</p>
      <button className="btn" onClick={() => go("/login")}>Log in</button></section>
  );
  const markRead = async (n: ApiNotification) => {
    if (notifRead(n)) return;
    const prev = items ?? [];
    const next = prev.map((x) => x.id === n.id
      ? { ...x, read: true, read_at: new Date().toISOString() } : x);
    setItems(next); syncUnread(next); setError("");
    try { await api.notificationRead(n.id); }
    catch (e) { setItems(prev); syncUnread(prev); setError(errMsg(e, "Marking read")); }
  };
  const markAll = async () => {
    const prev = items ?? [];
    const next = prev.map((x) => ({ ...x, read: true,
      read_at: x.read_at ?? new Date().toISOString() }));
    setItems(next); onUnread(0); setError("");
    try { await api.notificationsReadAll(); }
    catch (e) { setItems(prev); syncUnread(prev); setError(errMsg(e, "Marking all read")); }
  };
  const unreadCount = (items ?? []).filter((n) => !notifRead(n)).length;
  return (
    <section className="page">
      <h1>Notifications</h1>
      <div className="row left">
        <button className="btn small ghost" onClick={load}>Refresh</button>
        {unreadCount > 0 &&
          <button className="btn small" onClick={markAll}>
            Mark all read ({unreadCount})</button>}
      </div>
      {error && <p className="error">{error}</p>}
      {items === null && !error && <p className="muted">Loading notifications…</p>}
      {items !== null && items.length === 0 && (
        <p className="muted">{unavailable
          ? "No notifications yet. (The notifications service isn't live on the server yet, so nothing can appear here for now.)"
          : "No notifications yet. Friend requests, game updates and purchases will appear here."}</p>
      )}
      {(items ?? []).map((n) => (
        <div className="listRow" key={n.id}
          style={notifRead(n) ? { opacity: .65 } : undefined}>
          <span>
            <strong>{n.title ?? n.type ?? n.kind ?? "Notification"}</strong>
            {(n.body ?? n.message) && <><br />{n.body ?? n.message}</>}
            {n.created_at && <><br /><span className="muted small">
              {new Date(n.created_at).toLocaleString()}</span></>}
            {!notifRead(n) && <> <span className="badge ok">new</span></>}
          </span>
          {!notifRead(n) &&
            <button className="btn small ghost" onClick={() => markRead(n)}>
              Mark read</button>}
        </div>
      ))}
    </section>
  );
}

function PublicProfile({ username, go }: { username: string; go: (p: string) => void }) {
  const [profile, setProfile] = useState<ApiPublicUser | null>(null);
  const [error, setError] = useState("");
  const { games } = useGames();
  useEffect(() => {
    api.publicUser(username).then((r) => setProfile(r.user))
      .catch((e) => setError(errMsg(e, "Public profiles")));
  }, [username]);
  const own = (games ?? []).filter((g) => g.developer_username === username);
  return (
    <section className="page">
      {error && <><h1>@{username}</h1><p className="error">{error}</p></>}
      {!profile && !error && <Skeletons count={1} />}
      {profile && (<>
        <div className="profileHead">
          <span className="avatar lg" aria-hidden="true">
            {profile.username.slice(0, 1).toUpperCase()}</span>
          <div>
            <h1>{profile.display_name || profile.username}</h1>
            <p className="muted">@{profile.username}
              {profile.created_at ? ` · joined ${fmtDate(profile.created_at)}` : ""}
              {truthy(profile.developer_enabled) ? " · developer" : ""}
              {profile.character_type ? ` · character: ${profile.character_type}` : ""}</p>
            {profile.bio && <p>{profile.bio}</p>}
          </div>
        </div>
      </>)}
      <h2>Games by @{username}</h2>
      {games === null
        ? <Skeletons />
        : own.length === 0
          ? <p className="muted">No published games yet.</p>
          : <div className="grid">{own.map((g) =>
              <GameCard key={g.id} g={g} go={go} />)}</div>}
    </section>
  );
}

function Help({ go }: { go: (p: string) => void }) {
  const faqs: Array<[string, string]> = [
    ["Can I play games on the website?",
     "No — gameplay happens in the GameVerse Android app. The website is for your account, discovering games, and creating and publishing as a developer."],
    ["Do I need separate player and developer accounts?",
     "No. One account does both. Enable developer access from your profile, then open the Developer Studio."],
    ["How do I install the Android app?",
     "Open the Download page on your phone, download the APK, open the file, allow installs from your browser if Android asks, and tap Install. It is a debug build, not a Play Store release yet."],
    ["Can I change the default character?",
     "You can choose Boy or Girl, but the character system itself is protected: movement and animation are platform-controlled so every game feels consistent and fair. Developers cannot replace it."],
    ["How does multiplayer voice work?",
     "Voice is proximity-only — you hear players near you in the world — and only when you enable your microphone. Rooms also have text chat. There is no video."],
    ["What is GV Coin?",
     "GV Coin is the global GameVerse currency. In a game you can exchange GV for that game's own coin at the developer's rate (for example 1 GV = 100 game coins where a game sets that rate). Game coins work only in their own game and cannot be converted back. Real-money purchases are not enabled yet."],
    ["I forgot my password. What can I do?",
     "Use the forgot-password page. Note that reset email delivery is not live yet; if you are locked out, contact support below."],
    ["How do I report a game or player?",
     "Open the game's page on this website and use the report form (log in first), or use the report tools in game."],
  ];
  return (
    <section className="page">
      <h1>Help &amp; FAQ</h1>
      {faqs.map(([q, a]) => (
        <details className="faq" key={q}>
          <summary>{q}</summary><p className="muted">{a}</p>
        </details>
      ))}
      <h2>Still need help?</h2>
      <p className="muted">Send a support ticket and we'll get back to you.</p>
      <button className="btn" onClick={() => go("/contact")}>Contact support</button>
    </section>
  );
}

function Contact({ user, go }: { user: ApiUser | null; go: (p: string) => void }) {
  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState("other");
  const [message, setMessage] = useState("");
  const [tickets, setTickets] = useState<ApiSupportTicket[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = () => api.myTickets().then((r) => setTickets(r.tickets))
    .catch((e) => setError(errMsg(e, "Support tickets")));
  useEffect(() => { if (user) load(); }, [user]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!user) return (
    <section className="page narrow">
      <h1>Contact Support</h1>
      <p className="muted">Log in to send a support ticket and track replies.
        Many answers are already on the Help page.</p>
      <div className="row left">
        <button className="btn" onClick={() => go("/login")}>Log in</button>
        <button className="btn ghost" onClick={() => go("/help")}>Read the FAQ</button>
      </div>
    </section>
  );
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(""); setNotice("");
    try {
      await api.createTicket(subject, category, message);
      setNotice("Ticket sent. We'll reply here.");
      setSubject(""); setMessage(""); load();
    } catch (err) { setError(errMsg(err, "Support tickets")); }
  };
  return (
    <section className="page">
      <h1>Contact Support</h1>
      <form onSubmit={submit} className="narrow">
        <label>Subject<input required maxLength={120} value={subject}
          onChange={(e) => setSubject(e.target.value)} /></label>
        <label>Category
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="other">General</option>
            <option value="account">Account</option>
            <option value="game">Game issue</option>
            <option value="developer">Developer</option>
            <option value="economy">GV Coin / economy</option>
            <option value="technical">Technical / report abuse</option>
          </select></label>
        <label>Message<textarea required maxLength={4000} rows={5} value={message}
          onChange={(e) => setMessage(e.target.value)} /></label>
        {error && <p className="error">{error}</p>}
        {notice && <p className="success">{notice}</p>}
        <button className="btn" type="submit">Send ticket</button>
      </form>
      <h2>Your tickets</h2>
      {tickets === null && !error && <p className="muted">Loading tickets…</p>}
      {tickets?.length === 0 && <p className="muted">No tickets yet.</p>}
      {tickets?.map((t) => (
        <article className="card ticket" key={t.id}>
          <h3>{t.subject || "Support ticket"}{" "}
            <span className="badge">{t.status || "open"}</span></h3>
          <p className="muted">{t.category || "general"}
            {t.created_at ? ` · ${fmtDate(t.created_at)}` : ""}</p>
          {t.message && <p className="prewrap">{t.message}</p>}
          {typeof t.reply === "string" && t.reply &&
            <p><strong>Support:</strong> {t.reply}</p>}
        </article>
      ))}
    </section>
  );
}

function looseText(row: LooseRow, keys: string[]): string {
  return keys.map((k) => row[k]).filter((v) => v != null && v !== "")
    .map(String).join(" · ");
}

/** Admin is a separate webpage now (admin.html / src/admin.tsx). */
function AdminRedirect() {
  useEffect(() => { window.location.replace("/admin.html"); }, []);
  return (
    <section className="page narrow center">
      <h1>Admin</h1>
      <p className="muted">The admin panel has moved to its own page.</p>
      <p><a className="btn" href="/admin.html">Open GameVerse Admin</a></p>
    </section>
  );
}

// Superseded by the standalone admin webpage (src/admin.tsx); kept unused
// for reference/rollback. Do not route to it.
function Admin({ user, go }: { user: ApiUser | null; go: (p: string) => void }) {
  const [stats, setStats] = useState<ApiAdminStats | null>(null);
  const [statsErr, setStatsErr] = useState("");
  const [search, setSearch] = useState("");
  const [users, setUsers] = useState<ApiAdminUser[] | null>(null);
  const [usersErr, setUsersErr] = useState("");
  const [reports, setReports] = useState<LooseRow[] | null>(null);
  const [reportsErr, setReportsErr] = useState("");
  const [logs, setLogs] = useState<LooseRow[] | null>(null);
  const [logsErr, setLogsErr] = useState("");
  const [notice, setNotice] = useState("");
  const { games, error: gamesErr } = useGames();
  const [gameState, setGameState] = useState<Record<string, string>>({});

  const loadUsers = (q: string) => api.adminUsers(q)
    .then((r) => { setUsers(r.users); setUsersErr(""); })
    .catch((e) => setUsersErr(errMsg(e, "Admin user list")));
  const loadReports = () => api.adminReports()
    .then((r) => { setReports(r.reports); setReportsErr(""); })
    .catch((e) => setReportsErr(errMsg(e, "Admin reports")));
  useEffect(() => {
    if (!user?.isAdmin) return;
    api.adminStats().then((r) => setStats(r.stats))
      .catch((e) => setStatsErr(errMsg(e, "Admin stats")));
    loadUsers("");
    loadReports();
    api.adminAudit().then((r) => setLogs(r.logs))
      .catch((e) => setLogsErr(errMsg(e, "Audit log")));
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!user) return (
    <section className="page"><h1>Admin</h1><p>Please log in first.</p>
      <button className="btn" onClick={() => go("/login")}>Log in</button></section>
  );
  if (!user.isAdmin) return (
    <section className="page"><h1>403 — Admins only</h1>
      <p className="muted">Your account doesn't have admin access.</p>
      <button className="btn" onClick={() => go("/")}>Go home</button></section>
  );

  const isSuspended = (u: ApiAdminUser) =>
    u.status === "suspended" || truthy(u.suspended) || Boolean(u.suspended_at);
  const toggleUser = async (u: ApiAdminUser) => {
    setNotice(""); setUsersErr("");
    try {
      await api.adminSuspendUser(u.id, !isSuspended(u));
      setNotice(`${u.username} ${isSuspended(u) ? "restored" : "suspended"}.`);
      loadUsers(search);
    } catch (e) { setUsersErr(errMsg(e, "User moderation")); }
  };
  const moderate = async (g: ApiGame, action: "suspend" | "restore") => {
    setNotice("");
    try {
      await api.adminModerateGame(g.id, action);
      setGameState((s) => ({ ...s, [g.id]: action === "suspend" ? "suspended" : "published" }));
      setNotice(`“${g.title}” ${action === "suspend" ? "suspended" : "restored"}.`);
    } catch (e) { setNotice(errMsg(e, "Game moderation")); }
  };
  const resolve = async (id: string) => {
    setNotice("");
    try {
      await api.adminResolveReport(id);
      setNotice("Report resolved."); loadReports();
    } catch (e) { setReportsErr(errMsg(e, "Resolving reports")); }
  };
  const statCards: Array<[string, number | undefined]> = stats ? [
    ["Users", stats.users], ["Developers", stats.developers],
    ["Published games", stats.publishedGames], ["Draft games", stats.draftGames],
    ["Open reports", stats.openReports], ["Open tickets", stats.openTickets],
  ] : [];
  return (
    <section className="page">
      <h1>Admin</h1>
      {notice && <p className="success">{notice}</p>}
      <h2>Platform stats</h2>
      {statsErr && <p className="muted">{statsErr}</p>}
      {!stats && !statsErr && <Skeletons />}
      <div className="grid">
        {statCards.map(([label, v]) => (
          <article className="card statCard" key={label}>
            <h3>{v ?? "—"}</h3><p>{label}</p></article>
        ))}
      </div>
      <AdminEconomy />

      <h2>Users</h2>
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); loadUsers(search); }}>
        <input type="search" aria-label="Search users" placeholder="Search username or email…"
          value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="btn small" type="submit">Search</button>
      </form>
      {usersErr && <p className="muted">{usersErr}</p>}
      {users === null && !usersErr && <p className="muted">Loading users…</p>}
      {users?.length === 0 && <p className="muted">No users found.</p>}
      {users?.map((u) => (
        <div className="listRow" key={u.id}>
          <span><strong>{u.username}</strong> · {u.email}
            {truthy(u.is_admin) ? " · admin" : ""}
            {truthy(u.developer_enabled) ? " · developer" : ""}
            {isSuspended(u) ? " · suspended" : ""}</span>
          <button className="btn small ghost" onClick={() => toggleUser(u)}>
            {isSuspended(u) ? "Restore" : "Suspend"}</button>
        </div>
      ))}

      <h2>Games moderation</h2>
      {gamesErr && <p className="muted">{gamesErr}</p>}
      {games === null && !gamesErr && <Skeletons />}
      {games?.length === 0 && <p className="muted">No published games.</p>}
      {games?.map((g) => {
        const status = gameState[g.id] ?? g.status;
        return (
          <div className="listRow" key={g.id}>
            <span><strong>{g.title}</strong> · {g.developer_username ?? ""}
              {" "}· {status} · {(g.play_count ?? 0).toLocaleString()} plays</span>
            {status === "suspended"
              ? <button className="btn small ghost"
                  onClick={() => moderate(g, "restore")}>Restore</button>
              : <button className="btn small ghost"
                  onClick={() => moderate(g, "suspend")}>Suspend</button>}
          </div>
        );
      })}

      <h2>Reports</h2>
      {reportsErr && <p className="muted">{reportsErr}</p>}
      {reports === null && !reportsErr && <p className="muted">Loading reports…</p>}
      {reports?.length === 0 && <p className="muted">No reports.</p>}
      {reports?.map((r) => (
        <div className="listRow" key={String(r.id)}>
          <span>{looseText(r, ["reason", "game_title", "game_id", "reporter_username",
            "details", "status", "created_at"]) || `Report ${String(r.id)}`}</span>
          {r.status !== "resolved" && r.status !== "closed" &&
            <button className="btn small ghost"
              onClick={() => resolve(String(r.id))}>Resolve</button>}
        </div>
      ))}

      <h2>Audit log</h2>
      {logsErr && <p className="muted">{logsErr}</p>}
      {logs === null && !logsErr && <p className="muted">Loading audit log…</p>}
      {logs?.length === 0 && <p className="muted">No audit entries.</p>}
      {logs?.slice(0, 100).map((l, i) => (
        <p className="muted" key={String(l.id ?? i)}>
          {looseText(l, ["created_at", "actor_username", "admin_username", "action",
            "target_type", "target_id", "details"]) || JSON.stringify(l)}</p>
      ))}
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
      <p className="muted">Lobby size is fully yours: 1 = solo lobbies, 6, 12,
        up to 50. The backend creates, fills and merges lobbies at exactly
        this size — no fixed platform lobby size.</p>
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
      setNotice(`Version ${r.version.version} deployed (${r.version.status}). Submit its source for audit in Studio, then request publish — an admin approves before it is playable.`);
      await refresh();
    } catch (err) {
      setError(err instanceof SyntaxError
        ? "Scene is not valid JSON." : (err as Error).message);
    } finally { setBusy(false); }
  };
  const publish = async (v: ApiVersion) => {
    setError(""); setNotice(""); setBusy(true);
    try {
      const pr = await api.publishVersion(game.id, v.id);
      setNotice(pr.published
        ? `Version ${v.version} published — players can now play it in the Android app.`
        : `Publish requested for v${v.version} — an admin must approve it before players get it.`);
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
                  onClick={() => publish(v)}>Request publish</button>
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
