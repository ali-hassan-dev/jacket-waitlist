import { useState, type FormEvent } from "react";
import type { Person, ShopState } from "../server/shop.ts";
import { api, clock, money, useLive, useSecondsLeft } from "./api.ts";

type Act = (key: string, path: string) => void;

export function ShopPage() {
  const { data, error, clockGap, reload } = useLive<ShopState>("/api/admin/state", 3000);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState({ text: "", bad: false });

  if (error?.status === 401) return <Login onDone={reload} />;
  if (!data) return <main className="shop"><p>{error ? error.message : "Loading"}</p></main>;

  const act: Act = async (key, path) => {
    setBusy(key);
    setNotice({ text: "", bad: false });
    try {
      setNotice({ text: (await api<{ message: string }>(`/api/admin/${path}`, "POST")).message, bad: false });
    } catch (problem) {
      setNotice({ text: (problem as Error).message, bad: true });
    }
    await reload();
    setBusy("");
  };
  const button = (key: string, path: string, label: string, working: string, kind = "") => (
    <button className={kind} disabled={busy !== ""} onClick={() => act(key, path)}>{busy === key ? working : label}</button>
  );
  const { drop, people, counts } = data;
  const messages = people.flatMap((p) => (p.offers?.messages ? [{ ...p.offers.messages, to: p.email }] : []));

  return (
    <main className="shop">
      <header>
        <div>
          <h1>{drop ? drop.name : "No sale yet"}</h1>
          <p className="quiet">{drop ? `${money(drop.price_cents, drop.currency)} each, 3 jackets, one per person` : "Start with a line of 50 people."}</p>
        </div>
        <div className="actions">
          {button("restock", "restock", "3 jackets came back", "Sending links", "primary")}
          {button("start-over", "start-over", "Start over with 50 new people", "Shutting old links")}
        </div>
      </header>

      <p className={`notice ${notice.bad || error ? "error" : ""}`} role="status">{notice.text || error?.message}</p>

      <section className="tags" aria-label="Jackets">
        {[1, 2, 3].map((no) => (
          <Jacket key={no} no={no} data={data} clockGap={clockGap} busy={busy} act={act} />
        ))}
      </section>

      <section className="counts" aria-label="Counters">
        <p><strong>{counts.sold} of 3</strong> jackets sold</p>
        <p><strong>{counts.charged}</strong> {counts.charged === 1 ? "person" : "people"} charged</p>
        <p><strong>{counts.received}</strong> Stripe messages received, <strong>{counts.used}</strong> made a sale</p>
        {button("replay", "replay", "Send Stripe's last message 20 more times", "Sending 20 messages")}
      </section>

      <section>
        <h2>The line</h2>
        <ol className="line">
          {people.map((p) => (
            <li key={p.id}>
              <span className="position">{p.position}</span>
              <span>{p.name}<small>{p.email}</small></span>
              <span className={`status ${p.status}`}>{describe(p)}</span>
              {p.offers?.messages && <a href={p.offers.messages.link} target="_blank" rel="noreferrer">Private link</a>}
            </li>
          ))}
        </ol>
      </section>

      <section>
        <h2>Messages we would send</h2>
        <p className="quiet">This demo sends no real email. This is the text each person would get.</p>
        <ul className="messages">
          {messages.map((m) => (
            <li key={m.link}><strong>{m.to}</strong> {m.body} <code>{m.link}</code></li>
          ))}
        </ul>
      </section>
    </main>
  );
}

function describe(person: Person) {
  if (person.offers?.alert) return `Look at this: ${person.offers.alert}`;
  if (person.status === "purchased") return "Paid";
  if (person.status === "missed") return "Time ran out";
  if (person.status === "waiting") return "Waiting";
  return { preparing: "Making the link", open: "Has a link", closing: "Checking with Stripe" }[person.offers?.status as string] ?? "";
}

function Jacket({ no, data, clockGap, busy, act }: { no: number; data: ShopState; clockGap: number; busy: string; act: Act }) {
  const person = data.people.find((p) => p.offers && p.offers.units.unit_no === no && p.offers.status !== "expired");
  const offer = person?.offers;
  const secondsLeft = useSecondsLeft(offer?.hold_until ?? null, clockGap);
  const isBack = data.drop?.units.some((unit) => unit.unit_no === no);
  const key = `end-${no}`;
  return (
    <article className={`tag ${offer?.status === "paid" ? "sold" : ""}`}>
      <h2>Jacket {no}</h2>
      <p className="holder">{person ? person.name : isBack ? "Nobody left in line" : "Not back yet"}</p>
      <p className="countdown">{offer?.status === "paid" ? "Sold" : offer?.status === "open" ? clock(secondsLeft) : ""}</p>
      <p className="quiet">{person ? `Number ${person.position} in line. ${describe(person)}.` : ""}</p>
      {offer?.status === "open" && (
        <button disabled={busy !== ""} onClick={() => act(key, `end-hold/${offer.id}`)}>
          {busy === key ? "Asking Stripe" : "End this hold now"}
        </button>
      )}
    </article>
  );
}

function Login({ onDone }: { onDone: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      await api("/api/login", "POST", { password });
      await onDone();
    } catch (error) {
      setProblem((error as Error).message);
      setBusy(false);
    }
  };
  return (
    <main className="claim">
      <form className="tag" onSubmit={submit}>
        <h1>Shop's view</h1>
        <label htmlFor="password">Password</label>
        <input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="primary wide" disabled={busy}>{busy ? "Checking" : "Open"}</button>
        {problem && <p className="error" role="alert">{problem}</p>}
      </form>
    </main>
  );
}
