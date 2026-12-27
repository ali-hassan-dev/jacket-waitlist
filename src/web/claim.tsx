import { useEffect, useState } from "react";
import type { ClaimView } from "../server/app.ts";
import { api, clock, money, useLive, useSecondsLeft } from "./api.ts";

const isFinal = (view: ClaimView) => view.state === "paid" || view.state === "missed";

export function ClaimPage({ token }: { token: string }) {
  const { data, error, clockGap } = useLive<ClaimView>(`/api/claim/${token}`, 3000, isFinal);
  const secondsLeft = useSecondsLeft(data?.hold_until ?? null, clockGap);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState("");
  // Stripe sends people back here with this mark. It only changes the words: the server decides if it is paid.
  const cameBack = new URLSearchParams(location.search).has("returned");

  // The browser's Back button can bring this page back exactly as it was left, with the button still off.
  useEffect(() => {
    const comeBack = (event: PageTransitionEvent) => event.persisted && setPaying(false);
    window.addEventListener("pageshow", comeBack);
    return () => window.removeEventListener("pageshow", comeBack);
  }, []);

  if (error?.status === 404) {
    return <Card title="We do not know this link">Check that you copied the whole link from your message.</Card>;
  }
  if (!data) return <Card title={error ? "We could not load this page" : "Loading"}>{error ? error.message : "One moment."}</Card>;

  const pay = async () => {
    setPaying(true);
    setPayError("");
    try {
      location.assign((await api<{ url: string }>(`/api/claim/${token}/pay`, "POST")).url);
    } catch (problem) {
      setPayError((problem as Error).message);
      setPaying(false);
    }
  };

  const price = money(data.price_cents, data.currency);
  if (data.state === "paid") {
    return <Card title="The jacket is yours">We have your payment of {price}, {data.person}. Nothing else to do.</Card>;
  }
  if (data.state === "missed") {
    return <Card title="Your time ran out">The jacket went to the next person. You were not charged.</Card>;
  }
  if (data.state === "preparing") return <Card title="Almost ready">We are making your payment link. This page updates by itself.</Card>;
  if (cameBack) {
    return <Card title="Confirming your payment">We are waiting for Stripe to confirm it. This can take up to a minute. Please do not pay again.</Card>;
  }
  if (data.state === "checking" || secondsLeft === 0) {
    return (
      <Card title="Checking with Stripe">
        Your 30 minutes are over. If your payment went through in time, the jacket is yours. If not, you were not charged. This page updates by itself.
      </Card>
    );
  }
  return (
    <Card title={data.jacket}>
      <p>{data.person}, one jacket is held for you.</p>
      <p className="price">{price}</p>
      <p className="countdown" role="timer">{clock(secondsLeft)}</p>
      <p className="quiet">left to pay. After that it goes to the next person in line.</p>
      <button className="primary wide" onClick={() => void pay()} disabled={paying}>
        {paying ? "Opening Stripe" : `Pay ${price}`}
      </button>
      {payError && <p className="error" role="alert">{payError}</p>}
    </Card>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="claim">
      <section className="tag" aria-live="polite">
        <h1>{title}</h1>
        {typeof children === "string" || (Array.isArray(children) && typeof children[0] === "string") ? <p>{children}</p> : children}
      </section>
    </main>
  );
}
